import assert from "node:assert/strict";
import { test } from "node:test";
import { raceFirstResolved } from "../source-race.mjs";

const ok = (id, label = id) => ({ ok: true, id, label });
const fail = (id, label = id) => ({ ok: false, id, label, error: "失败" });
const delay = (value, ms) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

test("单个音源秒回也能拿到结果", async () => {
  const { winner, results } = await raceFirstResolved([{ id: "a", promise: Promise.resolve(ok("a")) }], "a", 20);
  assert.equal(winner?.id, "a");
  assert.equal(results.length, 1);
});

test("备用音源先成功、默认音源随后成功时采用默认音源", async () => {
  const tasks = [
    { id: "backup", promise: delay(ok("backup"), 1) },
    { id: "default", promise: delay(ok("default"), 15) },
  ];
  const { winner } = await raceFirstResolved(tasks, "default", 80);
  assert.equal(winner?.id, "default");
});

test("默认音源失败时备用音源立刻顶上，不用等满窗口", async () => {
  const started = Date.now();
  const tasks = [
    { id: "backup", promise: delay(ok("backup"), 5) },
    { id: "default", promise: delay(fail("default"), 10) },
  ];
  const { winner } = await raceFirstResolved(tasks, "default", 500);
  assert.equal(winner?.id, "backup");
  assert.ok(Date.now() - started < 400, "不应等满优先窗口");
});

test("全部失败时返回空结果和所有失败原因", async () => {
  const tasks = [
    { id: "a", promise: delay(fail("a"), 2) },
    { id: "b", promise: delay(fail("b"), 4) },
  ];
  const { winner, results } = await raceFirstResolved(tasks, "a", 20);
  assert.equal(winner, null);
  assert.equal(results.length, 2);
  assert.ok(results.every((item) => item.ok === false));
});

test("没有音源任务时直接返回空结果", async () => {
  const { winner, results } = await raceFirstResolved([], "a", 20);
  assert.equal(winner, null);
  assert.deepEqual(results, []);
});

test("默认音源一直不返回时，窗口到点后采用备用音源", async () => {
  const { winner } = await raceFirstResolved([
    { id: "backup", promise: Promise.resolve(ok("backup")) },
    { id: "default", promise: new Promise(() => {}) },
  ], "default", 25);
  assert.equal(winner?.id, "backup");
});
