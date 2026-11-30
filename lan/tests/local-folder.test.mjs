import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/* 本地歌曲目录（/api/local-folder）
   覆盖：目录扫描与文件名解析、非音频过滤、越权访问、Range 播放、目录逃逸。 */

const port = 31951;
const base = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yiqi-localfolder-data-"));
const musicDir = fs.mkdtempSync(path.join(os.tmpdir(), "yiqi-localfolder-music-"));
let server;

async function request(pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const type = String(response.headers.get("content-type") || "");
  const body = type.includes("application/json") ? await response.json() : null;
  return { response, body };
}

before(async () => {
  fs.writeFileSync(path.join(musicDir, "周杰伦 - 晴天.mp3"), Buffer.alloc(2048, 7));
  fs.mkdirSync(path.join(musicDir, "专辑"), { recursive: true });
  fs.writeFileSync(path.join(musicDir, "专辑", "陈奕迅 - 十年.flac"), Buffer.alloc(4096, 3));
  fs.writeFileSync(path.join(musicDir, "cover.jpg"), Buffer.alloc(16, 1));
  fs.writeFileSync(path.join(musicDir, "readme.txt"), "not audio");

  server = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
    cwd: path.resolve(import.meta.dirname, "../.."),
    env: {
      ...process.env,
      YIQI_LAN_BIND: "127.0.0.1",
      YIQI_LAN_PORT: String(port),
      YIQI_LAN_DATA_DIR: dataDir,
      YIQI_LAN_DOWNLOAD_DIR: musicDir,
      YIQI_DISABLE_AUTO_POPULAR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${base}/api/state`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("局域网测试服务没有启动");
});

after(async () => {
  if (server && !server.killed) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exited;
  }
  for (const dir of [dataDir, musicDir]) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try { fs.rmSync(dir, { recursive: true, force: true }); break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
    }
  }
});

async function adminHeaders() {
  const login = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ username: "admin", password: "admin" }),
  });
  assert.equal(login.response.status, 200);
  return { authorization: `Bearer ${login.body.token}` };
}

test("本地歌曲目录只给播放主机/管理员看", async () => {
  const denied = await request("/api/local-folder");
  assert.equal(denied.response.status, 403);

  const headers = await adminHeaders();
  const listing = await request("/api/local-folder", { headers });
  assert.equal(listing.response.status, 200);
  assert.equal(listing.body.dir, musicDir);
  assert.equal(listing.body.exists, true);
  // 只收音频：cover.jpg / readme.txt 不进列表
  assert.equal(listing.body.count, 2);
  assert.equal(listing.body.songs.length, 2);

  const titles = listing.body.songs.map((song) => song.title).sort();
  assert.deepEqual(titles, ["十年", "晴天"]);
  const sunny = listing.body.songs.find((song) => song.title === "晴天");
  assert.equal(sunny.artist, "周杰伦");
  assert.equal(sunny.sourceKey, "local");
  assert.equal(sunny.type, "music");
  assert.ok(sunny.audioUrl.startsWith("/api/local-folder/audio?rel="));
});

test("下载目录里的音频能带 Range 播放", async () => {
  const headers = await adminHeaders();
  const listing = await request("/api/local-folder", { headers });
  const song = listing.body.songs.find((item) => item.title === "晴天");

  const full = await fetch(`${base}${song.audioUrl}`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "audio/mpeg");
  assert.equal(full.headers.get("content-length"), "2048");
  const buffer = Buffer.from(await full.arrayBuffer());
  assert.equal(buffer.length, 2048);

  const partial = await fetch(`${base}${song.audioUrl}`, { headers: { range: "bytes=0-99" } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-length"), "100");
  assert.equal(partial.headers.get("content-range"), "bytes 0-99/2048");
  const chunk = Buffer.from(await partial.arrayBuffer());
  assert.equal(chunk.length, 100);
});

test("不许用 ../ 逃出下载目录", async () => {
  const secret = path.join(path.dirname(musicDir), "yiqi-secret.txt");
  fs.writeFileSync(secret, "top-secret");
  try {
    const escaped = await fetch(`${base}/api/local-folder/audio?rel=${encodeURIComponent("../yiqi-secret.txt")}`);
    assert.equal(escaped.status, 404);
    const absolute = await fetch(`${base}/api/local-folder/audio?rel=${encodeURIComponent(secret)}`);
    assert.equal(absolute.status, 404);
  } finally {
    fs.rmSync(secret, { force: true });
  }
});
