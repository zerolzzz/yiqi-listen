export function isThirtySecondPreview(duration) {
  const seconds = Number(duration);
  return Number.isFinite(seconds) && seconds >= 25 && seconds <= 35.5;
}

export function parseDurationSeconds(value) {
  if (typeof value === "number") return value > 10_000 ? value / 1000 : value;
  const text = String(value || "").trim();
  const match = text.match(/^(\d+):(\d{1,2})$/);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  const number = Number(text);
  return Number.isFinite(number) ? (number > 10_000 ? number / 1000 : number) : 0;
}

export function shuffleItems(items, random = Math.random) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

/* ============================================================
   播放卡死判定（2026-11-06）
   ------------------------------------------------------------
   音乐平台的直链有时播到一半就失效或被限速：<audio> 既不报 error、
   也不触发 ended，paused 还是 false，表现就是「看着在放，其实没声音」，
   队列永远不前进。这里盯住 currentTime 是否还在走：
     · 已经出过声 → 卡住 stallMs 就判定卡死
     · 还没出过声（刚换歌/还在缓冲）→ 只给 startupMs，别误杀慢网络
     · 暂停或拖动进度时不参与判定，并把计时重置
   ============================================================ */

export function createStallWatch(now = Date.now()) {
  return { markAt: now, markTime: -1 };
}

export function advanceStallWatch(watch, now, audio, options = {}) {
  const stallMs = Number(options.stallMs ?? 12_000);
  const startupMs = Number(options.startupMs ?? 25_000);
  const currentTime = Number(audio?.currentTime) || 0;
  const base = watch || createStallWatch(now);

  if (audio?.paused || audio?.seeking) {
    return { markAt: now, markTime: currentTime, stalled: false };
  }

  const moved = currentTime !== base.markTime;
  const markAt = moved ? now : base.markAt;
  const markTime = moved ? currentTime : base.markTime;
  // markTime 为 0 说明这一首还没真正出过声，用更宽松的启动时限
  const limit = markTime > 0 ? stallMs : startupMs;
  return { markAt, markTime, stalled: now - markAt >= limit };
}

/* ============================================================
   换源候选判定（2026-11-06）
   ------------------------------------------------------------
   主平台解析失败时，会用「歌名 + 歌手」到别的平台重新搜一遍。
   老逻辑只给歌名打分（同名直接 100 分，歌手对不上也照样通过），
   结果同名不同人的翻唱被当成原唱播出去：
   周杰伦《落泪情绪零碎》就会「有时原唱、有时翻唱」。
   这里把判定收成一条纯函数，方便单测：
     1. 歌名必须对得上，完全一致优先
     2. 原曲有歌手时，候选歌手必须能对上；对不上就当它是另一首歌
     3. 候选带翻唱/伴奏/铃声等标记的排除（原曲本身带这些标记时不误伤）
     4. 候选歌手信息缺失时，只接受「同名 + 时长或专辑对得上」
   ============================================================ */

const UNKNOWN_ARTISTS = new Set([
  "", "未知", "未知歌手", "未知艺术家", "佚名", "群星",
  "unknown", "unknownartist", "variousartists",
]);

// 命中即排除：这些基本可以确定不是原唱录音室版本
const STRONG_COVER_MARKERS = [
  "翻唱", "翻自", "cover", "伴奏", "纯音乐", "instrumental", "karaoke", "消音", "ktv",
  "铃声", "铃音", "试听", "片段", "剪辑", "恶搞", "鬼畜", "模仿", "致敬", "童声", "儿歌",
  "钢琴曲", "八音盒", "口琴版", "葫芦丝",
];

// 命中只降权：现场版、DJ 版仍可能是用户想听的那首歌
const WEAK_COVER_MARKERS = [
  "live", "现场", "dj", "remix", "混音", "慢摇",
  "女声版", "男声版", "吉他版", "钢琴版", "古筝版", "翻版",
];

export function normalizeMusicText(value) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .replace(/[（(\[【{].{0,100}?[）)\]】}]/gu, " ")
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function hasAnyMarker(text, markers) {
  return markers.some((marker) => text.includes(marker));
}

/**
 * 从一批搜索结果里挑出最可信的原唱候选。
 * @param {{title?:string, artist?:string, album?:string, duration?:string|number}} item 原曲
 * @param {Array<object>} songs 候选搜索结果
 * @param {{minScore?:number}} [options]
 * @returns {{song:object, score:number, exact:boolean, artistVerified:boolean, albumMatch:boolean, durationClose:boolean}|null}
 */
export function pickBestMusicMatch(item, songs, options = {}) {
  if (!item || !Array.isArray(songs) || !songs.length) return null;
  const minScore = Number(options.minScore ?? 60);
  const wantedTitle = normalizeMusicText(item.title);
  if (!wantedTitle) return null;

  const wantedArtist = normalizeMusicText(item.artist);
  const wantedAlbum = normalizeMusicText(item.album);
  const wantedDuration = parseDurationSeconds(item.duration);
  const wantedArtistKnown = Boolean(wantedArtist) && !UNKNOWN_ARTISTS.has(wantedArtist);
  const itemRaw = `${item.title || ""} ${item.artist || ""}`.toLowerCase();
  const itemHasStrong = hasAnyMarker(itemRaw, STRONG_COVER_MARKERS);
  const itemHasWeak = hasAnyMarker(itemRaw, WEAK_COVER_MARKERS);

  let best = null;
  for (const song of songs) {
    if (!song || typeof song !== "object") continue;
    const title = normalizeMusicText(song.title);
    if (!title) continue;

    const exact = title === wantedTitle;
    // 允许「完整版 / 电影版」这类后缀，但太短的包含关系不算同名
    // （「落泪」包含在「落泪情绪零碎」里，可它们是两首歌）
    const lengthRatio = Math.min(title.length, wantedTitle.length) / Math.max(title.length, wantedTitle.length);
    const partial = !exact && lengthRatio >= 0.7
      && (title.includes(wantedTitle) || wantedTitle.includes(title));
    if (!exact && !partial) continue;

    // 标记要按原始文本判断：括号里的 (Cover: 周杰伦) 会在 normalize 时被抹掉
    const rawSong = `${song.title || ""} ${song.artist || ""}`.toLowerCase();
    if (!itemHasStrong && hasAnyMarker(rawSong, STRONG_COVER_MARKERS)) continue;

    const artist = normalizeMusicText(song.artist);
    const artistKnown = Boolean(artist) && !UNKNOWN_ARTISTS.has(artist);

    let score = exact ? 70 : 45;
    let artistVerified = false;
    if (wantedArtistKnown && artistKnown) {
      const sameArtist = artist.includes(wantedArtist) || wantedArtist.includes(artist);
      if (!sameArtist) continue;       // 同名不同人：这是另一首歌，宁可不用
      score += 25;
      artistVerified = true;
    }

    if (!itemHasWeak && hasAnyMarker(rawSong, WEAK_COVER_MARKERS)) score -= 15;

    const album = normalizeMusicText(song.album);
    const albumMatch = Boolean(wantedAlbum) && album === wantedAlbum;
    if (albumMatch) score += 5;

    let durationClose = false;
    const songDuration = parseDurationSeconds(song.duration);
    if (wantedDuration > 0 && songDuration > 0) {
      const diff = Math.abs(wantedDuration - songDuration);
      if (diff <= 3) { score += 10; durationClose = true; }
      else if (diff <= 8) score += 5;
      else if (diff > 30) score -= 10;
    }

    // 证据规则：
    // · 原曲有歌手 + 候选歌手对得上 → 可信
    // · 原曲有歌手 + 候选没写歌手 → 必须同名且时长或专辑能佐证
    // · 原曲没有歌手信息 → 只认同名
    const almost = exact && (durationClose || albumMatch);
    if (wantedArtistKnown) {
      if (!artistVerified && !almost) continue;
    } else if (!exact) {
      continue;
    }
    if (score < minScore) continue;

    if (!best
      || score > best.score
      || (score === best.score && exact && !best.exact)) {
      best = { song, score, exact, artistVerified, albumMatch, durationClose };
    }
  }
  return best;
}
