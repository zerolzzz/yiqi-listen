import assert from "node:assert/strict";
import { test } from "node:test";
import { audioHeaderFormat, isPlayableAudioFormat, resolveQualityChain } from "../audio-probe.mjs";

const bytes = (...parts) => Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part))));

test("音频文件头识别：flac / mp3(ID3) / ogg / wav / m4a / MPEG 帧同步都算浏览器能播", () => {
  assert.equal(audioHeaderFormat(bytes("fLaC", [0, 0, 0, 0x22])), "flac");
  assert.equal(audioHeaderFormat(bytes("ID3", [3, 0, 0, 0, 0, 0, 0, 0, 0])), "mp3");
  assert.equal(audioHeaderFormat(bytes("OggS", [0, 2, 0, 0])), "ogg");
  assert.equal(audioHeaderFormat(bytes("RIFF", [0, 0, 0, 0], "WAVE")), "wav");
  assert.equal(audioHeaderFormat(bytes([0, 0, 0, 0x20], "ftypM4A ")), "m4a");
  assert.equal(audioHeaderFormat(bytes([0xff, 0xfb, 0x90, 0x64])), "mp3");
  assert.equal(audioHeaderFormat(bytes([0xff, 0xf1, 0x50, 0x80])), "mp3");
  for (const format of ["flac", "mp3", "ogg", "wav", "m4a"]) assert.equal(isPlayableAudioFormat(format), true);
});

test("加密格式（酷我母带 .mflac 那种乱码）、JSON/HTML 包装页、空内容都不算可播放音频", () => {
  // 线上实测酷我母带 .mflac 的开头字节（application/octet-stream）
  const encrypted = Buffer.from("303f56746f4e347361302651715fac64", "hex");
  assert.equal(audioHeaderFormat(encrypted), "unknown");
  assert.equal(isPlayableAudioFormat("unknown"), false);
  assert.equal(audioHeaderFormat(bytes("<!DOCTYPE html><html>")), "text");
  assert.equal(audioHeaderFormat(bytes("{\"url\":\"http://x/a.mp3\"}")), "text");
  assert.equal(audioHeaderFormat(bytes("  \n{\"data\":1}")), "text");
  assert.equal(audioHeaderFormat(Buffer.alloc(0)), "unknown");
  assert.equal(audioHeaderFormat(Buffer.from("ab")), "unknown");
});

test("档位降级链：master → flac → 320k → 128k，atmos 不进降级链", () => {
  assert.deepEqual(resolveQualityChain("master"), ["master", "flac", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain("max"), ["master", "flac", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain("hires"), ["hires", "flac", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain("flac"), ["flac", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain("flac24bit"), ["flac24bit", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain("320k"), ["320k", "128k"]);
  assert.deepEqual(resolveQualityChain("128k"), ["128k"]);
  assert.deepEqual(resolveQualityChain("atmos"), ["atmos", "flac", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain("atmos_plus"), ["atmos_plus", "flac", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain(""), ["master", "flac", "320k", "128k"]);
  assert.deepEqual(resolveQualityChain("不认识的档位"), ["master", "flac", "320k", "128k"]);
});
