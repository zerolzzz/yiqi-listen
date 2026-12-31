import assert from "node:assert/strict";
import { test } from "node:test";
import zlib from "node:zlib";
import lyrics from "../public/lyrics.js";
import {
  qrcDecrypt,
  decodeLyricField,
  extractQrcContent,
  parseQrcLines,
  qrcTextToYrc,
  linesToLrc,
  linesToYrc,
  krcDecrypt,
  parseKrcLines,
  krcTextToYrc,
} from "../word-lyrics.mjs";

/* ---------------- QQ QRC 解密 ---------------- */

test("qrcDecrypt：qm-api-rs 参考向量解出明文", () => {
  const encrypted = "3c80fea4c8965b324d9d7f9b0778e5be0374013221f3c86fdbab3be5929b9320ea64d4ea7f2fa40a";
  assert.equal(qrcDecrypt(encrypted), "[ti:test][00:00.00]你好世界");
});

test("qrcDecrypt：空串/非 hex/非 8 字节对齐/坏密文一律返回 null", () => {
  assert.equal(qrcDecrypt(""), null);
  assert.equal(qrcDecrypt(null), null);
  assert.equal(qrcDecrypt("001122334455667788"), null); // 9 字节
  assert.equal(qrcDecrypt("zzzz"), null);
  assert.equal(qrcDecrypt("0011223344556677"), null); // 合法块但 zlib 解不开
});

test("decodeLyricField：opaque 密文当空，base64 歌词解码，普通 LRC 原样", () => {
  assert.equal(decodeLyricField(""), "");
  assert.equal(decodeLyricField("A".repeat(64)), "");
  assert.equal(decodeLyricField("0".repeat(64)), "");
  const lrc = "[00:00.00]你好";
  assert.equal(decodeLyricField(lrc), lrc);
  assert.equal(decodeLyricField(Buffer.from(lrc, "utf8").toString("base64")), lrc);
});

/* ---------------- QRC 解析 ---------------- */

const QRC_SAMPLE = [
  '<?xml version="1.0" encoding="utf-8"?>',
  "<QrcInfos>",
  '<QrcHeadInfo SaveTime="269" Version="100"/>',
  '<LyricInfo LyricCount="1">',
  '<Lyric_1 LyricType="1" LyricContent="[ti:晴天]',
  "[ar:周杰伦]",
  "[offset:0]",
  "[0,2250]晴(0,160)天(160,160) (320,160)-(480,160) (640,160)周(800,160)杰(960,160)伦(1120,160)",
  "[2250,2250]词(2250,450)：(2700,450)周(3150,450)杰(3600,450)伦(4050,450)",
  "[9000,2000]只(9000,800)有(9800,600)文(10400,600)字",
  '[19000,1000]A &amp; B &lt;3&#10;next(19000,500) line',
  '" />',
  "</LyricInfo>",
  "</QrcInfos>",
].join("\n");

test("extractQrcContent：抠出 LyricContent 属性并解 XML 实体（含字面换行）", () => {
  const content = extractQrcContent(QRC_SAMPLE);
  assert.ok(content.includes("[0,2250]晴(0,160)天(160,160)"));
  assert.ok(content.includes("A & B <3"));
  assert.ok(content.includes("next(19000,500) line"));
  assert.equal(extractQrcContent("[0,100]你好(0,100)"), "[0,100]你好(0,100)");
});

test("parseQrcLines：字的时间戳跟在字后面，元数据行跳过", () => {
  const lines = parseQrcLines(QRC_SAMPLE);
  assert.equal(lines.length, 4);
  assert.equal(lines[0].start, 0);
  assert.equal(lines[0].end, 2250);
  assert.equal(lines[0].text, "晴天 - 周杰伦");
  assert.deepEqual(lines[0].words.slice(0, 3), [
    { start: 0, end: 160, text: "晴" },
    { start: 160, end: 320, text: "天" },
    { start: 320, end: 480, text: " " },
  ]);
  assert.equal(lines[0].words[0].start, 0);
  assert.equal(lines[1].text, "词：周杰伦");
  assert.equal(lines[1].words[0].start, 2250);
  assert.equal(lines[1].words[4].text, "伦");
  assert.equal(lines[1].words[4].start, 4050);
});

test("parseQrcLines：没有逐字标签的行按整行一个词处理", () => {
  const lines = parseQrcLines("[1000,2000]纯文本行\n[4000,1000]另(4000,500)一行");
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, "纯文本行");
  assert.deepEqual(lines[0].words, [{ start: 1000, end: 3000, text: "纯文本行" }]);
  assert.equal(lines[1].text, "另一行");
  assert.equal(lines[1].words.length, 2);
  assert.deepEqual(lines[1].words[1], { start: 4500, end: 5000, text: "一行" });
});

test("qrcTextToYrc → lyrics.js parse：逐字、行时长、译文都对得上", () => {
  const conv = qrcTextToYrc(QRC_SAMPLE);
  assert.ok(conv);
  assert.match(conv.lrc, /^\[00:00\.00\]晴天 - 周杰伦$/m);
  assert.match(conv.yrc, /^\[0,2250\]\(0,160,0\)晴\(160,160,0\)天/m);
  const tlyric = "[00:00.00]晴天\n[00:02.25]作词：周杰伦\n[00:09.00]Only words\n[00:19.00]A & B";
  const parsed = lyrics.parse({ yrc: conv.yrc, lyric: conv.lrc, tlyric, title: "晴天", translationEnabled: true });
  assert.equal(parsed.format, "yrc");
  const credit = parsed.lines.find((line) => line.text === "词：周杰伦");
  assert.ok(credit);
  assert.equal(credit.credit, true);
  assert.equal(credit.words.length, 5);
  assert.equal(credit.words[0].start, 2.25);
  assert.equal(credit.words[4].end, 4.5);
  const plain = parsed.lines.find((line) => line.text === "只有文字");
  assert.ok(plain);
  assert.equal(plain.end, 11);
  assert.equal(plain.trans, "Only words");
  assert.ok(plain.words.length >= 1);
});

test("linesToLrc / linesToYrc：毫秒→LRC 时间戳与 YRC 文本", () => {
  const lines = [{ start: 61250, end: 64000, text: "abc", words: [{ start: 61250, end: 62000, text: "a" }, { start: 62000, end: 64000, text: "bc" }] }];
  assert.equal(linesToLrc(lines), "[01:01.25]abc");
  assert.equal(linesToYrc(lines), "[61250,2750](61250,750,0)a(62000,2000,0)bc");
});

/* ---------------- 酷狗 KRC ---------------- */

const KRC_XOR = Buffer.from([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69]);

function encryptKrc(plain) {
  const body = Buffer.from(zlib.deflateSync(Buffer.from(plain, "utf8")));
  for (let index = 0; index < body.length; index += 1) body[index] ^= KRC_XOR[index % KRC_XOR.length];
  return Buffer.concat([Buffer.from("krc1"), body]).toString("base64");
}

const KRC_SAMPLE = [
  "[ti:晴天]",
  "[ar:周杰伦]",
  "[offset:0]",
  "[0,2250]<0,160,0>晴<160,160,0>天<320,160,0> <480,160,0>-<640,160,0> <800,160,0>周<960,160,0>杰<1120,160,0>伦",
  "[2250,2250]<0,450,0>词<450,450,0>：<900,450,0>周<1350,450,0>杰<1800,450,0>伦",
].join("\n");

test("krcDecrypt：去 krc1 头 → XOR → zlib 解出明文", () => {
  assert.equal(krcDecrypt(encryptKrc(KRC_SAMPLE)), KRC_SAMPLE);
  assert.equal(krcDecrypt(""), null);
  assert.equal(krcDecrypt(Buffer.from("xxxx").toString("base64")), null);
  assert.equal(krcDecrypt(Buffer.from("krc1notzlib").toString("base64")), null);
});

test("parseKrcLines：标签在字前面，偏移相对行首", () => {
  const lines = parseKrcLines(KRC_SAMPLE);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, "晴天 - 周杰伦");
  assert.deepEqual(lines[0].words.slice(0, 2), [
    { start: 0, end: 160, text: "晴" },
    { start: 160, end: 320, text: "天" },
  ]);
  assert.equal(lines[1].words[0].start, 2250);
  assert.equal(lines[1].words[1].start, 2700);
  assert.equal(lines[1].words[4].text, "伦");
  assert.equal(lines[1].words[4].start, 4050);
});

test("krcTextToYrc → lyrics.js parse：产出逐字轨", () => {
  const conv = krcTextToYrc(KRC_SAMPLE);
  assert.ok(conv);
  assert.match(conv.yrc, /^\[2250,2250\]\(2250,450,0\)词/m);
  const parsed = lyrics.parse({ yrc: conv.yrc, lyric: conv.lrc, title: "晴天" });
  assert.equal(parsed.format, "yrc");
  const credit = parsed.lines.find((line) => line.text === "词：周杰伦");
  assert.equal(credit.credit, true);
  assert.equal(credit.words.length, 5);
  assert.equal(credit.words[0].start, 2.25);
});
