import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CHECK_INTERVAL_MS,
  FAIL_BACKOFF_BASE_MS,
  MANUAL_MIN_INTERVAL_MS,
  buildPayload,
  compareVersions,
  createUpdateChecker,
  isForcedRelease,
  normalizeVersion,
} from "../update-check.mjs";

test("normalizeVersion 去掉 v 前缀与空白", () => {
  assert.equal(normalizeVersion("v0.1"), "0.1");
  assert.equal(normalizeVersion("  V2.3.4 "), "2.3.4");
  assert.equal(normalizeVersion(null), "");
});

test("compareVersions 按数字段比较，不做字符串比较", () => {
  assert.equal(compareVersions("0.2", "0.1"), 1);
  assert.equal(compareVersions("0.1", "0.1"), 0);
  assert.equal(compareVersions("v0.1", "0.1.0"), 0);
  assert.equal(compareVersions("0.10", "0.9"), 1); // 字符串比较会判错
  assert.equal(compareVersions("1.0", "0.99.99"), 1);
  assert.equal(compareVersions("0.1", "0.1.1"), -1);
});

test("compareVersions 处理预发布版：正式版更大", () => {
  assert.equal(compareVersions("0.2.0", "0.2.0-beta"), 1);
  assert.equal(compareVersions("0.2.0-beta", "0.2.0"), -1);
  assert.equal(compareVersions("0.2.0-beta.2", "0.2.0-beta.10"), -1); // 数字段按数值比
  assert.equal(compareVersions("0.2.0-alpha", "0.2.0-beta"), -1);
});

test("isForcedRelease 只认注释标记或独立一行 force: true", () => {
  assert.equal(isForcedRelease("### 修复\n- 一些小问题"), false);
  assert.equal(isForcedRelease("<!-- force-update -->\n必须更新"), true);
  assert.equal(isForcedRelease("<!--force-->"), true);
  assert.equal(isForcedRelease("说明\n\nforce: true\n"), true);
  assert.equal(isForcedRelease("这段话里提到 force: true 但不在行首"), false);
  assert.equal(isForcedRelease(""), false);
  assert.equal(isForcedRelease(undefined), false);
});

test("buildPayload 只有在真的有新版时才谈强制", () => {
  const release = {
    tag_name: "v0.2",
    name: "一起听 v0.2",
    html_url: "https://github.com/x/y/releases/tag/v0.2",
    published_at: "2026-12-01T00:00:00Z",
    body: "<!-- force-update -->\n### 改动",
    assets: [{ name: "a.exe", size: 1, browser_download_url: "https://e/a.exe" }, null],
  };
  const payload = buildPayload(release, "0.1", "zerolzzz/yiqi-listen");
  assert.equal(payload.latest, "0.2");
  assert.equal(payload.hasUpdate, true);
  assert.equal(payload.forced, true);
  assert.equal(payload.assets.length, 1);

  // 同一个 Release，但本地已经是 0.2 → 不该再弹
  const same = buildPayload(release, "0.2", "zerolzzz/yiqi-listen");
  assert.equal(same.hasUpdate, false);
  assert.equal(same.forced, false);

  // 没有 Release（仓库还没发过）
  const none = buildPayload(null, "0.1", "zerolzzz/yiqi-listen");
  assert.equal(none.hasUpdate, false);
  assert.equal(none.latest, "");
  assert.match(none.url, /\/releases$/);
});

function fakeResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function makeDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "yiqi-update-"));
  return { dir, cacheFile: path.join(dir, "update-cache.json"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("checker：缓存期内不重复请求，force 也不越过手动间隔", async () => {
  const { cacheFile, cleanup } = makeDir();
  let calls = 0;
  let clock = 1_000_000;
  const checker = createUpdateChecker({
    repo: "x/y",
    currentVersion: "0.1",
    cacheFile,
    now: () => clock,
    fetcher: async () => {
      calls += 1;
      return fakeResponse(200, { tag_name: "v0.2", body: "改动" });
    },
  });

  const first = await checker.get();
  assert.equal(calls, 1);
  assert.equal(first.source, "network");
  assert.equal(first.hasUpdate, true);
  assert.equal(first.forced, false);
  assert.equal(first.current, "0.1");

  clock += 10 * 1000;
  const cached = await checker.get();
  assert.equal(calls, 1, "缓存期内不该再打 GitHub");
  assert.equal(cached.source, "cache");

  const forcedTooSoon = await checker.get({ force: true });
  assert.equal(calls, 1, "手动检查 30 秒内也不该重复请求");
  assert.equal(forcedTooSoon.throttled, true);

  clock += MANUAL_MIN_INTERVAL_MS + 1000;
  const after = await checker.get({ force: true });
  assert.equal(calls, 2);
  assert.equal(after.source, "network");

  clock += CHECK_INTERVAL_MS - 1000;
  await checker.get();
  assert.equal(calls, 2, "6 小时没到不刷新");

  clock += 2000;
  await checker.get();
  assert.equal(calls, 3, "过了 6 小时才刷新");

  cleanup();
});

test("checker：404 当作「还没发过版本」，不算失败", async () => {
  const { cacheFile, cleanup } = makeDir();
  let calls = 0;
  const checker = createUpdateChecker({
    repo: "x/y",
    currentVersion: "0.1",
    cacheFile,
    now: () => 1000,
    fetcher: async () => {
      calls += 1;
      return fakeResponse(404, {});
    },
  });
  const info = await checker.get();
  assert.equal(info.hasUpdate, false);
  assert.equal(info.latest, "");
  assert.equal(info.error, undefined);
  assert.equal(calls, 1);
  assert.equal(checker.peek().failures, 0);
  cleanup();
});

test("checker：网络失败后退避，且保留上一次已知结果", async () => {
  const { cacheFile, cleanup } = makeDir();
  let clock = 5_000_000;
  let fail = false;
  const checker = createUpdateChecker({
    repo: "x/y",
    currentVersion: "0.1",
    cacheFile,
    now: () => clock,
    fetcher: async () => {
      if (fail) throw new Error("ENOTFOUND");
      return fakeResponse(200, { tag_name: "v0.2", body: "" });
    },
  });

  await checker.get();
  assert.equal((await checker.peek()).failures, 0);

  fail = true;
  clock += CHECK_INTERVAL_MS + 1;
  const degraded = await checker.get();
  assert.equal(degraded.stale, true);
  assert.match(degraded.error, /ENOTFOUND/);
  assert.equal(degraded.hasUpdate, true, "失败不该把已知的新版本信息清掉");
  assert.equal(checker.peek().failures, 1);

  // 退避期内不再请求（15 分钟）
  clock += FAIL_BACKOFF_BASE_MS - 5_000;
  const during = await checker.get();
  assert.equal(during.source, "cache");

  clock += 10_000;
  fail = false; // 网络恢复
  const retry = await checker.get();
  assert.equal(retry.source, "network");
  assert.equal(checker.peek().failures, 0, "成功后失败计数归零");

  cleanup();
});

test("checker：缓存落盘，进程重启后直接读盘不请求", async () => {
  const { cacheFile, cleanup } = makeDir();
  let calls = 0;
  const opts = () => ({
    repo: "x/y",
    currentVersion: "0.1",
    cacheFile,
    now: () => 9_000_000,
    fetcher: async () => {
      calls += 1;
      return fakeResponse(200, { tag_name: "v0.3", body: "" });
    },
  });

  await createUpdateChecker(opts()).get();
  assert.equal(calls, 1);
  assert.ok(JSON.parse(readFileSync(cacheFile, "utf8")).payload.latest === "0.3");

  const second = createUpdateChecker(opts());
  const info = await second.get();
  assert.equal(calls, 1, "重启后命中磁盘缓存，不该再请求");
  assert.equal(info.latest, "0.3");
  assert.equal(info.source, "cache");

  cleanup();
});

test("checker：限流错误给出可读提示", async () => {
  const { cacheFile, cleanup } = makeDir();
  const checker = createUpdateChecker({
    repo: "x/y",
    currentVersion: "0.1",
    cacheFile,
    now: () => 1,
    fetcher: async () => fakeResponse(403, {}),
  });
  const info = await checker.get();
  assert.match(info.error, /限流/);
  assert.equal(checker.peek().failures, 1);
  cleanup();
});
