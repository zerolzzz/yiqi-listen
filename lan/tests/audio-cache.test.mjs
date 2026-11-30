import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { audioCacheKey, formatBytes, planEviction, createAudioCache } from "../audio-cache.mjs";

const MB = 1024 * 1024;

test("缓存 key 只跟平台和歌曲 id 有关，且稳定", () => {
  const key = audioCacheKey("tx", "0039MnYb0qxYhV");
  assert.equal(key, audioCacheKey("tx", "0039MnYb0qxYhV"));
  assert.equal(key, audioCacheKey("TX", " 0039MnYb0qxYhV "));
  assert.notEqual(key, audioCacheKey("wy", "0039MnYb0qxYhV"));
  assert.notEqual(key, audioCacheKey("tx", "0022b7OX2STU86"));
  assert.match(key, /^[a-f0-9]{24}$/);
});

test("容量还够时不淘汰任何东西", () => {
  const entries = [{ key: "a", size: 100 * MB, lastUsedAt: 1 }];
  assert.deepEqual(planEviction(entries, 100 * MB, 512 * MB), []);
});

test("装不下时先删最久没用过的", () => {
  const entries = [
    { key: "oldest", size: 200 * MB, lastUsedAt: 1 },
    { key: "middle", size: 200 * MB, lastUsedAt: 2 },
    { key: "newest", size: 200 * MB, lastUsedAt: 3 },
  ];
  // 已用 600MB，上限 512MB，再进 100MB -> 要删到 <=412MB，删掉 oldest 后 400MB 够
  assert.deepEqual(planEviction(entries, 100 * MB, 512 * MB), ["oldest"]);
});

test("正在播放/正在下载的那份不参与淘汰", () => {
  const entries = [
    { key: "playing", size: 300 * MB, lastUsedAt: 1 },
    { key: "old", size: 200 * MB, lastUsedAt: 2 },
  ];
  assert.deepEqual(planEviction(entries, 100 * MB, 512 * MB, ["playing"]), ["old"]);
});

test("被保护的文件占满了就返回 null（这一份不缓存，不删别人的）", () => {
  const entries = [{ key: "playing", size: 500 * MB, lastUsedAt: 1 }];
  assert.equal(planEviction(entries, 100 * MB, 512 * MB, ["playing"]), null);
});

test("单份就超过总上限时返回 null；上限为 0 表示关闭", () => {
  assert.equal(planEviction([], 600 * MB, 512 * MB), null);
  assert.equal(planEviction([], 1 * MB, 0), null);
});

test("formatBytes 给出便于阅读的单位", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "2 KB");
  assert.equal(formatBytes(5 * MB), "5 MB");
  assert.equal(formatBytes(1.5 * 1024 * MB), "1.50 GB");
});

test("缓存实例：写入、命中、重启后恢复索引、超限淘汰", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yiqi-audio-cache-"));
  try {
    const cache = createAudioCache({ dir });
    cache.setCap(10 * MB);
    await cache.init();
    assert.equal(cache.has("aaa"), false);

    // 造 3 份 4MB 的「音频」，上限 10MB：第三份写完应该把最旧的一份挤掉
    const mk = (key, bytes) => {
      fs.writeFileSync(cache.partPath(key), Buffer.alloc(bytes, 1));
      return { title: `歌 ${key}`, artist: "测试", sourceName: "单测音源", quality: "320k" };
    };
    await cache.store("aaa", mk("aaa", 4 * MB), 4 * MB);
    await cache.store("bbb", mk("bbb", 4 * MB), 4 * MB);
    assert.equal(cache.stats().count, 2);
    assert.equal(cache.totalBytes, 8 * MB);

    const third = await cache.store("ccc", mk("ccc", 4 * MB), 4 * MB);
    assert.equal(third.ok, true);
    assert.deepEqual(third.evicted, ["aaa"]);
    assert.equal(cache.has("aaa"), false);
    assert.equal(cache.has("ccc"), true);
    assert.ok(fs.existsSync(cache.audioPath("ccc")));
    assert.equal(fs.existsSync(cache.audioPath("aaa")), false);

    // 单份比整个上限还大：拒绝缓存，且不留半截文件
    fs.writeFileSync(cache.partPath("big"), Buffer.alloc(64, 1));
    const big = await cache.store("big", { title: "大文件" }, 20 * MB);
    assert.equal(big.ok, false);
    assert.match(big.reason, /容量/);
    assert.equal(fs.existsSync(cache.partPath("big")), false);

    // 重启：扫描目录恢复索引（不需要重新下载）
    const reopened = createAudioCache({ dir });
    reopened.setCap(10 * MB);
    await reopened.init();
    assert.equal(reopened.has("bbb"), true);
    assert.equal(reopened.has("ccc"), true);
    assert.equal(reopened.totalBytes, 8 * MB);
    assert.equal(reopened.meta("ccc").title, "歌 ccc");

    // 清空
    await reopened.clear();
    assert.equal(reopened.stats().count, 0);
    assert.deepEqual(fs.readdirSync(dir).filter((name) => /\.(audio|json|part)$/.test(name)), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
