import test from "node:test";
import assert from "node:assert/strict";
import {
  extractLyricsSample,
  resolveStyle,
  buildMessages,
  cleanBlessing,
  requestBlessing,
  BLESSING_STYLES,
} from "../ai-blessing.mjs";

test("extractLyricsSample 去掉时间戳、元信息与重复行", () => {
  const lrc = [
    "[00:00.000]作词 : 某某",
    "[00:01.000]第一句歌词",
    "[00:03.000]第二句歌词",
    "[00:05.000]第一句歌词",
    "[00:07.000]第四句",
  ].join("\n");
  assert.equal(extractLyricsSample(lrc), "第一句歌词\n第二句歌词\n第四句");
});

test("extractLyricsSample 只取前 maxLines 行", () => {
  const lrc = Array.from({ length: 20 }, (_, index) => `[00:0${index % 10}.000]第${index}句`).join("\n");
  assert.equal(extractLyricsSample(lrc, 3).split("\n").length, 3);
});

test("resolveStyle 对 random 只返回三种具体风格之一", () => {
  for (let index = 0; index < 40; index += 1) {
    assert.ok(["gentle", "poetic", "playful"].includes(resolveStyle("random")));
  }
  assert.equal(resolveStyle("poetic"), "poetic");
  assert.equal(resolveStyle("不存在的风格"), "gentle");
  assert.equal(BLESSING_STYLES.length, 4);
});

test("buildMessages 把歌名/歌手/歌词/风格带进提示词", () => {
  const result = buildMessages({ title: "晴天", artist: "周杰伦", lyrics: "故事的小黄花", style: "poetic" });
  assert.equal(result.actualStyle, "poetic");
  assert.match(result.user, /晴天/);
  assert.match(result.user, /周杰伦/);
  assert.match(result.user, /故事的小黄花/);
  assert.match(result.user, /文艺诗意/);
  assert.match(result.system, /18 到 24 个汉字/);
});

test("cleanBlessing 洗掉引号、换行、解释与多余标点", () => {
  assert.equal(cleanBlessing("“晚风把心事吹成歌，陪你走一段”"), "晚风把心事吹成歌，陪你走一段");
  assert.equal(cleanBlessing("寄语：风把这首歌吹向你。"), "风把这首歌吹向你");
  assert.equal(cleanBlessing("思考中\n风经过窗前，也经过你"), "风经过窗前，也经过你");
  assert.equal(cleanBlessing("!!!"), "");
  assert.equal(cleanBlessing(""), "");
});

test("cleanBlessing 限制竖排短句长度", () => {
  assert.ok(cleanBlessing("很长的一句".repeat(20)).length <= 28);
});

test("cleanBlessing 正文只用中文，去掉英文/数字/字母", () => {
  assert.equal(cleanBlessing("若如初见，让XCenin和Moonz的旋律轻轻接住你"), "若如初见，让和的旋律轻轻接住你");
  assert.equal(cleanBlessing("这首歌 feat. 很好听"), "这首歌很好听");
  assert.equal(cleanBlessing("No Hoes 没有歌词也无妨"), "没有歌词也无妨");
});

test("requestBlessing 按 DeepSeek 官方格式请求并返回短句", async () => {
  let seen = null;
  const fakeFetch = async (url, options) => {
    seen = { url, options, body: JSON.parse(options.body) };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: "“这首歌替你说出没讲完的话”" } }] }),
    };
  };
  const result = await requestBlessing({
    apiKey: "sk-test",
    title: "后来",
    artist: "刘若英",
    lyrics: "后来我总算学会了如何去爱",
    style: "gentle",
    fetchImpl: fakeFetch,
  });
  assert.equal(result.text, "这首歌替你说出没讲完的话");
  assert.equal(result.style, "gentle");
  assert.equal(seen.url, "https://api.deepseek.com/chat/completions");
  assert.equal(seen.options.headers.authorization, "Bearer sk-test");
  assert.equal(seen.body.model, "deepseek-chat");
  assert.equal(seen.body.stream, false);
  assert.match(seen.body.messages[1].content, /后来/);
});

test("requestBlessing 缺 key 与非 200 都抛错", async () => {
  await assert.rejects(() => requestBlessing({ apiKey: "", title: "歌", fetchImpl: async () => ({}) }), /未配置/);
  await assert.rejects(() => requestBlessing({
    apiKey: "sk-test",
    title: "歌",
    fetchImpl: async () => ({ ok: false, status: 401, text: async () => "bad key" }),
  }), /HTTP 401/);
});
