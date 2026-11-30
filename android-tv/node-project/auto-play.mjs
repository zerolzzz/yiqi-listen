export const DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS = Object.freeze([
  "DJ", "DJ版", "Remix", "Mix", "Extended Mix", "Club Mix", "Bootleg", "Mashup",
  "串烧", "劲爆", "喊麦", "慢摇", "车载DJ", "广场舞", "舞曲", "夜店", "电音版",
  "加速版", "抖音版", "咚鼓版", "重低音", "现场DJ", "Live DJ",
]);

export const DEFAULT_AUTO_PLAY_NOISY_KEYWORDS = Object.freeze([
  "Heavy Metal", "Death Metal", "Thrash Metal", "Metalcore", "Hard Rock", "Hardcore", "Hardstyle", "Dubstep", "Gabber",
  "重金属", "死亡金属", "金属核", "硬摇滚", "硬核", "蹦迪", "炸街", "高燃", "爆燃", "战歌", "躁动", "狂欢版",
]);

export const DEFAULT_CHILDREN_KEYWORDS = Object.freeze([
  "儿歌", "儿童", "宝宝", "童谣", "幼儿", "少儿", "亲子", "动画", "睡前",
  "贝瓦", "宝宝巴士", "小伴龙", "巧虎", "儿歌多多", "碰碰狐", "小蓓蕾", "童声",
  "两只老虎", "小星星", "拔萝卜", "数鸭子", "小燕子", "世上只有妈妈好",
  "让我们荡起双桨", "虫儿飞", "采蘑菇的小姑娘", "外婆的澎湖湾", "健康歌",
  "春天在哪里", "歌声与微笑", "娃哈哈",
]);

const BRACKETED_TEXT = /[（(【\[{《][^）)】\]}》]{0,100}[）)】\]}》]/gu;
const NON_WORD = /[\s_!"#$%&'()*+,\-./:;<=>?@\[\]^`{|}~\u00A0\u00AD\u2000-\u206F\u2190-\u2BFF\u2E00-\u2E7F\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]+/gu;
const ID_FIELDS = ["id", "songId", "song_id", "songmid", "songMid", "mid", "hash", "bvid"];
const STRUCTURED_FIELDS = [
  "genre", "genres", "tag", "tags", "style", "styles", "category", "categories",
  "version", "versionType", "version_type", "songType", "song_type", "trackType", "track_type",
];

export function normalizeSongText(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(BRACKETED_TEXT, " ")
    .replace(NON_WORD, "")
    .trim();
}

export function songIdentity(song) {
  const type = normalizeSongText(song?.type || "music") || "music";
  const source = normalizeSongText(song?.sourceKey || song?.source || song?.platform || "unknown") || "unknown";
  for (const field of ID_FIELDS) {
    const id = String(song?.[field] ?? "").trim();
    if (id && !/^(?:undefined|null|nan)$/i.test(id)) return `${type}:${source}:${id}`;
  }
  const title = normalizeSongText(song?.title || song?.name || song?.songName);
  const rawArtist = song?.artist || song?.singer || song?.author;
  const artistValue = Array.isArray(rawArtist)
    ? rawArtist.map((item) => typeof item === "object" ? item?.name : item).filter(Boolean).join("/")
    : typeof rawArtist === "object" ? rawArtist?.name : rawArtist;
  const artist = normalizeSongText(artistValue);
  return `${type}:meta:${title || "unknown"}:${artist || "unknown"}`;
}

export function songMetadataIdentity(song) {
  const type = normalizeSongText(song?.type || "music") || "music";
  const title = normalizeSongText(song?.title || song?.name || song?.songName);
  const rawArtist = song?.artist || song?.singer || song?.author;
  const artistValue = Array.isArray(rawArtist)
    ? rawArtist.map((item) => typeof item === "object" ? item?.name : item).filter(Boolean).join("/")
    : typeof rawArtist === "object" ? rawArtist?.name : rawArtist;
  const artist = normalizeSongText(artistValue);
  return `${type}:meta:${title || "unknown"}:${artist || "unknown"}`;
}

function flattenValues(value, output) {
  if (value == null) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 30)) flattenValues(item, output);
    return;
  }
  if (typeof value === "object") {
    for (const key of ["name", "title", "value", "label", "type"]) {
      if (key in value) flattenValues(value[key], output);
    }
    return;
  }
  output.push(String(value));
}

function structuredAutoPlayText(song) {
  const values = [];
  for (const field of STRUCTURED_FIELDS) {
    flattenValues(song?.[field], values);
    flattenValues(song?.rawInfo?.[field], values);
  }
  return values;
}

function keywordPattern(keyword) {
  const normalized = String(keyword ?? "").normalize("NFKC").trim().toLocaleLowerCase("en-US");
  if (!normalized) return null;
  if (/^[a-z0-9]+(?:[\s._-]+[a-z0-9]+)*$/i.test(normalized)) {
    const words = normalized.split(/[\s._-]+/).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`(^|[^a-z0-9])${words.join("[\\s._-]*")}([^a-z0-9]|$)`, "iu");
  }
  return null;
}

function textMatchesKeyword(value, keyword) {
  const pattern = keywordPattern(keyword);
  if (pattern) return pattern.test(String(value ?? "").normalize("NFKC").toLocaleLowerCase("en-US"));
  const needle = normalizeSongText(keyword);
  return Boolean(needle) && normalizeSongText(value).includes(needle);
}

export function autoPlayExclusion(song, keywords = DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS) {
  const structured = structuredAutoPlayText(song);
  const descriptive = [song?.title, song?.artist, song?.album].filter((value) => value != null).map(String);
  for (const keyword of keywords) {
    const structuredMatch = structured.find((value) => textMatchesKeyword(value, keyword));
    if (structuredMatch) return { excluded: true, keyword, field: "structured", value: structuredMatch };
  }
  for (const keyword of keywords) {
    const textMatch = descriptive.find((value) => textMatchesKeyword(value, keyword));
    if (textMatch) return { excluded: true, keyword, field: "text", value: textMatch };
  }
  return { excluded: false, keyword: "", field: "", value: "" };
}

export function autoPlayNoisyExclusion(song, keywords = DEFAULT_AUTO_PLAY_NOISY_KEYWORDS) {
  return autoPlayExclusion(song, keywords);
}

export function isChildrenSong(song, keywords = DEFAULT_CHILDREN_KEYWORDS) {
  const values = [
    song?.title, song?.artist, song?.album,
    ...structuredAutoPlayText(song),
  ].filter((value) => value != null);
  return keywords.some((keyword) => values.some((value) => textMatchesKeyword(value, keyword)));
}

export function isLikelyForeignSong(song) {
  const text = `${song?.title || ""} ${song?.artist || ""}`.normalize("NFKC");
  if (/[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u0400-\u052F\uA960-\uA97F\uAC00-\uD7AF\uD7B0-\uD7FF]/u.test(text)) return true;
  const han = (text.match(/[\u2E80-\u2EFF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/gu) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  return latin >= 5 && latin > han * 2;
}

function uniqueStages(recentHistorySize) {
  const limits = [recentHistorySize];
  if (recentHistorySize > 20) limits.push(20);
  if (recentHistorySize > 10) limits.push(10);
  return [
    ...[...new Set(limits)].map((recentLimit) => ({ name: `recent-${recentLimit}`, recentLimit, cooldown: true })),
    { name: "cooldown-only", recentLimit: 0, cooldown: true },
    { name: "avoid-immediate-repeat", recentLimit: 1, cooldown: false },
    { name: "last-resort", recentLimit: 0, cooldown: false },
  ];
}

function chooseRandom(items, random) {
  if (!items.length) return null;
  const value = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
  return items[Math.floor(value * items.length)];
}

function boundedProbability(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
}

function chartWeight(entry, config) {
  const weights = config?.chartSourceWeights && typeof config.chartSourceWeights === "object"
    ? config.chartSourceWeights
    : { hot: 0.5, new: 0.25, rising: 0.25 };
  const sources = Array.isArray(entry.song?.chartSources) && entry.song.chartSources.length
    ? entry.song.chartSources
    : [entry.song?.chartSource || "hot"];
  const ranks = entry.song?.chartRanks && typeof entry.song.chartRanks === "object" ? entry.song.chartRanks : {};
  let sourceWeight = 0;
  let bestRank = Number(entry.song?.chartRank) || Number.POSITIVE_INFINITY;
  for (const source of sources) {
    sourceWeight += Math.max(0, Number(weights[source]) || 0);
    bestRank = Math.min(bestRank, Math.max(1, Number(ranks[source]) || Number.POSITIVE_INFINITY));
  }
  if (!Number.isFinite(bestRank)) bestRank = 100;
  // 榜首权重更高，同时给 100～200 名保留稳定的基础概率。
  const rankWeight = 0.28 + 0.72 / Math.sqrt(bestRank);
  const platformWeights = config?.platformSourceWeights && typeof config.platformSourceWeights === "object"
    ? config.platformSourceWeights
    : { tx: 1, wy: 1, kw: 1, kg: 1 };
  const platforms = Array.isArray(entry.song?.chartPlatforms) && entry.song.chartPlatforms.length
    ? entry.song.chartPlatforms
    : [entry.song?.sourceKey || "wy"];
  const platformWeight = platforms.reduce((sum, platform) => sum + Math.max(0, Number(platformWeights[platform]) || 0), 0)
    / Math.max(1, platforms.length);
  const languageWeight = config?.preferChineseInAutoPlay !== false && isLikelyForeignSong(entry.song)
    ? Math.max(0.01, Math.min(1, Number(config?.foreignLanguageWeight) || 0.15))
    : 1;
  return Math.max(0.01, sourceWeight || 0.01) * Math.max(0.01, platformWeight || 0.01) * rankWeight * languageWeight;
}

function chooseWeighted(items, config, random) {
  if (!items.length) return null;
  const weighted = items.map((entry) => ({ entry, weight: chartWeight(entry, config) }));
  const total = weighted.reduce((sum, item) => sum + item.weight, 0);
  if (!(total > 0)) return chooseRandom(items, random);
  let cursor = Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * total;
  for (const item of weighted) {
    cursor -= item.weight;
    if (cursor < 0) return item.entry;
  }
  return weighted.at(-1)?.entry || null;
}

function chooseChartBucket(candidates, orderedHistory, config, options, random) {
  const played = options.currentChartPlayedSet instanceof Set
    ? options.currentChartPlayedSet
    : new Set(options.currentChartPlayedSet || []);
  const added = options.newChartSongs instanceof Set
    ? options.newChartSongs
    : new Set(options.newChartSongs || []);
  const everPlayed = new Set(orderedHistory.flatMap((entry) => [entry.identity, entry.canonical]));
  const unplayed = candidates.filter((entry) => !played.has(entry.identity) && !played.has(entry.canonical));
  const fresh = unplayed.filter((entry) => (added.has(entry.identity) || added.has(entry.canonical))
    && !everPlayed.has(entry.identity) && !everPlayed.has(entry.canonical));

  const preferUnplayed = config?.preferUnplayedInCurrentRound !== false;
  const freshProbability = boundedProbability(config?.newSongExploreProbability, 0.3);
  const unplayedProbability = boundedProbability(config?.unplayedSongProbability, 0.5);
  const otherProbability = boundedProbability(config?.otherSongProbability, 0.2);
  const groups = [];
  if (fresh.length && freshProbability > 0) groups.push({ name: "new-chart-song", items: fresh, weight: freshProbability });
  if (unplayed.length && preferUnplayed) {
    let weight = unplayedProbability;
    if (!fresh.length) weight += freshProbability;
    groups.push({ name: "current-round-unplayed", items: unplayed, weight });
  }
  let otherWeight = otherProbability + (preferUnplayed ? 0 : unplayedProbability);
  if (!unplayed.length) otherWeight += freshProbability + (preferUnplayed ? unplayedProbability : 0);
  if (candidates.length && otherWeight > 0) groups.push({ name: "other-chart-song", items: candidates, weight: otherWeight });
  if (!groups.length) groups.push({ name: "all-candidates", items: candidates, weight: 1 });

  const total = groups.reduce((sum, group) => sum + group.weight, 0);
  let cursor = Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * total;
  let selectedGroup = groups.at(-1);
  for (const group of groups) {
    cursor -= group.weight;
    if (cursor < 0) { selectedGroup = group; break; }
  }
  return {
    selected: chooseWeighted(selectedGroup.items, config, random),
    bucket: selectedGroup.name,
    freshCount: fresh.length,
    unplayedCount: unplayed.length,
    playedCount: candidates.length - unplayed.length,
  };
}

export function selectAutoPlayCandidate(songs, history, config, options = {}) {
  const now = Number(options.now) || Date.now();
  const random = typeof options.random === "function" ? options.random : Math.random;
  const recentHistorySize = Math.max(0, Number(config?.recentHistorySize) || 0);
  const cooldownMs = Math.max(0, Number(config?.repeatCooldownMinutes) || 0) * 60_000;
  const keywords = Array.isArray(config?.autoPlayExcludeKeywords) ? config.autoPlayExcludeKeywords : DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS;
  const excludeDj = config?.excludeDjInAutoPlay !== false;
  const uniqueSongs = [];
  const seen = new Set();
  let duplicateFiltered = 0;
  let djFiltered = 0;
  let noisyFiltered = 0;
  let childrenFiltered = 0;
  let foreignLanguageCandidates = 0;
  for (const song of Array.isArray(songs) ? songs : []) {
    const identity = songIdentity(song);
    const canonical = songMetadataIdentity(song);
    if (seen.has(canonical)) {
      duplicateFiltered += 1;
      continue;
    }
    seen.add(canonical);
    if (excludeDj && autoPlayExclusion(song, keywords).excluded) {
      djFiltered += 1;
      continue;
    }
    if (config?.excludeNoisyInAutoPlay !== false
      && autoPlayNoisyExclusion(song, config?.autoPlayNoisyKeywords || DEFAULT_AUTO_PLAY_NOISY_KEYWORDS).excluded) {
      noisyFiltered += 1;
      continue;
    }
    if (config?.childrenMode === true && !isChildrenSong(song, config?.childrenKeywords || DEFAULT_CHILDREN_KEYWORDS)) {
      childrenFiltered += 1;
      continue;
    }
    if (isLikelyForeignSong(song)) foreignLanguageCandidates += 1;
    uniqueSongs.push({ song, identity, canonical });
  }

  const orderedHistory = [...(Array.isArray(history) ? history : [])]
    .map((entry) => ({
      ...entry,
      identity: entry.identity || entry.songKey || songIdentity(entry.item || entry),
      canonical: entry.canonical || songMetadataIdentity(entry.item || entry),
    }))
    .sort((left, right) => Number(right.playedAt || 0) - Number(left.playedAt || 0));
  const latestByIdentity = new Map();
  for (const entry of orderedHistory) {
    if (!latestByIdentity.has(entry.identity)) latestByIdentity.set(entry.identity, Number(entry.playedAt || 0));
    if (!latestByIdentity.has(entry.canonical)) latestByIdentity.set(entry.canonical, Number(entry.playedAt || 0));
  }

  const stages = uniqueStages(recentHistorySize);
  const attempts = [];
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index];
    const recent = new Set(orderedHistory.slice(0, stage.recentLimit).flatMap((entry) => [entry.identity, entry.canonical]));
    let recentFiltered = 0;
    let cooldownFiltered = 0;
    const candidates = uniqueSongs.filter((entry) => {
      if (recent.has(entry.identity) || recent.has(entry.canonical)) {
        recentFiltered += 1;
        return false;
      }
      const lastPlayedAt = Math.max(latestByIdentity.get(entry.identity) || 0, latestByIdentity.get(entry.canonical) || 0);
      if (stage.cooldown && cooldownMs > 0 && lastPlayedAt >= now - cooldownMs) {
        cooldownFiltered += 1;
        return false;
      }
      return true;
    });
    attempts.push({ level: stage.name, recentFiltered, cooldownFiltered, remaining: candidates.length });
    if (!candidates.length) continue;

    let selectable = candidates;
    if (stage.name === "avoid-immediate-repeat" || stage.name === "last-resort") {
      const sorted = [...candidates].sort((left, right) =>
        Math.max(latestByIdentity.get(left.identity) || 0, latestByIdentity.get(left.canonical) || 0)
        - Math.max(latestByIdentity.get(right.identity) || 0, latestByIdentity.get(right.canonical) || 0));
      selectable = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 3)));
    }
    const chartChoice = chooseChartBucket(selectable, orderedHistory, config, options, random);
    const selected = chartChoice.selected;
    return {
      selected: selected?.song || null,
      identity: selected?.identity || "",
      bucket: chartChoice.bucket,
      level: stage.name,
      degraded: index > 0,
      attempts,
      stats: {
        total: Array.isArray(songs) ? songs.length : 0,
        duplicateFiltered,
        djFiltered,
        noisyFiltered,
        childrenFiltered,
        foreignLanguageCandidates,
        recentFiltered,
        cooldownFiltered,
        currentRoundUnplayed: chartChoice.unplayedCount,
        currentRoundPlayed: chartChoice.playedCount,
        newChartCandidates: chartChoice.freshCount,
        remaining: candidates.length,
      },
    };
  }

  return {
    selected: null,
    identity: "",
    level: "none",
    degraded: true,
    attempts,
    stats: {
      total: Array.isArray(songs) ? songs.length : 0,
      duplicateFiltered,
      djFiltered,
      noisyFiltered,
      childrenFiltered,
      foreignLanguageCandidates,
      recentFiltered: 0,
      cooldownFiltered: 0,
      remaining: 0,
    },
  };
}
