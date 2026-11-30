import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isThirtySecondPreview,
  parseDurationSeconds,
  shuffleItems,
  normalizeMusicText,
  pickBestMusicMatch,
  createStallWatch,
  advanceStallWatch,
} from "../public/playback-utils.js";

test("识别 30 秒试听，但不误判常规完整歌曲", () => {
  assert.equal(isThirtySecondPreview(30), true);
  assert.equal(isThirtySecondPreview(25), true);
  assert.equal(isThirtySecondPreview(35.5), true);
  assert.equal(isThirtySecondPreview(24.9), false);
  assert.equal(isThirtySecondPreview(180), false);
});

test("兼容榜单中的文本、秒和毫秒时长", () => {
  assert.equal(parseDurationSeconds("3:45"), 225);
  assert.equal(parseDurationSeconds(225), 225);
  assert.equal(parseDurationSeconds(225000), 225);
});

test("随机播放保持歌曲集合不变且可复现", () => {
  const songs = [1, 2, 3, 4, 5];
  const random = () => 0.42;
  const shuffled = shuffleItems(songs, random);
  assert.equal(shuffled.length, songs.length);
  assert.deepEqual([...shuffled].sort((a, b) => a - b), [...songs]);
  assert.notDeepEqual(shuffled, songs);
  assert.deepEqual(shuffleItems(songs, random), shuffled);
});

/* ---------------- 换源候选判定 ---------------- */

const ORIGINAL = { title: "落泪情绪零碎", artist: "周杰伦", album: "我很忙", duration: "4:29" };

test("歌名归一化：去掉括号补充说明、标点与大小写差异", () => {
  assert.equal(normalizeMusicText("落泪情绪零碎 (Live)"), normalizeMusicText("落泪情绪零碎"));
  assert.equal(normalizeMusicText("Hello，World!"), "helloworld");
  assert.equal(normalizeMusicText("  "), "");
});

test("同名不同人的翻唱不会被当成原唱", () => {
  const cover = { title: "落泪情绪零碎", artist: "阿悄", duration: "4:27" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [cover]), null);
});

test("括号里标注 Cover 的翻唱同样被排除", () => {
  const cover = { title: "落泪情绪零碎 (Cover: 周杰伦)", artist: "某翻唱", duration: "4:29" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [cover]), null);
});

test("原唱（同名同歌手）会被采用，歌手写法带后缀也认", () => {
  const original = { title: "落泪情绪零碎", artist: "周杰伦", album: "我很忙", duration: "4:29" };
  const matched = pickBestMusicMatch(ORIGINAL, [original]);
  assert.equal(matched?.song, original);
  assert.equal(matched.artistVerified, true);

  const withSuffix = { title: "落泪情绪零碎", artist: "周杰伦 Jay Chou", duration: "4:29" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [withSuffix])?.song, withSuffix);
});

test("候选池里同时有原唱和翻唱时选原唱", () => {
  const cover = { title: "落泪情绪零碎", artist: "阿悄", duration: "4:27" };
  const original = { title: "落泪情绪零碎", artist: "周杰伦", duration: "4:30" };
  const matched = pickBestMusicMatch(ORIGINAL, [cover, original]);
  assert.equal(matched?.song, original);
});

test("伴奏、铃声、纯音乐这类版本不会被当原唱", () => {
  const cases = [
    { title: "落泪情绪零碎（伴奏）", artist: "周杰伦" },
    { title: "落泪情绪零碎 铃声版", artist: "周杰伦" },
    { title: "落泪情绪零碎 instrumental", artist: "周杰伦" },
    { title: "落泪情绪零碎 纯音乐", artist: "周杰伦" },
    { title: "落泪情绪零碎 Cover", artist: "周杰伦" },
  ];
  for (const cover of cases) {
    assert.equal(pickBestMusicMatch(ORIGINAL, [cover]), null, `应排除：${cover.title}`);
  }
});

test("原曲自己没有的翻唱标记才排除；原曲本身是伴奏时照常采用", () => {
  const instrumental = { title: "落泪情绪零碎 伴奏", artist: "周杰伦", duration: "4:29" };
  const item = { title: "落泪情绪零碎 伴奏", artist: "周杰伦", duration: "4:29" };
  assert.equal(pickBestMusicMatch(item, [instrumental])?.song, instrumental);
});

test("现场版与 DJ 版只降权不排除，仍可能被采用", () => {
  const live = { title: "落泪情绪零碎 (Live)", artist: "周杰伦", duration: "4:31" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [live])?.song, live);
});

test("候选没写歌手时，必须有同名 + 时长或专辑作证", () => {
  const noArtistSameDuration = { title: "落泪情绪零碎", artist: "", duration: "4:30" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [noArtistSameDuration])?.song, noArtistSameDuration);

  const noArtistSameAlbum = { title: "落泪情绪零碎", artist: "未知歌手", album: "我很忙", duration: "" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [noArtistSameAlbum])?.song, noArtistSameAlbum);

  const noArtistWrongDuration = { title: "落泪情绪零碎", artist: "未知歌手", duration: "2:11" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [noArtistWrongDuration]), null);
});

test("原曲没有歌手信息时，只接受完全同名的候选", () => {
  const item = { title: "落泪情绪零碎" };
  assert.equal(pickBestMusicMatch(item, [{ title: "落泪情绪零碎（周杰伦翻唱）", artist: "某某" }]), null);
  const exact = { title: "落泪情绪零碎", artist: "周杰伦" };
  assert.equal(pickBestMusicMatch(item, [exact])?.song, exact);
});

test("歌名对不上的一律不采用，空候选返回 null", () => {
  assert.equal(pickBestMusicMatch(ORIGINAL, []), null);
  assert.equal(pickBestMusicMatch(ORIGINAL, [{ title: "完全不同的歌", artist: "周杰伦" }]), null);
  assert.equal(pickBestMusicMatch(ORIGINAL, [{ title: "落泪", artist: "周杰伦" }]), null);
  assert.equal(pickBestMusicMatch(null, [{ title: "落泪情绪零碎" }]), null);
});

test("同时有两首可用的原唱时，时长更接近的排前面", () => {
  const close = { title: "落泪情绪零碎", artist: "周杰伦", duration: "4:30" };
  const off = { title: "落泪情绪零碎", artist: "周杰伦", duration: "6:12" };
  assert.equal(pickBestMusicMatch(ORIGINAL, [off, close])?.song, close);
});

/* ---------------- 播放卡死看门狗 ---------------- */

test("进度正常前进时不会判定卡死", () => {
  let watch = createStallWatch(0);
  const audio = { currentTime: 10, paused: false, seeking: false };
  watch = advanceStallWatch(watch, 1_000, audio);
  assert.equal(watch.stalled, false);
  audio.currentTime = 11;
  watch = advanceStallWatch(watch, 2_000, audio);
  assert.equal(watch.stalled, false);
  assert.equal(watch.markTime, 11);
});

test("已经出过声后卡住 12 秒判定卡死", () => {
  let watch = createStallWatch(0);
  const audio = { currentTime: 30, paused: false, seeking: false };
  watch = advanceStallWatch(watch, 1_000, audio);
  watch = advanceStallWatch(watch, 5_000, audio);
  assert.equal(watch.stalled, false);
  watch = advanceStallWatch(watch, 13_000, audio);
  assert.equal(watch.stalled, true);
});

test("还没出过声时用更宽松的启动时限，不误杀慢网络", () => {
  let watch = createStallWatch(0);
  const audio = { currentTime: 0, paused: false, seeking: false };
  watch = advanceStallWatch(watch, 1_000, audio);
  watch = advanceStallWatch(watch, 13_000, audio);
  assert.equal(watch.stalled, false, "12 秒还不够，启动阶段继续等");
  watch = advanceStallWatch(watch, 26_000, audio);
  assert.equal(watch.stalled, true, "25 秒才判定卡死");
});

test("暂停与拖动进度时不参与判定，并重置计时", () => {
  const watch = { markAt: 0, markTime: 30 };
  assert.equal(advanceStallWatch(watch, 60_000, { currentTime: 30, paused: true, seeking: false }).stalled, false);
  assert.equal(advanceStallWatch(watch, 60_000, { currentTime: 30, paused: false, seeking: true }).stalled, false);
  const reset = advanceStallWatch(watch, 60_000, { currentTime: 30, paused: true, seeking: false });
  assert.equal(reset.markAt, 60_000);
});

test("卡死恢复后重新计时，不会每次心跳都重复触发", () => {
  let watch = createStallWatch(0);
  const audio = { currentTime: 30, paused: false, seeking: false };
  watch = advanceStallWatch(watch, 1_000, audio);
  assert.equal(advanceStallWatch(watch, 20_000, audio).stalled, true);
  const fresh = createStallWatch(20_000);
  assert.equal(advanceStallWatch(fresh, 21_000, audio).stalled, false);
});
