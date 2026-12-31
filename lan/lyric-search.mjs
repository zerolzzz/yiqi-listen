// 歌词搜索候选打分（r79）：用户点「找一下歌词」后，server.mjs 拿歌名 + 歌手去其余平台搜，
// 这里负责把候选排好序、打标签（同名 / 歌手是否对得上 / 版本词 / 时长差）并生成首句预览。
// 纯函数，不碰网络与数据库，便于单测（lan/tests/lyric-search.test.mjs）。

export const LYRIC_SOURCE_LABELS = { wy: "网易云音乐", tx: "QQ音乐", kw: "酷我音乐", kg: "酷狗音乐", mg: "咪咕音乐" };

/** "3:45" / "225" / 225000(毫秒) → 秒数；无效返回 0。 */
export function parseDurationSeconds(value) {
  if (value == null) return 0;
  const text = String(value).trim();
  if (!text) return 0;
  if (text.includes(":")) {
    const parts = text.split(":").map((part) => Number(part) || 0);
    return parts.reduce((total, part) => total * 60 + part, 0);
  }
  const numeric = Number(text);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return numeric > 10_000 ? Math.round(numeric / 1000) : numeric;
}

/** 去掉时间轴/逐字标记后还有没有正文。 */
export function lyricHasContent(text) {
  return String(text || "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/<\/?\d+,\d+(?:,\d+)?>/g, "")
    .replace(/\(\d+,\d+(?:,\d+)?\)/g, "")
    .trim().length > 0;
}

/** 歌名/歌手比对用：小写 + 去空白与标点。 */
export function lyricMatchKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[\s\-_()（）[\]【】{}《》'·・.。,，、!！?？~～&/\\]/g, "");
}

/** 两个字串的二元组 Dice 相似度（0~1），用来认「歌名相近」。 */
export function lyricBigramDice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map();
  for (let i = 0; i < a.length - 1; i += 1) {
    const gram = a.slice(i, i + 2);
    grams.set(gram, (grams.get(gram) || 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const gram = b.slice(i, i + 2);
    const count = grams.get(gram) || 0;
    if (count > 0) {
      hit += 1;
      grams.set(gram, count - 1);
    }
  }
  return (2 * hit) / (a.length - 1 + b.length - 1);
}

// 版本词：候选标题里有、原曲标题里没有 → 大概率不是原曲的歌词。
export const LYRIC_VERSION_HINTS = /(live|现场|演唱会|伴奏|纯音乐|instrumental|inst\.?|off.?vocal|karaoke|remix|dj版|\bdj\b|降调|升调|变速|女声版|男声版|钢琴版|吉他版|翻唱|cover)/i;

/**
 * 给一个候选打分：歌名精确 100 / 包含 68 / Dice≥0.5 按比例×60；版本词 -25；
 * 歌手相同 +30 / 包含 +22 / Dice≥0.5 +12；时长差 ≤2s +36、≤5s +26、≤10s +14、>20s -22。
 * 歌名差太远（Dice<0.5）或没歌名返回 null。调用方再用 score < 55 过滤。
 */
export function scoreLyricCandidate(item, candidate) {
  const targetKey = lyricMatchKey(item?.title);
  const candKey = lyricMatchKey(candidate?.title);
  if (!targetKey || !candKey) return null;
  let score = 0;
  let sameTitle = false;
  if (candKey === targetKey) {
    score += 100;
    sameTitle = true;
  } else if (targetKey.length >= 3 && (candKey.includes(targetKey) || targetKey.includes(candKey))) {
    score += 68;
  } else {
    const similarity = lyricBigramDice(targetKey, candKey);
    if (similarity < 0.5) return null;
    score += Math.round(similarity * 60);
  }
  const itemHasVersionHint = LYRIC_VERSION_HINTS.test(String(item?.title || ""));
  const candidateHasVersionHint = LYRIC_VERSION_HINTS.test(String(candidate?.title || ""));
  let differentVersion = false;
  if (candidateHasVersionHint && !itemHasVersionHint) {
    score -= 25;
    differentVersion = true;
  }
  const targetArtist = lyricMatchKey(item?.artist);
  const candArtist = lyricMatchKey(candidate?.artist);
  let artistMatched = false;
  if (targetArtist && candArtist) {
    if (targetArtist === candArtist) {
      score += 30;
      artistMatched = true;
    } else if (targetArtist.includes(candArtist) || candArtist.includes(targetArtist)) {
      score += 22;
      artistMatched = true;
    } else if (lyricBigramDice(targetArtist, candArtist) >= 0.5) {
      score += 12;
      artistMatched = true;
    }
  }
  const targetSeconds = parseDurationSeconds(item?.duration)
    || parseDurationSeconds(item?.rawInfo?.interval)
    || parseDurationSeconds(item?.rawInfo?.Duration)
    || 0;
  const candSeconds = parseDurationSeconds(candidate?.duration) || 0;
  let durationDiff = null;
  if (targetSeconds > 0 && candSeconds > 0) {
    durationDiff = Math.round(candSeconds - targetSeconds);
    const absDiff = Math.abs(durationDiff);
    if (absDiff <= 2) score += 36;
    else if (absDiff <= 5) score += 26;
    else if (absDiff <= 10) score += 14;
    else if (absDiff > 20) score -= 22;
  }
  return { score, sameTitle, artistMatched, differentVersion, durationDiff, candSeconds };
}

/** 歌词首几句纯文本（去掉时间轴/逐字标记/署名行），给结果列表当预览。 */
export function lyricPreviewText(lyric, maxLines = 3) {
  const lines = [];
  for (const raw of String(lyric || "").split(/\r?\n/)) {
    const text = raw
      .replace(/\[[^\]]*\]/g, "")
      .replace(/<\/?\d+,\d+(?:,\d+)?>/g, "")
      .replace(/\(\d+,\d+(?:,\d+)?\)/g, "")
      .trim();
    if (!text) continue;
    if (/^(作词|作曲|编曲|制作|出品|监制|混音|母带|录音|和声|吉他|贝斯|鼓|键盘|弦乐|OP|SP|词|曲)\s*[:：]/.test(text)) continue;
    lines.push(text);
    if (lines.length >= maxLines) break;
  }
  return lines.join(" / ").slice(0, 160);
}
