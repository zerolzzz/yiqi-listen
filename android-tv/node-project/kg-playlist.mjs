import crypto from "node:crypto";

function singerText(value) {
  if (!Array.isArray(value)) return "";
  return value.map((entry) => typeof entry === "string" ? entry : String(entry?.name || entry?.SingerName || entry?.singerName || "")).filter(Boolean).join(" / ");
}

function kgSongFromRecord(item, playlistName = "酷狗音乐") {
  const filenameValue = String(item.filename || item.fileName || item.FileName || "").trim();
  const nameValue = String(item.name || "").trim();
  const filename = filenameValue || (nameValue.includes(" - ") ? nameValue : "");
  const [artist, ...titleParts] = filename.split(" - ");
  const parsedTitle = String(titleParts.join(" - ") || filename || "").replace(/\.[A-Za-z0-9]{1,8}$/, "");
  const title = String(item.songname || item.SongName || item.song_name || item.audio_name || item.AudioName || item.ori_audio_name || item.OriSongName || item.title || item.name || parsedTitle).trim();
  const musicId = String(
    item.album_audio_id || item.audio_id || item.audioId || item.Audioid || item.album_audioid || item.rp_id ||
    item.songmid || item.id || item.hash || item.Hash || item.FileHash || item.file_hash || item.audio_info?.hash || "",
  );
  if (!musicId || !title) return null;
  const durationMs = Number(item.timelength ?? item.timelen ?? item.time_length ?? 0) || 0;
  let rawDuration = Number(item.duration ?? item.Duration ?? item.audio_info?.duration ?? 0) || 0;
  if (!rawDuration && durationMs) rawDuration = durationMs / 1000;
  const singerValue = item.singername || item.SingerName || item.singer || item.author_name || item.AuthorName || item.authorName || "";
  const singer = String(Array.isArray(item.singerinfo || item.authors) ? singerText(item.singerinfo || item.authors) : singerValue || artist || "未知歌手").trim() || "未知歌手";
  const finalTitle = title.startsWith(`${singer} - `) ? title.slice(singer.length + 3).trim() : title;
  const coverRaw = String(
    item.imgurl || item.image || item.album_audio_img || item.pic || item.picUrl || item.img || item.Image || item.cover ||
    item.trans_param?.union_cover || item.album_info?.sizable_cover || item.albuminfo?.sizable_cover || "",
  ).replace("{size}", "400").replace(/^http:\/\//, "https://");
  return {
    type: "music",
    id: musicId,
    title: finalTitle,
    artist: singer,
    album: String(item.album_name || item.AlbumName || item.albumname || item.albuminfo?.name || playlistName).trim() || "酷狗音乐",
    duration: `${Math.floor(rawDuration / 60)}:${Math.floor(rawDuration % 60).toString().padStart(2, "0")}`,
    sourceKey: "kg",
    sourceName: "酷狗音乐",
    coverUrl: coverRaw,
    rawInfo: { ...item, hash: item.hash || item.FileHash || item.audio_info?.hash, songmid: item.album_audio_id || item.audio_id || item.id || item.songmid, Duration: Math.round(rawDuration), source: "kg" },
  };
}

function kgSongsFromValue(value, playlistName = "酷狗音乐") {
  if (!Array.isArray(value)) return [];
  return value.map((item) => kgSongFromRecord(item, playlistName)).filter(Boolean);
}

function kgSongsFromJson(body, playlistName = "酷狗音乐") {
  if (!body || typeof body !== "object") return [];
  const direct = kgSongsFromValue(
    body?.data?.info
      || body?.list?.info
      || body?.info
      || body?.songs
      || body?.songList
      || body?.song_list
      || body?.list?.songs
      || body?.data?.songList
      || body?.data?.list?.info
      || body?.data?.songs,
    playlistName,
  );
  if (direct.length) return direct.slice(0, 200);
  const seen = new Set();
  let best = [];
  const walk = (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      const mapped = kgSongsFromValue(value, playlistName);
      if (mapped.length > best.length) best = mapped;
      for (const entry of value) walk(entry);
      return;
    }
    for (const entry of Object.values(value)) walk(entry);
  };
  walk(body);
  return best.slice(0, 200);
}

function embeddedJsonAfter(html, marker) {
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const start = html.slice(markerIndex + marker.length).search(/[\[{]/);
  if (start < 0) return null;
  const absoluteStart = markerIndex + marker.length + start;
  const opener = html[absoluteStart];
  const closer = opener === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = absoluteStart; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; continue; }
    if (char === opener) depth += 1;
    else if (char === closer) {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(html.slice(absoluteStart, index + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

function assignedJsonAfter(html, marker) {
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const after = html.slice(markerIndex + marker.length).match(/^\s*[=:]\s*/);
  if (!after) return null;
  return embeddedJsonAfter(html, `${marker}${after[0]}`);
}

function kgSongsFromHtml(html, playlistName = "酷狗音乐") {
  const songs = [];
  const seenIds = new Set();
  const push = (song) => {
    if (song && song.id && !seenIds.has(song.id)) {
      seenIds.add(song.id);
      songs.push(song);
    }
  };
  const pageText = String(html || "");
  for (const block of pageText.matchAll(/<[a-z][^>]*\bdata-(?:audio[_-]?id|hash|song[_-]?id|songmid|filename)\b[^>]*>/gi)) {
    const attrs = {};
    for (const attr of block[0].matchAll(/\b(data-[a-zA-Z0-9_-]+)=["']([^"']*)["']/gi)) attrs[attr[1].toLowerCase()] = attr[2];
    const musicId = String(attrs["data-audio-id"] || attrs["data-audioid"] || attrs["data-audio_id"] || attrs["data-song-id"] || attrs["data-songid"] || attrs["data-song_id"] || attrs["data-songmid"] || "").trim();
    const hash = String(attrs["data-hash"] || "").trim();
    if (!musicId && !hash) continue;
    push(kgSongFromRecord({
      hash,
      audio_id: musicId || hash,
      album_audio_id: musicId || "",
      filename: attrs["data-filename"] || attrs["data-file_name"] || "",
      songname: attrs["data-songname"] || attrs["data-song_name"] || "",
      singername: attrs["data-singername"] || attrs["data-singer_name"] || attrs["data-author"] || "",
      albumname: attrs["data-albumname"] || attrs["data-album_name"] || "",
      duration: attrs["data-duration"] || "",
      imgurl: attrs["data-imgurl"] || attrs["data-pic"] || attrs["data-cover"] || "",
    }, playlistName));
  }
  for (const marker of ["window.__INITIAL_STATE__", "window.__NUXT__", "__INITIAL_STATE__", "__NUXT__", "initialState", "\"songList\"", "\"song_list\"", "\"musicList\""]) {
    const data = embeddedJsonAfter(pageText, marker);
    if (data) {
      for (const song of kgSongsFromJson(data, playlistName)) push(song);
    }
  }
  const assigned = assignedJsonAfter(pageText, "dataFromSmarty");
  if (Array.isArray(assigned)) {
    for (const song of kgSongsFromValue(assigned, playlistName)) push(song);
  }
  return songs.slice(0, 200);
}

function identityFromPlaylistHtml(host, html) {
  const normalizedHost = String(host || "").toLowerCase();
  if (!normalizedHost.endsWith("kugou.com")) return null;
  const pageText = String(html || "");
  const urls = [...pageText.matchAll(/https?:\\?\/\\?\/[A-Za-z0-9._-]+[^\s"'<>\\]*/gi)].map((match) => match[0].replaceAll("\\/", "/"));
  for (const raw of urls) {
    let target;
    try { target = new URL(raw); } catch { continue; }
    if (!target.hostname.endsWith("kugou.com")) continue;
    if (/\/songlist\/gcid_/i.test(target.pathname)) {
      const gcid = target.pathname.match(/\/songlist\/gcid_([A-Za-z0-9_-]+)/i)?.[1];
      if (gcid) return { platform: "kg-modern", id: gcid };
    }
    const gcidParam = target.searchParams.get("gcid") || target.searchParams.get("songlistid") || target.searchParams.get("encode_gic") || target.searchParams.get("encode_src_gid");
    if (/^gcid_[a-z0-9_-]+$/i.test(gcidParam || "")) return { platform: "kg-modern", id: gcidParam.toLowerCase() };
    const chainParam = target.searchParams.get("src_cid") || target.searchParams.get("chain");
    if (/^[a-z0-9_-]{4,}$/i.test(chainParam || "")) return { platform: "kg-modern", id: chainParam };
    const globalParam = target.searchParams.get("global_collection_id") || target.searchParams.get("global_specialid");
    if (globalParam) return { platform: "kg-modern", id: globalParam };
    const shareChain = target.pathname.match(/\/(?:share|zlist)\/([a-z0-9_-]+)(?:\.html)?/i)?.[1];
    if (shareChain) return { platform: "kg-modern", id: shareChain };
    const numeric = target.pathname.match(/\/(?:special\/single|plist\/list|mixsonglist|songlist)\/(\d+)(?:\.html)?/i)?.[1]
      || target.searchParams.get("specialid")
      || target.searchParams.get("id")
      || target.searchParams.get("playListId")
      || target.searchParams.get("playlistId")
      || target.searchParams.get("pid")
      || target.searchParams.get("disstid");
    if (numeric && /^\d+$/.test(numeric)) return { platform: "kg", id: numeric };
  }
  const collectionAttr = pageText.match(/\b(collection_[a-z0-9_-]+)\b/i)?.[1];
  if (collectionAttr) return { platform: "kg-modern", id: collectionAttr.toLowerCase() };
  const gcidAttr = pageText.match(/(?:global_collection_id|"gcid"|\bdata-gcid)["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{8,})/i)?.[1];
  if (gcidAttr) return { platform: "kg-modern", id: gcidAttr };
  const specialAttr = pageText.match(/(?:specialid|special_id|playlistid|play_list_id)["']?\s*[:=]\s*["']?(\d{4,})/i)?.[1];
  if (specialAttr) return { platform: "kg", id: specialAttr };
  return null;
}

const KUGOU_GATEWAY_SIGN_KEY = "OIlwieks28dk2k092lksi2UIkp";
const KUGOU_PLAYLIST_SIGN_KEY = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";

function kugouSignatureForParams(params, secret = KUGOU_GATEWAY_SIGN_KEY, body = "") {
  const pairs = [];
  for (const [key, value] of params.entries()) {
    if (String(key).toLowerCase() === "signature") continue;
    pairs.push(`${key}=${value}`);
  }
  pairs.sort();
  return crypto.createHash("md5").update(`${secret}${pairs.join("")}${body}${secret}`).digest("hex");
}

function buildSignedKugouUrl(base, values, secret = KUGOU_GATEWAY_SIGN_KEY, body = "") {
  const url = new URL(base);
  for (const [key, value] of Object.entries(values || {})) {
    if (value != null && value !== "") url.searchParams.set(key, String(value));
  }
  url.searchParams.set("signature", kugouSignatureForParams(url.searchParams, secret, body));
  return url.href;
}

function buildSignedKugouUrlIncludingEmpty(base, values, secret = KUGOU_GATEWAY_SIGN_KEY, body = "") {
  const url = new URL(base);
  for (const [key, value] of Object.entries(values || {})) {
    if (value != null) url.searchParams.set(key, String(value));
  }
  url.searchParams.set("signature", kugouSignatureForParams(url.searchParams, secret, body));
  return url.href;
}

function kugouAndroidBaseParams(extra = {}, clientver = 20489) {
  const dfid = "-";
  const deviceId = crypto.createHash("md5").update(dfid).digest("hex");
  return {
    token: "",
    userid: "0",
    appid: 1005,
    clientver,
    dfid,
    mid: deviceId,
    uuid: deviceId,
    clienttime: String(Math.floor(Date.now() / 1000)),
    ...extra,
  };
}

function kugouWebQuery(extra = {}) {
  const stamp = String(Date.now());
  return { appid: 1058, srcappid: 2919, clientver: 20000, clienttime: stamp, mid: stamp, uuid: stamp, dfid: "-", ...extra };
}

async function kgFetchJson(url, init = {}, fetchFn = fetch) {
  const response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`酷狗接口返回 ${response.status}`);
  const text = await response.text();
  if (Buffer.byteLength(text) > 8_000_000) throw new Error("酷狗接口内容过大");
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

async function kgFetchText(url, init = {}, fetchFn = fetch) {
  const response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`酷狗返回 ${response.status}`);
  const text = await response.text();
  if (Buffer.byteLength(text) > 8_000_000) throw new Error("酷狗歌单页面内容过大");
  return text;
}

async function decodeKugouGCIDVariant(gcid, idType, clientver, fetchFn) {
  const body = JSON.stringify({ ret_info: 1, data: [{ id: String(gcid), id_type: idType }] });
  const values = kugouAndroidBaseParams({}, clientver);
  const endpoints = ["https://t.kugou.com/v1/songlist/batch_decode", "http://t.kugou.com/v1/songlist/batch_decode"];
  let lastError = null;
  for (const endpoint of endpoints) {
    try {
      const url = buildSignedKugouUrlIncludingEmpty(endpoint, values, KUGOU_GATEWAY_SIGN_KEY, body);
      const payload = await kgFetchJson(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Mobile Safari/537.36",
          referer: "https://m.kugou.com/",
        },
        body,
      }, fetchFn);
      const decoded = payload?.data?.list?.[0] || {};
      const value = String(decoded.global_collection_id || decoded.global_specialid || decoded?.info?.global_specialid || decoded?.info?.specialid || "");
      if (value) return value;
    } catch (error) { lastError = error; }
  }
  if (lastError) throw lastError;
  return "";
}

async function decodeKugouGCID(gcid, fetchFn = fetch) {
  gcid = String(gcid || "").trim();
  if (!/^gcid_[a-z0-9_-]+$/i.test(gcid)) return "";
  const attempts = [
    [gcid, "1", 20489],
    [gcid, 1, 20489],
    [gcid.toLowerCase(), 2, 20109],
    [gcid.toLowerCase(), "2", 20489],
  ];
  let lastError = null;
  for (const [value, idType, clientver] of attempts) {
    try {
      const decoded = await decodeKugouGCIDVariant(value, idType, clientver, fetchFn);
      if (decoded) return decoded;
    } catch (error) { lastError = error; }
  }
  if (lastError) throw lastError;
  return "";
}

function normalizeKugouChain(value) {
  const raw = String(value || "").trim();
  const chain = /^gcid_/i.test(raw) ? raw : `gcid_${raw}`;
  return /^gcid_[a-z0-9_-]+$/i.test(chain) ? chain : "";
}

async function fetchKugouChainTransfer(chain, fetchFn = fetch) {
  chain = normalizeKugouChain(chain);
  if (!chain) throw new Error("酷狗分享码无效");
  const query = `pagesize=10000&chain=${encodeURIComponent(chain)}&su=1&page=1&n=${Math.random()}`;
  let lastError = null;
  for (const base of ["https://m.kugou.com/schain/transfer", "http://m.kugou.com/schain/transfer"]) {
    try {
      const payload = await kgFetchJson(`${base}?${query}`, {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 Version/13.0.3 Mobile/15E148 Safari/604.1",
          referer: "https://m.kugou.com/",
        },
      }, fetchFn);
      const info = payload?.info || payload?.data?.info || payload?.data || {};
      const rows = info?.list || payload?.list || payload?.data?.list || [];
      return {
        globalId: String(info.global_collection_id || info.global_specialid || payload?.global_collection_id || payload?.data?.global_collection_id || ""),
        specialId: String(info.id || info.specialid || info.special_id || payload?.data?.specialid || ""),
        total: Number(info.count || info.songcount || payload?.data?.count || payload?.count || 0),
        rows: Array.isArray(rows) ? rows : [],
        name: info?.info?.name || info.specialname || info.name || "",
        cover: info?.info?.img || info.imgurl || info.img || "",
      };
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("酷狗分享码转移失败");
}

async function fetchKugouChainShare(chain, fetchFn = fetch) {
  chain = normalizeKugouChain(chain);
  if (!chain) throw new Error("酷狗分享码无效");
  let name = "";
  let cover = "";
  try {
    const metaHtml = await kgFetchText(`https://m.kugou.com/share/?chain=${encodeURIComponent(chain)}&id=${encodeURIComponent(chain)}`, {
      headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1" },
    }, fetchFn);
    const match = /var\s+phpParam\s*=\s*({[\s\S]+?});/.exec(metaHtml);
    if (match) {
      try {
        const meta = JSON.parse(match[1]);
        name = meta.specialname || meta.name || "";
        cover = meta.imgurl || meta.img || "";
      } catch {}
    }
  } catch {}
  let rows = [];
  try {
    const html = await kgFetchText(`https://www.kugou.com/share/${encodeURIComponent(chain)}.html`, {
      headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36" },
    }, fetchFn);
    rows = assignedJsonAfter(html, "dataFromSmarty") || [];
  } catch {}
  return { name, cover, rows: Array.isArray(rows) ? rows : [] };
}

function kugouRowsFromPayload(payload) {
  const data = payload?.data || {};
  const candidates = [data.info, data.songs, data.list, data.data, payload?.info, payload?.songs, payload?.list];
  return candidates.find(Array.isArray) || [];
}

function kugouRowKey(item, index) {
  const strong = String(
    item?.audio_id || item?.audioid || item?.rp_id || item?.album_audio_id || item?.album_audioid || item?.id ||
    item?.hash || item?.HASH || item?.FileHash || item?.file_hash || item?.audio_info?.hash || "",
  );
  if (strong) return `id:${strong}`;
  const weak = [
    item?.songname || item?.SongName || item?.song_name || item?.audio_name || item?.AudioName || item?.name || item?.filename || item?.FileName,
    item?.singername || item?.SingerName || item?.author_name || item?.AuthorName || item?.authorName || singerText(item?.singerinfo || item?.authors),
    item?.album_name || item?.AlbumName || item?.albumname,
    item?.duration || item?.Duration || item?.timelength || item?.timelen || item?.time_length,
  ].join("|").replace(/\s+/g, " ").trim();
  return weak.replace(/\|+$/g, "") || `row:${index}`;
}

function uniqueKugouRows(rows) {
  const seen = new Set();
  const out = [];
  for (const [index, item] of (rows || []).entries()) {
    const key = kugouRowKey(item, index);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

async function fetchKugouGlobalNoFilterRows(globalId, fetchFn = fetch) {
  const rows = [];
  const seen = new Set();
  let total = 0;
  const pageSize = 100;
  for (let page = 0; page < 500; page += 1) {
    const values = kugouAndroidBaseParams({
      global_collection_id: globalId,
      pagesize: pageSize,
      plat: 1,
      type: 1,
      mode: 1,
      area_code: 1,
      begin_idx: page * pageSize,
    });
    const url = buildSignedKugouUrlIncludingEmpty("https://gateway.kugou.com/pubsongs/v2/get_other_list_file_nofilt", values, KUGOU_GATEWAY_SIGN_KEY);
    let payload;
    try {
      payload = await kgFetchJson(url, {
        headers: {
          "user-agent": "Android13-AndroidPhone-20489-18-0-playlist-wifi",
          "x-router": "pubsongs.kugou.com",
          dfid: String(values.dfid),
          mid: String(values.mid),
          clienttime: String(values.clienttime),
          referer: "https://m.kugou.com/",
        },
      }, fetchFn);
    } catch { break; }
    const data = payload?.data || {};
    const pageRows = Array.isArray(data.songs) ? data.songs : kugouRowsFromPayload(payload);
    if (!pageRows.length) break;
    total = Math.max(total, Number(data.count || data.total || payload?.count || payload?.total || 0));
    let added = 0;
    for (const item of pageRows) {
      const key = kugouRowKey(item, rows.length + added);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push(item);
      added += 1;
    }
    if (!added) break;
    if (total && rows.length >= total) break;
    if (!total && pageRows.length < pageSize) break;
  }
  return { rows, total };
}

async function fetchKugouPagedRows(specialId, fetchFn = fetch) {
  const rows = [];
  const seen = new Set();
  let firstPayload = null;
  let total = 0;
  const pageSize = 300;
  for (let page = 1; page <= 500; page += 1) {
    const values = {
      specialid: specialId,
      need_sort: 1,
      module: "CloudMusic",
      clientver: 11239,
      pagesize: pageSize,
      specalidpgc: specialId,
      userid: 0,
      page,
      type: 0,
      area_code: 1,
      appid: 1005,
    };
    const url = buildSignedKugouUrl("https://gatewayretry.kugou.com/v2/get_other_list_file", values);
    let payload;
    try {
      payload = await kgFetchJson(url, {
        headers: {
          "user-agent": "Android9-AndroidPhone-11239-18-0-playlist-wifi",
          "x-router": "pubsongscdn.kugou.com",
          mid: "239526275778893399526700786998289824956",
          dfid: "-",
          clienttime: String(Math.floor(Date.now() / 1000)),
          referer: "https://www.kugou.com/",
        },
      }, fetchFn);
    } catch { break; }
    if (!firstPayload) firstPayload = payload;
    const pageRows = kugouRowsFromPayload(payload);
    if (!pageRows.length) break;
    total = Math.max(total, Number(payload?.data?.count || payload?.data?.total || 0));
    let added = 0;
    for (const item of pageRows) {
      const key = kugouRowKey(item, rows.length + added);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push(item);
      added += 1;
    }
    if (!added) break;
    if (total && rows.length >= total) break;
  }
  return { rows, payload: firstPayload, total };
}

async function fetchKugouGlobalRows(globalId, fetchFn = fetch) {
  const rows = [];
  const seen = new Set();
  let firstPayload = null;
  let total = 0;
  const pageSize = 300;
  for (let page = 1; page <= 500; page += 1) {
    const url = buildSignedKugouUrl("https://mobiles.kugou.com/api/v5/special/song_v2", kugouWebQuery({
      global_specialid: globalId,
      specialid: 0,
      plat: 0,
      version: 8000,
      page,
      pagesize: pageSize,
    }), KUGOU_PLAYLIST_SIGN_KEY);
    let payload;
    try {
      payload = await kgFetchJson(url, {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 11_0 like Mac OS X) AppleWebKit/604.1.38 Mobile/15A372 Safari/604.1",
          referer: "https://m3ws.kugou.com/share/index.php",
        },
      }, fetchFn);
    } catch { break; }
    if (!firstPayload) firstPayload = payload;
    const pageRows = kugouRowsFromPayload(payload);
    if (!pageRows.length) break;
    total = Math.max(total, Number(payload?.data?.total || payload?.data?.count || 0));
    let added = 0;
    for (const item of pageRows) {
      const key = kugouRowKey(item, rows.length + added);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push(item);
      added += 1;
    }
    if (!added) break;
    if (total && rows.length >= total) break;
  }
  return { rows, payload: firstPayload, total };
}

async function fetchKugouGlobalLegacyRows(globalId, fetchFn = fetch) {
  const rows = [];
  const seen = new Set();
  let total = 0;
  const pageSize = 500;
  for (let page = 1; page <= 500; page += 1) {
    const url = buildSignedKugouUrl("https://pubsongscdn.kugou.com/v2/get_other_list_file", {
      need_sort: 1,
      module: "CloudMusic",
      clientver: 11589,
      pagesize: pageSize,
      page,
      global_collection_id: globalId,
      userid: 0,
      type: 0,
      area_code: 1,
      appid: 1005,
    }, KUGOU_GATEWAY_SIGN_KEY);
    let payload;
    try {
      payload = await kgFetchJson(url, {
        headers: {
          "user-agent": "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Mobile Safari/537.36",
          referer: "https://m3ws.kugou.com/share/index.php",
          dfid: "-",
        },
      }, fetchFn);
    } catch { break; }
    const pageRows = kugouRowsFromPayload(payload);
    if (!pageRows.length) break;
    total = Math.max(total, Number(payload?.data?.total || payload?.data?.count || payload?.total || payload?.count || 0));
    let added = 0;
    for (const item of pageRows) {
      const key = kugouRowKey(item, rows.length + added);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push(item);
      added += 1;
    }
    if (!added) break;
    if (total && rows.length >= total) break;
  }
  return rows;
}

async function fetchKugouGlobalInfo(globalId, fetchFn = fetch) {
  let info = {};
  try {
    const body = JSON.stringify({ data: [{ global_collection_id: globalId }], userid: "0", token: "" });
    const values = kugouAndroidBaseParams({}, 20489);
    const url = buildSignedKugouUrlIncludingEmpty("https://gateway.kugou.com/v3/get_list_info", values, KUGOU_GATEWAY_SIGN_KEY, body);
    const payload = await kgFetchJson(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-router": "pubsongs.kugou.com",
        "user-agent": "Android13-AndroidPhone-20489-18-0-playlist-wifi",
        dfid: String(values.dfid),
        mid: String(values.mid),
        clienttime: String(values.clienttime),
      },
      body,
    }, fetchFn);
    info = payload?.data?.[0] || payload?.data || {};
    if (!info || typeof info !== "object") info = {};
  } catch {}
  if (!Object.keys(info).length) {
    try {
      const url = buildSignedKugouUrl("https://mobiles.kugou.com/api/v5/special/info_v2", kugouWebQuery({
        specialid: 0,
        global_specialid: globalId,
        format: "json",
      }), KUGOU_PLAYLIST_SIGN_KEY);
      const payload = await kgFetchJson(url, {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 11_0 like Mac OS X) AppleWebKit/604.1.38 Mobile/15A372 Safari/604.1",
          referer: "https://m3ws.kugou.com/share/index.php",
        },
      }, fetchFn);
      info = payload?.data || {};
    } catch {}
  }
  return info && typeof info === "object" ? info : {};
}

async function resolveKugouGlobalSpecialID(specialId, fetchFn = fetch) {
  if (!/^\d+$/.test(String(specialId || ""))) return "";
  try {
    const payload = await kgFetchJson(`https://mobilecdnbj.kugou.com/api/v5/special/info?specialid=${encodeURIComponent(specialId)}`, {
      headers: { "user-agent": "Mozilla/5.0" },
    }, fetchFn);
    return String(payload?.data?.global_specialid || payload?.data?.global_collection_id || "");
  } catch { return ""; }
}

async function requestKugouLiteFallback(action, params = {}, fetchFn = fetch) {
  let lastError = null;
  for (const base of ["https://api.vsaa.cn/api/music.kugou.lite", "http://api.vsaa.cn/api/music.kugou.lite"]) {
    try {
      const url = new URL(base);
      url.searchParams.set("act", action);
      for (const [key, value] of Object.entries(params)) {
        if (value != null && value !== "") url.searchParams.set(key, String(value));
      }
      return await kgFetchJson(url.href, { headers: { Accept: "application/json, text/plain, */*" } }, fetchFn);
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("酷狗概念版备用接口不可用");
}

async function importKugouConceptFallback(globalId, fetchFn = fetch) {
  let detail = {};
  try {
    const detailPayload = await requestKugouLiteFallback("playlist.detail", { ids: globalId }, fetchFn);
    detail = detailPayload?.data?.[0] || detailPayload?.data || {};
  } catch {}
  const rows = [];
  const seen = new Set();
  let total = 0;
  const pageSize = 300;
  for (let page = 1; page <= 500; page += 1) {
    let payload;
    try {
      payload = await requestKugouLiteFallback("playlist.track.all", { id: globalId, page, pagesize: pageSize }, fetchFn);
    } catch { break; }
    const data = payload?.data || {};
    const pageRows = data.songs || data.info || data.list || [];
    if (!Array.isArray(pageRows) || !pageRows.length) break;
    total = Math.max(total, Number(data.count || data.total || payload?.count || payload?.total || 0));
    let added = 0;
    for (const item of pageRows) {
      const key = kugouRowKey(item, rows.length + added);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push(item);
      added += 1;
    }
    if (!added) break;
    if (total && rows.length >= total) break;
  }
  const songs = kgSongsFromValue(rows);
  if (!songs.length) throw new Error("酷狗概念版备用接口没有返回歌曲");
  return {
    name: detail.specialname || detail.name || detail.title || `酷狗概念版歌单 ${globalId}`,
    coverUrl: String(detail.img || detail.imgurl || detail.cover || "").replace("{size}", "400"),
    songs,
  };
}

async function importKgGlobalCollection(globalId, options = {}, fetchFn = fetch) {
  const label = String(options.label || "酷狗歌单");
  const info = await fetchKugouGlobalInfo(globalId, fetchFn);
  const noFilter = await fetchKugouGlobalNoFilterRows(globalId, fetchFn);
  const noFilterRows = noFilter.rows || [];
  const noFilterComplete = noFilterRows.length > 0 && (!noFilter.total || noFilterRows.length >= noFilter.total);
  const paged = noFilterComplete ? { rows: [], total: 0 } : await fetchKugouGlobalRows(globalId, fetchFn);
  let legacyRows = [];
  const knownTotal = Math.max(Number(noFilter.total || 0), Number(paged.total || 0), Number(info.count || info.total || info.song_count || 0));
  const combined = uniqueKugouRows([...(noFilterRows || []), ...(paged.rows || [])]);
  if (!combined.length || (knownTotal && combined.length < knownTotal)) {
    legacyRows = await fetchKugouGlobalLegacyRows(globalId, fetchFn);
  }
  const rows = uniqueKugouRows([...combined, ...legacyRows]);
  const songs = kgSongsFromValue(rows);
  if (!songs.length) throw new Error(`${label}读取失败，服务器未返回公开歌曲数据`);
  return {
    name: info.specialname || info.name || info.title || `${label} ${globalId}`,
    coverUrl: String(info.imgurl || info.pic || info.cover || info.image || "").replace("{size}", "400"),
    songs,
  };
}

async function importKgPlaylistResolver(identity, options = {}, fetchFn = fetch) {
  let raw = String(identity || "").trim();
  const sourceUrl = String(options.sourceUrl || options.url || "").trim();
  const html = String(options.html || "");
  if (raw.startsWith("url:")) raw = raw.slice(4);
  let parsedUrl = null;
  try {
    parsedUrl = sourceUrl ? new URL(sourceUrl) : raw && /^https?:\/\//i.test(raw) ? new URL(raw) : null;
  } catch {}
  const pageText = `${raw}\n${sourceUrl}\n${html}`;

  const globalIds = [];
  const chains = [];
  const specialIds = [];
  const seenGlobal = new Set();
  const seenChain = new Set();
  const seenSpecial = new Set();
  const addGlobal = (value) => {
    const v = String(value || "").trim();
    if (v && !seenGlobal.has(v)) { seenGlobal.add(v); globalIds.push(v); }
  };
  const addChain = (value) => {
    const v = normalizeKugouChain(value);
    if (v && !seenChain.has(v)) { seenChain.add(v); chains.push(v); }
  };
  const addSpecial = (value) => {
    const v = String(value || "").trim();
    if (/^\d+$/.test(v) && !seenSpecial.has(v)) { seenSpecial.add(v); specialIds.push(v); }
  };

  if (/^collection_[a-z0-9_.-]+$/i.test(raw)) addGlobal(raw.toLowerCase());
  else if (/^gcid_[a-z0-9_-]+$/i.test(raw)) { addChain(raw); }
  else if (/^\d+$/.test(raw)) addSpecial(raw);
  else if (/^[a-z0-9_-]{4,}$/i.test(raw)) addChain(raw);

  for (const match of pageText.matchAll(/\b(collection_[a-z0-9_.-]+)\b/gi)) addGlobal(match[1].toLowerCase());
  for (const match of pageText.matchAll(/\b(gcid_[a-z0-9_-]+)\b/gi)) { addChain(match[1]); }
  for (const match of pageText.matchAll(/(?:global_collection_id|global_specialid)["'\s:=]+([a-z0-9_-]{4,})/gi)) {
    const value = match[1];
    if (/^gcid_/i.test(value)) addChain(value);
    else addGlobal(value.toLowerCase());
  }
  for (const match of pageText.matchAll(/(?:specialid|specialId|plistid|listid)["'\s:=]+(\d{3,})/gi)) addSpecial(match[1]);

  if (parsedUrl) {
    for (const key of ["global_collection_id", "global_specialid"]) {
      const value = parsedUrl.searchParams.get(key);
      if (/^gcid_[a-z0-9_-]+$/i.test(value || "")) addChain(value);
      else if (value) addGlobal(value.toLowerCase());
    }
    for (const key of ["gcid", "songlistid", "encode_gic", "encode_src_gid"]) {
      const value = parsedUrl.searchParams.get(key);
      if (/^gcid_[a-z0-9_-]+$/i.test(value || "")) { addChain(value); }
      else if (/^[a-z0-9_-]{4,}$/i.test(value || "")) addChain(value);
    }
    for (const key of ["src_cid", "chain"]) {
      const value = parsedUrl.searchParams.get(key);
      if (/^[a-z0-9_-]{4,}$/i.test(value || "")) addChain(value);
    }
    for (const key of ["specialid", "specialId", "plistid", "listid", "id", "pid", "disstid"]) {
      const value = parsedUrl.searchParams.get(key);
      if (/^\d+$/.test(value || "")) addSpecial(value);
    }
    const pathGCID = parsedUrl.pathname.match(/songlist\/(gcid_[a-z0-9_-]+)/i);
    if (pathGCID) { addChain(pathGCID[1]); }
    const pathShare = parsedUrl.pathname.match(/\/(?:share|zlist)\/([a-z0-9_-]+)(?:\.html)?/i);
    if (pathShare) addChain(pathShare[1]);
  }

  for (const chain of [...chains]) {
    if (/^gcid_/i.test(chain)) {
      try {
        const decoded = await decodeKugouGCID(chain, fetchFn);
        if (decoded) {
          if (/^\d+$/.test(decoded)) addSpecial(decoded);
          else addGlobal(decoded);
        }
      } catch {}
    }
  }

  const importGlobal = async (globalId) => {
    const result = await importKgGlobalCollection(globalId, { label: "酷狗歌单" }, fetchFn);
    return result && result.songs && result.songs.length ? result : null;
  };
  const importSpecial = async (specialId) => {
    const paged = await fetchKugouPagedRows(specialId, fetchFn);
    const songs = kgSongsFromValue(uniqueKugouRows(paged.rows || []));
    if (!songs.length) return null;
    const payloadInfo = paged.payload?.data?.listinfo || paged.payload?.data?.special_info || {};
    return {
      name: payloadInfo.name || payloadInfo.specialname || `酷狗歌单 ${specialId}`,
      coverUrl: String(payloadInfo.pic || payloadInfo.imgurl || payloadInfo.img || "").replace("{size}", "400"),
      songs,
    };
  };

  for (const globalId of globalIds) {
    try {
      const result = await importGlobal(globalId);
      if (result) return result;
    } catch {}
  }

  for (const chain of chains) {
    try {
      const transfer = await fetchKugouChainTransfer(chain, fetchFn);
      if (transfer.globalId) {
        try {
          const result = await importGlobal(transfer.globalId);
          if (result) return result;
        } catch {}
      }
      if (/^\d+$/.test(transfer.specialId)) {
        try {
          const paged = await fetchKugouPagedRows(transfer.specialId, fetchFn);
          const songs = kgSongsFromValue(uniqueKugouRows([...(paged.rows || []), ...(transfer.rows || [])]));
          if (songs.length) {
            return {
              name: transfer.name || `酷狗歌单 ${transfer.specialId}`,
              coverUrl: String(transfer.cover || "").replace("{size}", "400"),
              songs,
            };
          }
        } catch {}
      }
      if (Array.isArray(transfer.rows) && transfer.rows.length && transfer.total > 0 && transfer.rows.length >= transfer.total) {
        const songs = kgSongsFromValue(transfer.rows);
        if (songs.length) {
          return {
            name: transfer.name || `酷狗歌单 ${chain}`,
            coverUrl: String(transfer.cover || "").replace("{size}", "400"),
            songs,
          };
        }
      }
    } catch {}
    try {
      const shared = await fetchKugouChainShare(chain, fetchFn);
      if (Array.isArray(shared.rows) && shared.rows.length > 10) {
        const songs = kgSongsFromValue(shared.rows);
        if (songs.length) {
          return {
            name: shared.name || `酷狗歌单 ${chain}`,
            coverUrl: String(shared.cover || "").replace("{size}", "400"),
            songs,
          };
        }
      }
    } catch {}
  }

  for (const specialId of specialIds) {
    try {
      const result = await importSpecial(specialId);
      if (result) return result;
    } catch {}
    try {
      const globalId = await resolveKugouGlobalSpecialID(specialId, fetchFn);
      if (globalId) {
        const result = await importGlobal(globalId);
        if (result) return result;
      }
    } catch {}
  }

  const fallbackIds = [...globalIds, ...specialIds, ...chains.map((chain) => chain.replace(/^gcid_/i, ""))];
  for (const candidate of fallbackIds) {
    try {
      const result = await importKugouConceptFallback(candidate, fetchFn);
      if (result.songs.length) return result;
    } catch {}
  }

  const embedded = kgSongsFromHtml(html);
  if (embedded.length) return { name: "", coverUrl: "", songs: embedded };
  throw new Error("酷狗歌单不可公开访问、没有歌曲或链接已失效");
}

export {
  buildSignedKugouUrl,
  buildSignedKugouUrlIncludingEmpty,
  decodeKugouGCID,
  fetchKugouChainShare,
  fetchKugouChainTransfer,
  identityFromPlaylistHtml,
  importKgGlobalCollection,
  importKgPlaylistResolver,
  importKugouConceptFallback,
  kgSongsFromHtml,
  kgSongsFromJson,
  kgSongsFromValue,
  kgSongFromRecord,
  kugouSignatureForParams,
};
