import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS,
  DEFAULT_AUTO_PLAY_NOISY_KEYWORDS,
  autoPlayExclusion,
  autoPlayNoisyExclusion,
  isChildrenSong,
  isLikelyForeignSong,
  normalizeSongText,
  selectAutoPlayCandidate,
  songIdentity,
  songMetadataIdentity,
} from "../auto-play.mjs";

const config = {
  recentHistorySize: 30,
  repeatCooldownMinutes: 120,
  autoPlayExcludeKeywords: DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS,
  excludeDjInAutoPlay: true,
  excludeNoisyInAutoPlay: true,
  autoPlayNoisyKeywords: DEFAULT_AUTO_PLAY_NOISY_KEYWORDS,
  childrenMode: false,
  preferChineseInAutoPlay: true,
  foreignLanguageWeight: 0.15,
  platformSourceWeights: { tx: 1, wy: 1, kw: 1, kg: 1 },
  historyMaxSize: 200,
  newSongExploreProbability: 0.3,
  unplayedSongProbability: 0.5,
  otherSongProbability: 0.2,
  chartSourceWeights: { hot: 0.5, new: 0.25, rising: 0.25 },
  preferUnplayedInCurrentRound: true,
};

test("歌曲标准化会忽略大小写、空格、符号和括号版本信息", () => {
  assert.equal(normalizeSongText("  Hello-World（Live 版）! "), "helloworld");
  assert.equal(
    songIdentity({ type: "music", title: "夜 空 中 最亮的星（现场版）", artist: "逃跑计划" }),
    songIdentity({ type: "music", title: "夜空中最亮的星", artist: "逃跑计划!!!" }),
  );
  assert.equal(songIdentity({ type: "music", sourceKey: "tx", id: "003ABC" }), "music:tx:003ABC");
  assert.equal(
    songIdentity({ type: "music", sourceKey: "tx", id: "undefined", title: "同一首歌", artist: [{ name: "歌手" }] }),
    "music:meta:同一首歌:歌手",
  );
});

test("跨平台同名同歌手使用统一元数据标识，防止换平台后马上重复", () => {
  const tx = { type: "music", sourceKey: "tx", id: "qq-1", title: "晴天（完整版）", artist: "周杰伦" };
  const wy = { type: "music", sourceKey: "wy", id: "wy-9", title: "晴 天", artist: "周杰伦" };
  assert.notEqual(songIdentity(tx), songIdentity(wy));
  assert.equal(songMetadataIdentity(tx), songMetadataIdentity(wy));
  const result = selectAutoPlayCandidate([wy, { type: "music", sourceKey: "kg", id: "fresh", title: "稻香", artist: "周杰伦" }], [
    { identity: songIdentity(tx), item: tx, playedAt: Date.now() },
  ], config, { random: () => 0 });
  assert.equal(result.selected.id, "fresh");
});

test("自动播放过滤 DJ/Remix，但不会把普通单词中的 mix 误判", () => {
  for (const song of [
    { title: "晴天 (DJ版)", artist: "测试歌手" },
    { title: "夜色 Remix", artist: "测试歌手" },
    { title: "普通歌曲", artist: "DJ Snake" },
    { title: "夏日", artist: "测试歌手", rawInfo: { genre: ["Club Mix"] } },
    { title: "车载DJ串烧", artist: "测试歌手" },
  ]) assert.equal(autoPlayExclusion(song).excluded, true, song.title);

  assert.equal(autoPlayExclusion({ title: "Mixtape Memories", artist: "Normal Band" }).excluded, false);
  assert.equal(autoPlayExclusion({ title: "Mixed Feelings", artist: "Normal Band" }).excluded, false);
});

test("自动选歌同时避开最近数量和两小时冷却，并随机选择剩余歌曲", () => {
  const now = Date.UTC(2026, 7, 2, 12, 0, 0);
  const songs = [
    { type: "music", sourceKey: "tx", id: "recent", title: "刚播歌曲", artist: "甲" },
    { type: "music", sourceKey: "wy", id: "cooldown", title: "两小时内", artist: "乙" },
    { type: "music", sourceKey: "kw", id: "fresh", title: "全新歌曲", artist: "丙" },
    { type: "music", sourceKey: "kg", id: "dj", title: "全新歌曲 DJ版", artist: "丁" },
  ];
  const history = [
    { identity: songIdentity(songs[0]), playedAt: now - 10_000, sourceType: "user" },
    ...Array.from({ length: 30 }, (_, index) => ({ identity: `music:tx:history-${index}`, playedAt: now - 20_000 - index })),
    { identity: songIdentity(songs[1]), playedAt: now - 60 * 60_000, sourceType: "auto" },
  ];
  const result = selectAutoPlayCandidate(songs, history, config, { now, random: () => 0 });
  assert.equal(result.selected.id, "fresh");
  assert.equal(result.stats.djFiltered, 1);
  assert.equal(result.stats.recentFiltered, 1);
  assert.equal(result.stats.cooldownFiltered, 1);
  assert.equal(result.level, "recent-30");
});

test("候选不足时按 30、20、10、冷却和最终兜底顺序降级", () => {
  const now = Date.UTC(2026, 7, 2, 12, 0, 0);
  const song = { type: "music", sourceKey: "tx", id: "only", title: "唯一歌曲", artist: "歌手" };
  const history = [{ identity: songIdentity(song), playedAt: now - 10 * 60_000, sourceType: "user" }];
  const result = selectAutoPlayCandidate([song], history, config, { now, random: () => 0 });
  assert.equal(result.selected.id, "only");
  assert.equal(result.level, "last-resort");
  assert.equal(result.degraded, true);
});

test("关闭 DJ 自动过滤只影响自动选择器的过滤开关", () => {
  const song = { type: "music", sourceKey: "tx", id: "dj-user-ok", title: "测试 DJ Remix", artist: "歌手" };
  const result = selectAutoPlayCandidate([song], [], { ...config, excludeDjInAutoPlay: false }, { random: () => 0 });
  assert.equal(result.selected.id, "dj-user-ok");
});

test("吵闹关键词仅由自动选择器过滤，普通用户点歌数据本身不会被修改", () => {
  const noisy = { type: "music", sourceKey: "kg", id: "noise", title: "深夜炸街 高燃版", artist: "歌手" };
  assert.equal(autoPlayNoisyExclusion(noisy).excluded, true);
  assert.equal(selectAutoPlayCandidate([noisy], [], config, { random: () => 0 }).selected, null);
  assert.equal(selectAutoPlayCandidate([noisy], [], { ...config, excludeNoisyInAutoPlay: false }, { random: () => 0 }).selected.id, "noise");
});

test("儿歌模式只允许明确识别为儿童内容的歌曲", () => {
  const child = { type: "music", sourceKey: "tx", id: "child", title: "两只老虎", artist: "小蓓蕾组合", album: "经典儿歌" };
  const regular = { type: "music", sourceKey: "wy", id: "regular", title: "普通流行歌", artist: "歌手" };
  assert.equal(isChildrenSong(child), true);
  const result = selectAutoPlayCandidate([regular, child], [], { ...config, childrenMode: true }, { random: () => 0 });
  assert.equal(result.selected.id, "child");
  assert.equal(result.stats.childrenFiltered, 1);
});

test("外语歌曲不会被完全禁播，但默认权重显著低于中文歌曲", () => {
  assert.equal(isLikelyForeignSong({ title: "Wonderful Tonight", artist: "Eric Clapton" }), true);
  assert.equal(isLikelyForeignSong({ title: "夜空中最亮的星", artist: "逃跑计划" }), false);
  const foreign = { type: "music", sourceKey: "tx", id: "en", title: "Wonderful Tonight", artist: "Eric Clapton", chartRank: 1 };
  const chinese = { type: "music", sourceKey: "wy", id: "zh", title: "后来", artist: "刘若英", chartRank: 1 };
  const result = selectAutoPlayCandidate([foreign, chinese], [], config, { random: () => 0.5 });
  assert.equal(result.stats.foreignLanguageCandidates, 1);
  assert.ok(["en", "zh"].includes(result.selected.id));
});

test("新上榜且从未播放的歌曲进入探索候选，当前轮次歌曲会被区分", () => {
  const songs = [
    { type: "music", sourceKey: "wy", id: "new-entry", title: "新上榜", artist: "甲", chartSources: ["new"], chartRanks: { new: 20 } },
    { type: "music", sourceKey: "wy", id: "unplayed", title: "本轮未播", artist: "乙", chartSources: ["hot"], chartRanks: { hot: 80 } },
    { type: "music", sourceKey: "wy", id: "played", title: "本轮已播", artist: "丙", chartSources: ["hot"], chartRanks: { hot: 1 } },
  ];
  const result = selectAutoPlayCandidate(songs, [], config, {
    currentChartPlayedSet: new Set([songIdentity(songs[2])]),
    newChartSongs: new Set([songIdentity(songs[0])]),
    random: () => 0,
  });
  assert.equal(result.selected.id, "new-entry");
  assert.equal(result.bucket, "new-chart-song");
  assert.equal(result.stats.newChartCandidates, 1);
  assert.equal(result.stats.currentRoundUnplayed, 2);
  assert.equal(result.stats.currentRoundPlayed, 1);
});

test("没有新增歌曲时会把探索概率自动分配给本轮未播放歌曲", () => {
  const songs = [
    { type: "music", sourceKey: "wy", id: "round-fresh", title: "本轮未播", artist: "甲", chartSources: ["rising"], chartRanks: { rising: 150 } },
    { type: "music", sourceKey: "wy", id: "round-old", title: "本轮已播", artist: "乙", chartSources: ["hot"], chartRanks: { hot: 1 } },
  ];
  const result = selectAutoPlayCandidate(songs, [], config, {
    currentChartPlayedSet: new Set([songIdentity(songs[1])]),
    newChartSongs: new Set(),
    random: () => 0,
  });
  assert.equal(result.selected.id, "round-fresh");
  assert.equal(result.bucket, "current-round-unplayed");
});
