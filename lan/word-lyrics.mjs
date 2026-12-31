// QQ 音乐 QRC / 酷狗 KRC 逐字歌词：解密、解析，并转成前端 lyrics.js 直接可吃的 YRC 文本。
//
// - QRC：QQ `music.musichallSong.PlayLyricInfo / GetPlayLyricInfo` 返回的 lyric/trans/roma
//   字段是 hex 密文 → 自定义 3DES-EDE(ECB, 无填充) → zlib → 文本
//   `<QrcInfos><LyricInfo LyricContent="[行起点,行时长]字(起点,时长,0)…&#10;…" /></QrcInfos>`。
// - KRC：酷狗 `lyrics.kugou.com/download?fmt=krc` 返回 base64 → 去 "krc1" → XOR → zlib →
//   `[行起点,行时长]<相对偏移,时长,0>字…`。
// - 输出 YRC 形如 `[行起点,行时长](字起点,字时长,0)字…`（毫秒），与网易 yrc 同一套格式。
//
// 3DES 变体（含自定义 PC-2 偏移）按 qm-api-rs `src/tripledes.rs` 的协议行为移植；
// 未直接使用 Node 的 des-ede3（实测与 QQ 的变体不一致）。

import zlib from "node:zlib";

const QRC_3DES_KEY = Buffer.from("!@#)(*$%123ZXC!@!@#)(NHL", "latin1");
const ENCRYPT = 1;
const DECRYPT = 0;
const MAX_DECOMPRESSED_BYTES = 4 * 1024 * 1024;

const SBOX = [
  [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
  [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 15, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
  [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
  [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 10, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
  [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
  [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
  [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
  [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
];

const KEY_RND_SHIFT = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const KEY_PERM_C = [56, 48, 40, 32, 24, 16, 8, 0, 57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35];
const KEY_PERM_D = [62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 60, 52, 44, 36, 28, 20, 12, 4, 27, 19, 11, 3];
const KEY_COMPRESSION = [13, 16, 10, 23, 0, 4, 2, 27, 14, 5, 20, 9, 22, 18, 11, 3, 25, 7, 15, 6, 26, 19, 12, 1, 40, 51, 30, 36, 46, 54, 29, 39, 50, 44, 32, 47, 43, 48, 38, 55, 33, 52, 45, 41, 49, 35, 28, 31];

const bitOf = (value, bit) => (value >>> bit) & 1;

function sboxBit(a) {
  return (a & 32) | ((a & 31) >> 1) | ((a & 1) << 4);
}

function initialPermutation(input) {
  const v0 = (input[0] | (input[1] << 8) | (input[2] << 16) | (input[3] << 24)) >>> 0;
  const v1 = (input[4] | (input[5] << 8) | (input[6] << 16) | (input[7] << 24)) >>> 0;
  const s0 = ((bitOf(v1, 6) << 31) | (bitOf(v1, 14) << 30) | (bitOf(v1, 22) << 29) | (bitOf(v1, 30) << 28)
    | (bitOf(v0, 6) << 27) | (bitOf(v0, 14) << 26) | (bitOf(v0, 22) << 25) | (bitOf(v0, 30) << 24)
    | (bitOf(v1, 4) << 23) | (bitOf(v1, 12) << 22) | (bitOf(v1, 20) << 21) | (bitOf(v1, 28) << 20)
    | (bitOf(v0, 4) << 19) | (bitOf(v0, 12) << 18) | (bitOf(v0, 20) << 17) | (bitOf(v0, 28) << 16)
    | (bitOf(v1, 2) << 15) | (bitOf(v1, 10) << 14) | (bitOf(v1, 18) << 13) | (bitOf(v1, 26) << 12)
    | (bitOf(v0, 2) << 11) | (bitOf(v0, 10) << 10) | (bitOf(v0, 18) << 9) | (bitOf(v0, 26) << 8)
    | (bitOf(v1, 0) << 7) | (bitOf(v1, 8) << 6) | (bitOf(v1, 16) << 5) | (bitOf(v1, 24) << 4)
    | (bitOf(v0, 0) << 3) | (bitOf(v0, 8) << 2) | (bitOf(v0, 16) << 1) | bitOf(v0, 24)) >>> 0;
  const s1 = ((bitOf(v1, 7) << 31) | (bitOf(v1, 15) << 30) | (bitOf(v1, 23) << 29) | (bitOf(v1, 31) << 28)
    | (bitOf(v0, 7) << 27) | (bitOf(v0, 15) << 26) | (bitOf(v0, 23) << 25) | (bitOf(v0, 31) << 24)
    | (bitOf(v1, 5) << 23) | (bitOf(v1, 13) << 22) | (bitOf(v1, 21) << 21) | (bitOf(v1, 29) << 20)
    | (bitOf(v0, 5) << 19) | (bitOf(v0, 13) << 18) | (bitOf(v0, 21) << 17) | (bitOf(v0, 29) << 16)
    | (bitOf(v1, 3) << 15) | (bitOf(v1, 11) << 14) | (bitOf(v1, 19) << 13) | (bitOf(v1, 27) << 12)
    | (bitOf(v0, 3) << 11) | (bitOf(v0, 11) << 10) | (bitOf(v0, 19) << 9) | (bitOf(v0, 27) << 8)
    | (bitOf(v1, 1) << 7) | (bitOf(v1, 9) << 6) | (bitOf(v1, 17) << 5) | (bitOf(v1, 25) << 4)
    | (bitOf(v0, 1) << 3) | (bitOf(v0, 9) << 2) | (bitOf(v0, 17) << 1) | bitOf(v0, 25)) >>> 0;
  return [s0, s1];
}

function inversePermutation(s0, s1) {
  const data = Buffer.alloc(8);
  data[3] = (bitOf(s1, 24) << 7) | (bitOf(s0, 24) << 6) | (bitOf(s1, 16) << 5) | (bitOf(s0, 16) << 4) | (bitOf(s1, 8) << 3) | (bitOf(s0, 8) << 2) | (bitOf(s1, 0) << 1) | bitOf(s0, 0);
  data[2] = (bitOf(s1, 25) << 7) | (bitOf(s0, 25) << 6) | (bitOf(s1, 17) << 5) | (bitOf(s0, 17) << 4) | (bitOf(s1, 9) << 3) | (bitOf(s0, 9) << 2) | (bitOf(s1, 1) << 1) | bitOf(s0, 1);
  data[1] = (bitOf(s1, 26) << 7) | (bitOf(s0, 26) << 6) | (bitOf(s1, 18) << 5) | (bitOf(s0, 18) << 4) | (bitOf(s1, 10) << 3) | (bitOf(s0, 10) << 2) | (bitOf(s1, 2) << 1) | bitOf(s0, 2);
  data[0] = (bitOf(s1, 27) << 7) | (bitOf(s0, 27) << 6) | (bitOf(s1, 19) << 5) | (bitOf(s0, 19) << 4) | (bitOf(s1, 11) << 3) | (bitOf(s0, 11) << 2) | (bitOf(s1, 3) << 1) | bitOf(s0, 3);
  data[7] = (bitOf(s1, 28) << 7) | (bitOf(s0, 28) << 6) | (bitOf(s1, 20) << 5) | (bitOf(s0, 20) << 4) | (bitOf(s1, 12) << 3) | (bitOf(s0, 12) << 2) | (bitOf(s1, 4) << 1) | bitOf(s0, 4);
  data[6] = (bitOf(s1, 29) << 7) | (bitOf(s0, 29) << 6) | (bitOf(s1, 21) << 5) | (bitOf(s0, 21) << 4) | (bitOf(s1, 13) << 3) | (bitOf(s0, 13) << 2) | (bitOf(s1, 5) << 1) | bitOf(s0, 5);
  data[5] = (bitOf(s1, 30) << 7) | (bitOf(s0, 30) << 6) | (bitOf(s1, 22) << 5) | (bitOf(s0, 22) << 4) | (bitOf(s1, 14) << 3) | (bitOf(s0, 14) << 2) | (bitOf(s1, 6) << 1) | bitOf(s0, 6);
  data[4] = (bitOf(s1, 31) << 7) | (bitOf(s0, 31) << 6) | (bitOf(s1, 23) << 5) | (bitOf(s0, 23) << 4) | (bitOf(s1, 15) << 3) | (bitOf(s0, 15) << 2) | (bitOf(s1, 7) << 1) | bitOf(s0, 7);
  return data;
}

function feistel(state, key) {
  const t1 = (((state & 1) << 31) | ((state & 0xF8000000) >>> 1) | ((state & 0x1F800000) >>> 3) | ((state & 0x01F80000) >>> 5) | ((state & 0x001F8000) >>> 7)) >>> 0;
  const t2 = (((state & 0x0001F800) << 15) | ((state & 0x00001F80) << 13) | ((state & 0x000001F8) << 11) | ((state & 0x0000001F) << 9) | ((state & 0x80000000) >>> 23)) >>> 0;
  const k0 = ((t1 >>> 24) & 0xFF) ^ key[0];
  const k1 = ((t1 >>> 16) & 0xFF) ^ key[1];
  const k2 = ((t1 >>> 8) & 0xFF) ^ key[2];
  const k3 = ((t2 >>> 24) & 0xFF) ^ key[3];
  const k4 = ((t2 >>> 16) & 0xFF) ^ key[4];
  const k5 = ((t2 >>> 8) & 0xFF) ^ key[5];
  const s = ((SBOX[0][sboxBit(k0 >> 2)] << 28)
    | (SBOX[1][sboxBit(((k0 & 0x03) << 4) | (k1 >> 4))] << 24)
    | (SBOX[2][sboxBit(((k1 & 0x0F) << 2) | (k2 >> 6))] << 20)
    | (SBOX[3][sboxBit(k2 & 0x3F)] << 16)
    | (SBOX[4][sboxBit(k3 >> 2)] << 12)
    | (SBOX[5][sboxBit(((k3 & 0x03) << 4) | (k4 >> 4))] << 8)
    | (SBOX[6][sboxBit(((k4 & 0x0F) << 2) | (k5 >> 6))] << 4)
    | SBOX[7][sboxBit(k5 & 0x3F)]) >>> 0;
  return ((bitOf(s, 16) << 31) | (bitOf(s, 25) << 30) | (bitOf(s, 12) << 29) | (bitOf(s, 11) << 28)
    | (bitOf(s, 3) << 27) | (bitOf(s, 20) << 26) | (bitOf(s, 4) << 25) | (bitOf(s, 15) << 24)
    | (bitOf(s, 31) << 23) | (bitOf(s, 17) << 22) | (bitOf(s, 9) << 21) | (bitOf(s, 6) << 20)
    | (bitOf(s, 27) << 19) | (bitOf(s, 14) << 18) | (bitOf(s, 1) << 17) | (bitOf(s, 22) << 16)
    | (bitOf(s, 30) << 15) | (bitOf(s, 24) << 14) | (bitOf(s, 8) << 13) | (bitOf(s, 18) << 12)
    | (bitOf(s, 0) << 11) | (bitOf(s, 5) << 10) | (bitOf(s, 29) << 9) | (bitOf(s, 23) << 8)
    | (bitOf(s, 13) << 7) | (bitOf(s, 19) << 6) | (bitOf(s, 2) << 5) | (bitOf(s, 26) << 4)
    | (bitOf(s, 10) << 3) | (bitOf(s, 21) << 2) | (bitOf(s, 28) << 1) | bitOf(s, 7)) >>> 0;
}

function cryptBlock(input, key) {
  let [s0, s1] = initialPermutation(input);
  for (let round = 0; round < 15; round += 1) {
    const previousS1 = s1;
    s1 = (feistel(s1, key[round]) ^ s0) >>> 0;
    s0 = previousS1;
  }
  s0 = (s0 ^ feistel(s1, key[15])) >>> 0;
  return inversePermutation(s0, s1);
}

function keySchedule(key, mode) {
  const schedule = Array.from({ length: 16 }, () => new Uint8Array(6));
  const v0 = (key[0] | (key[1] << 8) | (key[2] << 16) | (key[3] << 24)) >>> 0;
  const v1 = (key[4] | (key[5] << 8) | (key[6] << 16) | (key[7] << 24)) >>> 0;
  const pick = (b) => (b < 32 ? bitOf(v0, 31 - b) : bitOf(v1, 63 - b));
  let c = 0;
  KEY_PERM_C.forEach((b, i) => { c |= pick(b) << (31 - i); });
  let d = 0;
  KEY_PERM_D.forEach((b, i) => { d |= pick(b) << (31 - i); });
  c >>>= 0;
  d >>>= 0;
  for (let i = 0; i < 16; i += 1) {
    const shift = KEY_RND_SHIFT[i];
    c = (((c << shift) | (c >>> (28 - shift))) & 0xFFFFFFF0) >>> 0;
    d = (((d << shift) | (d >>> (28 - shift))) & 0xFFFFFFF0) >>> 0;
    const togen = mode === DECRYPT ? 15 - i : i;
    for (let j = 0; j < 24; j += 1) {
      const bit = bitOf(c, 31 - KEY_COMPRESSION[j]);
      schedule[togen][j >> 3] |= bit << (7 - (j & 7));
    }
    for (let j = 24; j < 48; j += 1) {
      const bit = bitOf(d, 31 - (KEY_COMPRESSION[j] - 27));
      schedule[togen][j >> 3] |= bit << (7 - (j & 7));
    }
  }
  return schedule;
}

function tripledesKeySetup(key, mode) {
  if (mode === ENCRYPT) {
    return [keySchedule(key.subarray(0, 8), ENCRYPT), keySchedule(key.subarray(8, 16), DECRYPT), keySchedule(key.subarray(16, 24), ENCRYPT)];
  }
  return [keySchedule(key.subarray(16, 24), DECRYPT), keySchedule(key.subarray(8, 16), ENCRYPT), keySchedule(key.subarray(0, 8), DECRYPT)];
}

function tripledesCrypt(block, keys) {
  let out = block;
  for (const round of keys) out = cryptBlock(out, round);
  return out;
}

/** QRC 密文（hex）→ 明文；失败返回 null。 */
export function qrcDecrypt(encrypted) {
  const hex = String(encrypted ?? "").trim();
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const bytes = Buffer.from(hex, "hex");
  if (!bytes.length || bytes.length % 8 !== 0) return null;
  const keys = tripledesKeySetup(QRC_3DES_KEY, DECRYPT);
  const out = Buffer.alloc(bytes.length);
  for (let offset = 0; offset < bytes.length; offset += 8) {
    tripledesCrypt(bytes.subarray(offset, offset + 8), keys).copy(out, offset);
  }
  try {
    const inflated = zlib.inflateSync(out, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    return inflated.toString("utf8");
  } catch {
    return null;
  }
}

/**
 * QQ 歌词字段解码：先按 QRC 密文解；解不开时若是 base64 的 LRC/QRC 文本就解 base64；
 * 像 opaque 密文（长 hex/base64）的直接当空，避免把乱码显示成歌词。
 */
export function decodeLyricField(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const decrypted = qrcDecrypt(text);
  if (decrypted !== null) return decrypted.trim();
  if (text.length >= 16 && text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
    try {
      const decoded = Buffer.from(text, "base64").toString("utf8").trim();
      if (decoded && (decoded.startsWith("[") || decoded.startsWith("<QrcInfos"))) return decoded;
    } catch {
      // 不是 base64 歌词就继续按原文判断
    }
  }
  if (text.length >= 64 && !/\s/.test(text)) {
    if (text.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(text)) return "";
    if (text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text)) return "";
  }
  return text;
}

function decodeXmlEntities(value) {
  return String(value).replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g, (whole, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (name === "amp") return "&";
    if (name === "lt") return "<";
    if (name === "gt") return ">";
    if (name === "quot") return '"';
    return "'";
  });
}

/** 从 `<QrcInfos><LyricInfo LyricContent="…" /></QrcInfos>` 里抠出歌词正文（容忍未转义的引号/裸 &）。 */
export function extractQrcContent(raw) {
  const text = String(raw ?? "");
  if (!text.trimStart().startsWith("<")) return text;
  const nameAt = text.indexOf("LyricContent");
  if (nameAt < 0) return "";
  const afterName = text.slice(nameAt + "LyricContent".length);
  const eq = afterName.indexOf("=");
  if (eq < 0 || afterName.slice(0, eq).trim()) return "";
  const afterEq = afterName.slice(eq + 1).trimStart();
  const quote = afterEq[0];
  if (quote !== '"' && quote !== "'") return "";
  const rest = afterEq.slice(1);
  let closing = -1;
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === quote) {
      const suffix = rest.slice(index + 1).trimStart();
      if (suffix.startsWith("/>") || suffix.startsWith(">")) {
        closing = index;
        break;
      }
    }
  }
  if (closing < 0) return "";
  return decodeXmlEntities(rest.slice(0, closing));
}

function cleanQrcText(value) {
  return decodeXmlEntities(String(value ?? "")
    .replace(/<em>/g, "")
    .replace(/<\/em>/g, "")
    .replace(/<br\s*\/?>/g, "\n"))
    .trim();
}

const clampNumber = (value, min, max) => Math.min(Math.max(value, min), max);

function parseQrcWords(body, lineStart, lineEnd) {
  const words = [];
  let textStart = 0;
  let candidate = -1;
  for (let index = 0; index < body.length; index += 1) {
    const ch = body[index];
    if (ch === "(") {
      candidate = index;
      continue;
    }
    if (ch !== ")" || candidate < 0) continue;
    const timing = body.slice(candidate + 1, index);
    const open = candidate;
    candidate = -1;
    const values = timing.split(",").slice(0, 3).map((part) => part.trim());
    if (values.length < 2 || !/^\d+$/.test(values[0]) || !/^\d+$/.test(values[1])) continue;
    const start = Number(values[0]);
    const duration = Number(values[1]);
    const word = body.slice(textStart, open);
    if (word) {
      const startMs = clampNumber(start, lineStart, lineEnd);
      const endMs = clampNumber(start + duration, startMs, lineEnd);
      words.push({ start: startMs, end: endMs, text: word });
    }
    textStart = index + 1;
  }
  if (textStart < body.length) {
    const trailing = body.slice(textStart);
    if (trailing) {
      const start = words.length ? words[words.length - 1].end : lineStart;
      words.push({ start, end: Math.max(lineEnd, start), text: trailing });
    }
  }
  return words;
}

/**
 * 解析 QRC 文本 → [{ start, end, text, words:[{start,end,text}] }]（毫秒）。
 * 兼容 `<QrcInfos>` 包装、纯 `[起点,时长]…` 文本、以及 LRC（没有逐字时 words 为空）。
 */
export function parseQrcLines(raw) {
  const content = extractQrcContent(raw);
  const lines = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const header = /^\[(\d+),(\d+)\](.*)$/.exec(line);
    if (!header) continue;
    const lineStart = Number(header[1]);
    const lineDuration = Number(header[2]);
    const lineEnd = lineStart + lineDuration;
    const body = header[3];
    const words = parseQrcWords(body, lineStart, lineEnd);
    const text = words.length ? words.map((word) => word.text).join("") : cleanQrcText(body);
    if (!text.trim()) continue;
    lines.push({ start: lineStart, end: lineEnd, text, words });
  }
  lines.sort((a, b) => a.start - b.start);
  return lines;
}

const pad2 = (value) => String(value).padStart(2, "0");

/** 行级 LRC 文本（`[mm:ss.xx]歌词`），给 lyric 轨兜底与署名行合并用。 */
export function linesToLrc(lines) {
  return lines.map((line) => {
    const seconds = Math.max(0, line.start) / 1000;
    const stamp = `${pad2(Math.floor(seconds / 60))}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
    return `[${stamp}]${line.text}`;
  }).join("\n");
}

/** 解析结果 → 前端 lyrics.js `parseYrc` 能直接吃的 YRC 文本（毫秒）。 */
export function linesToYrc(lines) {
  const out = [];
  for (const line of lines) {
    const lineStart = Math.max(0, Math.round(line.start));
    const duration = Math.max(0, Math.round(line.end - line.start));
    const words = (line.words || []).filter((word) => word && word.text);
    if (!words.length) {
      out.push(`[${lineStart},${duration}]${line.text}`);
      continue;
    }
    const body = words.map((word) => {
      const start = Math.max(0, Math.round(word.start));
      const wordDuration = Math.max(0, Math.round(word.end - word.start));
      return `(${start},${wordDuration},0)${word.text}`;
    }).join("");
    out.push(`[${lineStart},${duration}]${body}`);
  }
  return out.join("\n");
}

/** QRC 文本（明文）→ { lrc, yrc }。没有可解析的行时返回 null。 */
export function qrcTextToYrc(raw) {
  const lines = parseQrcLines(raw);
  if (!lines.length) return null;
  return { lines, lrc: linesToLrc(lines), yrc: linesToYrc(lines) };
}

/* ---------------- 酷狗 KRC ---------------- */

const KRC_XOR_KEY = Buffer.from([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69]);

/** KRC 密文（base64）→ 明文；失败返回 null。 */
export function krcDecrypt(base64) {
  const text = String(base64 ?? "").trim();
  if (!text) return null;
  let bytes;
  try {
    bytes = Buffer.from(text, "base64");
  } catch {
    return null;
  }
  if (bytes.length <= 4) return null;
  const body = Buffer.from(bytes.subarray(4));
  for (let index = 0; index < body.length; index += 1) body[index] ^= KRC_XOR_KEY[index % KRC_XOR_KEY.length];
  try {
    const inflated = zlib.inflateSync(body, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    return inflated.toString("utf8");
  } catch {
    return null;
  }
}

/**
 * 解析 KRC 文本 → 与 parseQrcLines 同结构。
 * 行：`[行起点,行时长]<字偏移,字时长,0>字…`（字偏移相对行首；若已是绝对毫秒则原样用）。
 */
export function parseKrcLines(raw) {
  const lines = [];
  for (const rawLine of String(raw ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const header = /^\[(\d+),(\d+)\](.*)$/.exec(line);
    if (!header) continue;
    const lineStart = Number(header[1]);
    const lineDuration = Number(header[2]);
    const lineEnd = lineStart + lineDuration;
    const body = header[3];
    const words = [];
    // KRC 的标签在字**前面**：`<偏移,时长,0>字<偏移,时长,0>字…`
    const tagRe = /<(\d+),(\d+),\d+>/g;
    const tags = [];
    let match;
    while ((match = tagRe.exec(body)) !== null) {
      tags.push({ index: match.index, end: match.index + match[0].length, offset: Number(match[1]), duration: Number(match[2]) });
    }
    for (let i = 0; i < tags.length; i += 1) {
      const tag = tags[i];
      const stop = i + 1 < tags.length ? tags[i + 1].index : body.length;
      const word = body.slice(tag.end, stop);
      if (!word) continue;
      const start = tag.offset < lineStart ? lineStart + tag.offset : tag.offset;
      const startMs = clampNumber(start, lineStart, lineEnd);
      const endMs = clampNumber(start + tag.duration, startMs, lineEnd);
      words.push({ start: startMs, end: endMs, text: word });
    }
    const text = words.length ? words.map((word) => word.text).join("") : cleanQrcText(body);
    if (!text.trim()) continue;
    lines.push({ start: lineStart, end: lineEnd, text, words });
  }
  lines.sort((a, b) => a.start - b.start);
  return lines;
}

/** KRC 明文 → { lrc, yrc }；没有可解析的行时返回 null。 */
export function krcTextToYrc(raw) {
  const lines = parseKrcLines(raw);
  if (!lines.length) return null;
  return { lines, lrc: linesToLrc(lines), yrc: linesToYrc(lines) };
}
