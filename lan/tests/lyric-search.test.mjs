import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LYRIC_SOURCE_LABELS,
  parseDurationSeconds,
  lyricHasContent,
  lyricMatchKey,
  lyricBigramDice,
  scoreLyricCandidate,
  lyricPreviewText,
} from "../lyric-search.mjs";

const SONG = { title: "晴天", artist: "周杰伦", duration: "4:29" };

test("平台中文名覆盖五个音源", () => {
  assert.deepEqual(Object.keys(LYRIC_SOURCE_LABELS).sort(), ["kg", "kw", "mg", "tx", "wy"]);
  for (const value of Object.values(LYRIC_SOURCE_LABELS)) assert.ok(value.length > 0);
});

test("lyricHasContent：只有时间轴/逐字标记的空壳不算有词", () => {
  assert.equal(lyricHasContent(""), false);
  assert.equal(lyricHasContent("[00:00.00]\n[00:12.30]\n[01:02.00]"), false);
  assert.equal(lyricHasContent("<0,100,0><100,200,0>"), false);
  assert.equal(lyricHasContent("(0,100,0)(100,200,0)"), false);
  assert.equal(lyricHasContent("[00:12.30]故事的小黄花"), true);
  assert.equal(lyricHasContent("(12000,500,0)故(12500,500,0)事"), true);
});

test("lyricMatchKey：小写并去空白标点", () => {
  assert.equal(lyricMatchKey("  Hello, World! "), "helloworld");
  assert.equal(lyricMatchKey("《晴天》- 周杰伦（Live）"), "晴天周杰伦live");
  assert.equal(lyricMatchKey(null), "");
});

test("lyricBigramDice：相同为 1、无交集为 0", () => {
  assert.equal(lyricBigramDice("晴天", "晴天"), 1);
  assert.equal(lyricBigramDice("晴天", "稻香"), 0);
  assert.equal(lyricBigramDice("", "晴天"), 0);
  assert.equal(lyricBigramDice("a", "a"), 1);
  assert.ok(lyricBigramDice("晴天娃娃", "晴天") > 0.4);
});

test("同名 + 同歌手 + 时长一致 → 高分且标签全对", () => {
  const scored = scoreLyricCandidate(SONG, { title: "晴天", artist: "周杰伦", duration: "4:30" });
  assert.equal(scored.score, 100 + 30 + 36);
  assert.equal(scored.sameTitle, true);
  assert.equal(scored.artistMatched, true);
  assert.equal(scored.differentVersion, false);
  assert.equal(scored.durationDiff, 1);
  assert.equal(scored.candSeconds, 270);
});

test("歌名包含原曲名 → 68 分档；歌名差太远 → null", () => {
  const longSong = { title: "一路向北", artist: "周杰伦", duration: "4:55" };
  const contains = scoreLyricCandidate(longSong, { title: "一路向北 (吉他版)", artist: "周杰伦", duration: "4:55" });
  assert.ok(contains);
  assert.equal(contains.sameTitle, false);
  // 标题带「吉他版」且原曲没有 → 判为不同版本并扣 25
  assert.equal(contains.differentVersion, true);
  assert.equal(contains.score, 68 - 25 + 30 + 36);
  // 短歌名（2 字）带后缀的候选相似度不够，直接不列出
  assert.equal(scoreLyricCandidate(SONG, { title: "晴天 (吉他版)", artist: "周杰伦", duration: "4:29" }), null);
  assert.equal(scoreLyricCandidate(SONG, { title: "夜曲", artist: "周杰伦", duration: "3:46" }), null);
  assert.equal(scoreLyricCandidate(SONG, { title: "", artist: "周杰伦" }), null);
});

test("原曲本身就是 live 时，候选 live 版不算不同版本", () => {
  const liveItem = { title: "晴天 (Live)", artist: "周杰伦", duration: "4:29" };
  const scored = scoreLyricCandidate(liveItem, { title: "晴天 Live", artist: "周杰伦", duration: "4:29" });
  assert.equal(scored.sameTitle, true);
  assert.equal(scored.differentVersion, false);
  assert.equal(scored.score, 100 + 30 + 36);
});

test("歌手不同只拿歌曲分；歌手包含关系给 22 分", () => {
  const stranger = scoreLyricCandidate(SONG, { title: "晴天", artist: "张三", duration: "4:29" });
  assert.equal(stranger.artistMatched, false);
  assert.equal(stranger.score, 100 + 36);
  const cover = scoreLyricCandidate({ title: "晴天", artist: "周杰伦" }, { title: "晴天", artist: "周杰伦翻唱团", duration: "4:29" });
  assert.equal(cover.artistMatched, true);
  assert.equal(cover.score, 100 + 22);
});

test("时长差决定加分/扣分：≤5s +26、≤10s +14、>20s -22", () => {
  const near = scoreLyricCandidate(SONG, { title: "晴天", artist: "周杰伦", duration: "4:34" });
  assert.equal(near.score, 100 + 30 + 26);
  assert.equal(near.durationDiff, 5);
  const off = scoreLyricCandidate(SONG, { title: "晴天", artist: "周杰伦", duration: "4:39" });
  assert.equal(off.score, 100 + 30 + 14);
  const far = scoreLyricCandidate(SONG, { title: "晴天", artist: "周杰伦", duration: "4:55" });
  assert.equal(far.score, 100 + 30 - 22);
  assert.equal(far.durationDiff, 26);
  // 任一方没有时长 → 不加不减，durationDiff 为 null
  const unknown = scoreLyricCandidate({ title: "晴天", artist: "周杰伦" }, { title: "晴天", artist: "周杰伦" });
  assert.equal(unknown.score, 130);
  assert.equal(unknown.durationDiff, null);
});

test("原曲时长可以来自 rawInfo.interval / Duration", () => {
  const fromRaw = scoreLyricCandidate({ title: "晴天", artist: "周杰伦", rawInfo: { interval: "04:29" } }, { title: "晴天", artist: "周杰伦", duration: "4:29" });
  assert.equal(fromRaw.durationDiff, 0);
  assert.equal(fromRaw.score, 166);
});

test("lyricPreviewText：跳过时间轴、逐字标记与署名行，取前三句", () => {
  const lyric = [
    "[00:00.00] 作词 : 周杰伦",
    "[00:01.00]作曲：周杰伦",
    "[00:05.00]故事的小黄花",
    "[8000,3000](8000,500,0)从(8500,500,0)出(9000,500,0)生(9500,500,0)的(10000,1500,0)那(11500,500,0)天",
    "[00:12.00]",
    "[00:15.00]吹着前奏望着天空",
    "[00:20.00]我想起花瓣试着掉落",
    "[00:25.00]第五句不显示",
  ].join("\n");
  assert.equal(lyricPreviewText(lyric), "故事的小黄花 / 从出生的那天 / 吹着前奏望着天空");
  assert.equal(lyricPreviewText(lyric, 1), "故事的小黄花");
  assert.equal(lyricPreviewText(""), "");
});

test("parseDurationSeconds：分秒串、秒、毫秒与非法值", () => {
  assert.equal(parseDurationSeconds("3:45"), 225);
  assert.equal(parseDurationSeconds("04:29"), 269);
  assert.equal(parseDurationSeconds("225"), 225);
  assert.equal(parseDurationSeconds("225000"), 225);
  assert.equal(parseDurationSeconds(""), 0);
  assert.equal(parseDurationSeconds("abc"), 0);
  assert.equal(parseDurationSeconds(null), 0);
});
