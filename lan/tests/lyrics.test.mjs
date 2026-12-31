import assert from "node:assert/strict";
import { test } from "node:test";
import lyrics from "../public/lyrics.js";

const { parse, parseYrc, parseLrc, mergeTranslation } = lyrics;

/* ---------------- 网易 YRC（毫秒逐字） ---------------- */

const YRC_SAMPLE = [
  "[ti:测试歌曲]",
  "[0,4500](0,450,0)作(450,400,0)曲(850,3650,0)人",
  "[5000,2000](5000,900,0)眼(5900,1100,0)泪",
  "[8000,2500](8000,1250,0)不(9250,1250,0)停",
].join("\n");

test("yrc：行/字时间轴来自毫秒标签，文本无标签残留", () => {
  const parsed = parseYrc(YRC_SAMPLE, "测试歌曲");
  assert.equal(parsed.lines.length, 3);
  const first = parsed.lines[0];
  assert.equal(first.text, "作曲人");
  assert.equal(first.time, 0);
  assert.equal(first.end, 4.5);
  assert.equal(first.words.length, 3);
  assert.deepEqual(first.words[0], { text: "作", start: 0, end: 0.45 });
  assert.deepEqual(first.words[2], { text: "人", start: 0.85, end: 4.5 });
});

test("yrc：署名行保留并打 credit 标记，不参与逐字填色", () => {
  const parsed = parseYrc("[0,4500](0,450,0)作(450,400,0)曲(850,3650,0) ：人名", "");
  assert.equal(parsed.lines.length, 1);
  assert.equal(parsed.lines[0].credit, true);
  assert.equal(parsed.lines[0].text, "作曲 ：人名");
});

test("yrc：ytlrc 逐字译文按时间贴回行级 trans", () => {
  const ytlrc = [
    "[5000,2000](5000,2000,0)Tears",
    "[8000,2500](8000,2500,0)never stop",
  ].join("\n");
  const parsed = parse({ yrc: YRC_SAMPLE, ytlrc, translationEnabled: true });
  assert.equal(parsed.format, "yrc");
  assert.equal(parsed.lines[0].trans, "");
  assert.equal(parsed.lines[1].trans, "Tears");
  assert.equal(parsed.lines[2].trans, "never stop");
});

test("yrc：translationEnabled=false 时译文轨全空", () => {
  const ytlrc = "[5000,2000](5000,2000,0)Tears";
  const parsed = parse({ yrc: YRC_SAMPLE, ytlrc, translationEnabled: false });
  assert.ok(parsed.lines.every((line) => !line.trans));
});

test("yrc：空格哨兵 (0,0,0) 贴前字结束，不产生 start=0 的假字", () => {
  // 网易真实写法：空格用 (0,0,0) 占位（《晴天》"Re So So Si" 那段就是这样）
  const yrc = "[42835,3029](42835,439,0)Re(0,0,0) (43274,425,0)So(0,0,0) ";
  const parsed = parseYrc(yrc, "");
  assert.equal(parsed.lines.length, 1);
  const words = parsed.lines[0].words;
  assert.equal(words.length, 4);
  // 空格不吃时长，紧贴前一个字结束（Re 结束于 42.835 + 0.439）
  assert.equal(words[1].text, " ");
  assert.equal(words[1].start.toFixed(3), "43.274");
  assert.equal(words[1].end, words[1].start);
  assert.equal(words[2].start.toFixed(3), "43.274");
  assert.equal(words[3].start.toFixed(3), "43.699");
  // 行文本保留空格，trim 后仍是 "Re So"
  assert.equal(parsed.lines[0].text, "Re So");
});

test("yrc：整行起点非 0 时，早于行首的绝对时间同样按哨兵处理", () => {
  const yrc = "[60000,2000](1000,500,0)错(60500,500,0)对";
  const words = parseYrc(yrc, "").lines[0].words;
  // 行首第一个哨兵没有前字可贴，退回行起始时间并保持零时长
  assert.equal(words[0].start, 60);
  assert.equal(words[0].end, 60);
  assert.equal(words[1].start, 60.5);
});

test("yrc：哨兵不会让逐字时间轴倒退", () => {
  const yrc = "[10000,3000](10000,500,0)一(0,0,0) ,(10500,500,0)二";
  const words = parseYrc(yrc, "").lines[0].words;
  for (let i = 1; i < words.length; i += 1) {
    assert.ok(words[i].start >= words[i - 1].start, `第 ${i} 个字时间倒退`);
  }
});

/* ---------------- 增强 LRC（含逐字/行级混排） ---------------- */

const ENHANCED_SAMPLE = [
  "[ti:测试]",
  "[00:01.00]<00:01.00>作<00:01.40>曲",
  "[00:04.00]<00:04.00>眼<00:04.50>泪<00:05.20>停",
  "[00:09.00]纯行级行",
].join("\n");

test("增强 LRC：行内 <mm:ss.xx> 拆出逐字时间，文本无尖括号残留", () => {
  const parsed = parse({ lyric: ENHANCED_SAMPLE });
  assert.equal(parsed.format, "enhanced-lrc");
  // 逐字行和纯行级行混排：各归各，互不挤掉
  assert.equal(parsed.lines.length, 3);
  const line0 = parsed.lines[0];
  assert.equal(line0.text, "作曲");
  assert.equal(line0.time, 1);
  assert.equal(line0.end, 4); // 下一行开始
  assert.equal(line0.words.length, 2);
  assert.equal(line0.words[0].start, 1);
  assert.equal(line0.words[1].start, 1.4);
  assert.equal(line0.words[1].end, 4); // 最后一字到行尾
  assert.equal(parsed.lines[2].text, "纯行级行");
  // 行级行没有逐字数据 → parse 兜底合成伪 words（4 个字，标点权重 0 的规则不含纯汉字）
  assert.equal(parsed.lines[2].words.length, 4);
  assert.ok(parsed.lines[2].words.every((word) => word.end >= word.start));
});

/* ---------------- 伪逐字兜底（estimateWords） ---------------- */

test("伪逐字：行时长按 CJK 字均摊，扫字只占前 90%，间奏被截断", () => {
  // 行后是长间奏：end 比 text.length*0.5+2 大很多，cap 截断生效
  const line = { time: 10, end: 30, text: "四个字的行" };
  const words = lyrics.estimateWords(line);
  assert.equal(words.length, 5);
  const last = words[words.length - 1];
  // cap = min(20, 5*0.5+2=4.5) → singSpan = 4.05，每个字 0.81s
  assert.ok(Math.abs(last.end - 10 - 4.05) < 0.01);
  assert.equal(words[0].start, 10);
  // 每个字均匀分布
  assert.ok(Math.abs(words[1].start - words[0].start - 0.81) < 0.01);
});

test("伪逐字：标点空格权重 0 瞬间点亮，拉丁串按词合并", () => {
  const line = { time: 5, end: 11, text: "听, my 心" };
  const words = lyrics.estimateWords(line);
  // 单元：听 / , / (空格) / my / (空格) / 心
  assert.equal(words.length, 6);
  const comma = words[1];
  assert.equal(comma.start, comma.end); // 标点不占时
  assert.equal(words[3].text, "my");    // 拉丁串整词
  const singable = words.filter((word) => word.end > word.start);
  assert.equal(singable.length, 3);     // 听、my、心
  // 权重总和只摊给可唱单元，时间轴单调推进
  assert.ok(words.every((word, index) => index === 0 || word.start >= words[index - 1].start));
});

test("伪逐字：纯标点行或时长异常行返回空数组", () => {
  assert.deepEqual(lyrics.estimateWords({ time: 1, end: 2, text: "……!!!" }), []);
  assert.deepEqual(lyrics.estimateWords({ time: 1, end: 1, text: "零时长" }), []);
  assert.deepEqual(lyrics.estimateWords({ time: 1, end: 2, text: "" }), []);
});

test("增强 LRC：单字标签的行也按逐字行处理", () => {
  const parsed = parseLrc("[00:03.00]<00:03.00>尾", "");
  assert.equal(parsed.lines.length, 1);
  assert.deepEqual(parsed.lines[0].words, [{ text: "尾", start: 3, end: 8 }]);
});

/* ---------------- 普通 LRC + 译文轨 ---------------- */

const LRC_SAMPLE = [
  "[ti:测试]",
  "[00:01.00]眼淚不停",
  "[00:03.90]第二句歌词",
].join("\n");

test("普通 LRC：多戳排序 + 独立译文轨 0.8s 容差合并", () => {
  const parsed = parseLrc(LRC_SAMPLE, "测试");
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].time, 1);
  assert.equal(parsed.lines[1].time, 3.9);
  const withTrans = parse({ lyric: LRC_SAMPLE, tlyric: "[00:04.10]二行译文" });
  assert.equal(withTrans.format, "lrc");
  assert.equal(withTrans.lines[1].trans, "二行译文");
  assert.equal(withTrans.lines[0].trans, "");
});

test("普通 LRC：双语同戳两行自动认成原文+译文", () => {
  const parsed = parse({
    lyric: "[00:01.00]Tears\n[00:01.00]泪水\n[00:05.00]more\n[00:05.00]继续",
  });
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].text, "Tears");
  assert.equal(parsed.lines[0].trans, "泪水");
});

test("译文轨时间轴整体对不上时宁可不显示（质量闸）", () => {
  const body = Array.from({ length: 10 }, (_, index) => `[00:${String(index * 3 + 1).padStart(2, "0")}.00]第${index}句`).join("\n");
  const trans = Array.from({ length: 10 }, (_, index) => `[00:${String(index * 3 + 1).padStart(2, "0")}.00]译文${index}`).join("\n");
  // 译文和原文时间完全一致 → 全部命中
  const good = parse({ lyric: body, tlyric: trans });
  assert.ok(good.lines.every((line) => line.trans));
  // 译文整体错位 2 秒 → 超过容差，质量闸清空
  const bad = parse({ lyric: body, tlyric: trans.replace(/(\d{2})\.00\]/g, "$1 2.00]") });
  assert.ok(bad.lines.every((line) => !line.trans));
});

test("署名行保留（带 credit 标记），标题行仍被过滤", () => {
  const parsed = parseLrc([
    "[00:00.50]作词 ：某人",
    "[00:00.90]Lyrics: Someone",
    "[00:01.20]测试 - 某歌手",
    "[00:02.00]真正歌词",
  ].join("\n"), "测试");
  assert.equal(parsed.lines.length, 3);
  assert.deepEqual(parsed.lines.map((line) => line.credit), [true, true, false]);
  assert.equal(parsed.lines[2].text, "真正歌词");
});

test("无时间戳整段退回 fallback（静态模式）", () => {
  const parsed = parse({ lyric: "第一段\n第二段" });
  assert.equal(parsed.format, "none");
  assert.deepEqual(parsed.fallback, ["第一段", "第二段"]);
});

test("署名行并进 yrc 轨：排在最前、保留 credit 标记、不与正文重复", () => {
  const lyric = [
    "[00:00.000]作词: 甲",
    "[00:01.000]作曲: 乙",
    "[00:29.231]故事的小黄花",
  ].join("\n");
  const yrc = "[29231,3492](29231,461,0)故(29692,365,0)事的(30057,415,0)小黄花";
  const parsed = parse({ lyric, yrc, title: "晴天" });
  assert.equal(parsed.format, "yrc");
  assert.equal(parsed.lines.length, 3);
  assert.equal(parsed.lines[0].text, "作词: 甲");
  assert.equal(parsed.lines[0].credit, true);
  // 署名行不合成伪逐字：它不是唱出来的
  assert.deepEqual(parsed.lines[0].words, []);
  // 正文行照旧走逐字
  assert.ok(parsed.lines[2].words.length > 0);
  assert.ok(!parsed.lines[2].credit);
});

test("署名行并进 yrc 轨：正文重复的署名不重复插入", () => {
  const lyric = "[00:00.000]作词: 甲";
  const yrc = "[0,2000](0,900,0)作(900,1100,0)词 : 甲";
  const parsed = parse({ lyric, yrc });
  assert.equal(parsed.lines.length, 1);
  assert.equal(parsed.lines[0].credit, true);
});

/* ---------------- 当前句定位（署名行限时停留） ---------------- */

test("activeLineIndex：署名行走完 1.6 秒就让位，不霸占整段前奏", () => {
  const lines = [
    { time: 0, end: 1, text: "作词: 甲", credit: true },
    { time: 1, end: 2, text: "作曲: 乙", credit: true },
    { time: 29.231, end: 33, text: "故事的小黄花", credit: false },
  ];
  // 0.5 秒：还停在第一条署名上
  assert.equal(lyrics.activeLineIndex(lines, 0.5), 0);
  // 1.2 秒：第一条超出 1.6 秒停留，当前句推进到第二条
  assert.equal(lyrics.activeLineIndex(lines, 1.2), 1);
  // 3 秒：署名全部走完，当前句让给正文（前奏期显示正文、不填色）
  assert.equal(lyrics.activeLineIndex(lines, 3), 2);
});

test("activeLineIndex：普通歌词不受停留限制，唱到下一句才换", () => {
  const lines = [
    { time: 0, end: 10, text: "第一句", credit: false },
    { time: 10, end: 20, text: "第二句", credit: false },
  ];
  assert.equal(lyrics.activeLineIndex(lines, 9.9), 0);
  assert.equal(lyrics.activeLineIndex(lines, 10.05), 1);
});

/* ---------------- 优先级 ---------------- */

test("yrc 优先于 lyric：同时给两份时走逐字轨", () => {
  const parsed = parse({ lyric: LRC_SAMPLE, yrc: YRC_SAMPLE });
  assert.equal(parsed.format, "yrc");
  assert.ok(parsed.lines[1].words.length > 0);
});

/* ---------------- 渲染层约定 ---------------- */

test("每行自带 end 字段，尾行有保底时长", () => {
  const parsed = parse({ yrc: "[0,2000](0,2000,0)尾" });
  assert.equal(parsed.lines[0].end, 2);
  const enhanced = parseLrc("[00:03.00]<00:03.00>尾", "");
  assert.equal(enhanced.lines[0].end, 8); // 3 + 5 秒阅读时间
});

test("mergeTranslation 每条译文只用一次", () => {
  const lines = [
    { time: 1, text: "一", trans: "" },
    { time: 2, text: "二", trans: "" },
  ];
  mergeTranslation(lines, "[00:01.50]唯一译文");
  assert.equal(lines[0].trans, "唯一译文");
  assert.equal(lines[1].trans, "");
});

/* ---------------- v24：译文覆盖率（yrc + 行级译文轨） ---------------- */

test("逐字轨 + 行级译文：标点不同也能按原文映射到译文", () => {
  const yrc = [
    "[10000,2000](10000,2000,0)Hel(10400,1000,0)lo(11400,600,0) there",
    "[20000,2000](20000,2000,0)See(20400,1000,0) you",
  ].join("\n");
  const lyric = "[00:10.00]Hello there\n[00:20.00]See you";
  const tlyric = "[00:10.00]你好 这里\n[00:20.00]再见";
  const parsed = parse({ lyric, yrc, tlyric });
  assert.equal(parsed.format, "yrc");
  assert.equal(parsed.lines[0].trans, "你好 这里");
  assert.equal(parsed.lines[1].trans, "再见");
});

test("逐字轨把一句拆成两句时，时间兜底把译文补齐", () => {
  const yrc = [
    "[10000,1000](10000,1000,0)Damn,(10000,1000,0) who(10400,300,0) knew?",
    "[10900,2000](10900,2000,0)All(10900,1000,0) the(11400,500,0) planes",
  ].join("\n");
  const lyric = "[00:10.00]Damn who knew all the planes";
  const tlyric = "[00:10.00]谁会了解我们飞越的一切";
  const parsed = parse({ lyric, yrc, tlyric });
  assert.equal(parsed.lines[0].trans, "谁会了解我们飞越的一切");
  assert.equal(parsed.lines[1].trans, "谁会了解我们飞越的一切");
});

test("mergeTranslation 把译文传播给重复出现的同文行", () => {
  const lines = [
    { time: 1, text: "When I see you again", trans: "" },
    { time: 30, text: "When I see you again", trans: "" },
    { time: 60, text: "When I see you again", trans: "" },
  ];
  mergeTranslation(lines, "[00:01.00]与你重逢之时");
  assert.deepEqual(lines.map((line) => line.trans), ["与你重逢之时", "与你重逢之时", "与你重逢之时"]);
});

/* ---------------- 标题行误杀 / YRC 括号截断 ---------------- */

test("标题行：歌名后只跟空白的是歌词，加短横/间隔号才当标题行过滤", () => {
  const parsed = parseLrc([
    "[00:00.00]后来",
    "[00:01.00]后来 我总算学会了如何去爱",
    "[00:05.00]后来 - 刘若英",
    "[00:06.00]后来·刘若英",
    "[00:07.00]后来—刘若英",
  ].join("\n"), "后来");
  // 「后来」这句歌词以歌名开头、后面是空格，修复前整句被当标题删掉
  assert.deepEqual(parsed.lines.map((line) => line.text), ["后来", "后来 我总算学会了如何去爱"]);
  // yrc 轨按同一规则判断标题行
  const yrc = parseYrc("[1000,2000](1000,500,0)后来(1500,300,0) 我(1800,500,0)总算", "后来");
  assert.equal(yrc.lines.length, 1);
  assert.equal(yrc.lines[0].text, "后来 我总算");
});

test("yrc：歌词里的普通括号 (Yeah)、[音效] 不再被截断吞掉", () => {
  const yrc = parseYrc("[10000,3000](10000,500,0)Say(10500,300,0) (Yeah)(11000,400,0)[音效](12000,500,0)Go", "");
  assert.equal(yrc.lines.length, 1);
  const line = yrc.lines[0];
  assert.equal(line.text, "Say (Yeah)[音效]Go");
  assert.deepEqual(line.words.map((word) => word.text), ["Say", " (Yeah)", "[音效]", "Go"]);
  assert.equal(line.words[0].start, 10);
  assert.equal(line.words[1].start, 10.5);
  assert.equal(line.words[3].start, 12);
  assert.equal(line.words[3].end, 12.5);
});

test("增强 LRC：第一个字标签之前的文字并入逐字行，不再丢失", () => {
  const parsed = parseLrc("[00:10.00]Hello <00:10.50>world <00:11.00>again", "");
  assert.equal(parsed.lines.length, 1);
  const line = parsed.lines[0];
  assert.equal(line.text, "Hello world again");
  assert.deepEqual(line.words.map((word) => word.text), ["Hello ", "world ", "again"]);
  assert.equal(line.words[0].start, 10);
  assert.equal(line.words[0].end, 10.5);
  assert.equal(line.words[1].start, 10.5);
  assert.equal(line.words[2].start, 11);
});
