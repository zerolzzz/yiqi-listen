import assert from "node:assert/strict";
import { test } from "node:test";
import { looksLikePreviewUrl } from "../source-preview.mjs";

test("QQ 音乐的 RS00/RS01/RS02 试听地址要认出来", () => {
  assert.equal(looksLikePreviewUrl("http://ws.stream.qqmusic.qq.com/RS02003aAPj81VWrbL.mp3"), true);
  assert.equal(looksLikePreviewUrl("http://ws.stream.qqmusic.qq.com/RS020027oMO61wWi55.mp3?guid=api.vkeys.cn&vkey=07"), true);
  assert.equal(looksLikePreviewUrl("http://ws.stream.qqmusic.qq.com/RS01003aAPj81VWrbL.m4a"), true);
  assert.equal(looksLikePreviewUrl("https://isure.stream.qqmusic.qq.com/RS000039MnYb0qxYhV.flac"), true);
});

test("完整版直链不能误判成试听", () => {
  assert.equal(looksLikePreviewUrl("http://ws.stream.qqmusic.qq.com/F000000Df7iI1ksNFg.flac"), false);
  assert.equal(looksLikePreviewUrl("http://ws.stream.qqmusic.qq.com/AI00001diEF43yBtZk.flac?guid=7982463958"), false);
  assert.equal(looksLikePreviewUrl("http://ws.stream.qqmusic.qq.com/C4000022b7OX2STU86.m4a"), false);
  assert.equal(looksLikePreviewUrl("http://m801.music.126.net/20261106164727/19e8bb6c2b98108691c1d311d00b4/jdymusic/obj/w5EMg0rD/1.mp3"), false);
});

test("空值和不合法输入不会抛错", () => {
  assert.equal(looksLikePreviewUrl(""), false);
  assert.equal(looksLikePreviewUrl(null), false);
  assert.equal(looksLikePreviewUrl(undefined), false);
  assert.equal(looksLikePreviewUrl("不是地址"), false);
  assert.equal(looksLikePreviewUrl("http://example.com/RS"), false);
});
