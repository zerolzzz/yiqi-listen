/**
 * AI 寄语：把「歌名 + 歌手 + 几句歌词」交给 DeepSeek，换一句 20 字左右的竖排短句。
 *
 * 设计约束（别改）：
 *  - 只发前 8 行歌词，不发整首：省 token，也少把整份歌词送到第三方。
 *  - 返回纯文本、不走 JSON mode：小模型在 20 字的任务上输出 JSON 反而更容易崩。
 *  - 模型用 deepseek-chat：deepseek-flash 会走推理模式（正文在 reasoning_content、
 *    content 是空串、finish_reason=length），120 token 全耗在思考上，一个字的寄语都
 *    输出不出来。chat 款直接给答案，最适合这种 20 字短句任务。
 *  - cleanBlessing 是最后一道闸：模型偶尔会带引号/换行/解释，全在这里洗掉。
 *  - 本模块不碰 sqlite、不碰 server 状态，方便单测。
 */

export const BLESSING_STYLES = ["gentle", "poetic", "playful", "random"];
export const BLESSING_STYLE_LABELS = {
  gentle: "温柔治愈",
  poetic: "文艺诗意",
  playful: "轻松俏皮",
  random: "随机风格",
};

const STYLE_HINTS = {
  gentle: "温柔治愈，像朋友在耳边轻声说的一句话",
  poetic: "文艺诗意，有一点画面感和留白",
  playful: "轻松俏皮，带一点会心的小幽默",
};

const SYSTEM_PROMPT = [
  "你是客厅点歌房里的主持人，负责在歌曲开播前写一句竖排字幕寄语。",
  "要求：",
  "1. 只写一句 18 到 24 个汉字的短句，标点不算字数。",
  "2. 必须结合这首歌的歌名、歌手和歌词意象，不要写放之四海皆准的鸡汤。",
  "3. 语气按用户给定的风格来，不要说明你在写什么。",
  "4. 正文只用中文汉字和标点，不要出现英文、数字、字母；歌手是英文名时不要复述歌手名，改用意境或意象代替。",
  "5. 只输出这一句本身：不要引号、不要换行、不要解释、不要编号、不要 emoji。",
].join("\n");

/** 从 LRC 原文里取前几行有内容的词，去掉时间标签和元信息。 */
export function extractLyricsSample(lyric, maxLines = 8) {
  const lines = String(lyric || "")
    .split(/\r?\n/)
    .map((line) => line
      .replace(/\[\d{1,3}:\d{2}(?:\.\d+)?\]/g, "")
      .replace(/\[\d+,\d+\]/g, "")
      .replace(/^\s*\(?\d{3,}[,)]/, "")
      .trim())
    .filter((line) => line
      && !/^\[(?:ti|ar|al|by|offset|length|re|ve)\s*:/i.test(line)
      && !/^(?:作词|作曲|编曲|演唱|制作人|录音|混音|歌词|Lyrics|Composer|Lyricist)\s*[:：]/.test(line));
  // 同一句在 yrc/lrc 里可能重复出现（逐字轨 + 行级轨），去重但保序
  const unique = [];
  for (const line of lines) {
    if (unique.includes(line)) continue;
    unique.push(line);
    if (unique.length >= maxLines) break;
  }
  return unique.join("\n");
}

/** 解析风格：random 在这里落实成一种具体风格，缓存 key 用落实后的值。 */
export function resolveStyle(style) {
  if (style !== "random") return BLESSING_STYLES.includes(style) ? style : "gentle";
  return BLESSING_STYLES[Math.floor(Math.random() * 3)];
}

export function buildMessages({ title, artist, lyrics, style }) {
  const actualStyle = resolveStyle(style);
  const user = [
    `歌名：${String(title || "未知歌曲").slice(0, 80)}`,
    `歌手：${String(artist || "未知歌手").slice(0, 80)}`,
    `语气风格：${STYLE_HINTS[actualStyle] || STYLE_HINTS.gentle}`,
    "歌词片段：",
    String(lyrics || "（这首歌没有歌词，只根据歌名和歌手写）").slice(0, 500),
  ].join("\n");
  return { system: SYSTEM_PROMPT, user, actualStyle };
}

/** 模型输出清洗：竖排容器只放得下一行短句，任何多余字符都会把它挤成两列乱排。 */
export function cleanBlessing(raw) {
  let text = String(raw || "");
  // 有些返回会把思考过程也带出来，只取最后一个非空的成句行
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length) text = lines[lines.length - 1];
  text = text
    .replace(/<[^>]+>/g, "")
    .replace(/^(?:寄语|祝福|短句|答案|回复|输出)\s*[:：]\s*/u, "")
    .replace(/[「」『』“”"'‘’`]/g, "")
    .replace(/^[^\p{Script=Han}]+|^[・:：-]+/u, "")
    .replace(/\s+/g, "")
    // 正文只用中文：去掉英文/数字/字母（含括号里夹带的歌手名、feat. 之类）
    .replace(/[A-Za-z0-9]+\s*[.:：·]?/g, "")
    .replace(/[()\[\]{}（）【】<>《》「」·•*]/g, "")
    .replace(/[。！？!?；;，,、]+$/g, "")
    .trim()
    .slice(0, 28);
  // 全是标点或空白视为失败，交给调用方走降级
  if (!/[\p{Script=Han}]/u.test(text)) return "";
  return text;
}

/** 调 DeepSeek 官方 chat/completions。fetchImpl 可注入，便于单测不打网络。 */
export async function requestBlessing({ apiKey, title, artist, lyrics, style = "gentle", fetchImpl = fetch }) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("未配置 DeepSeek API Key");
  const { system, user, actualStyle } = buildMessages({ title, artist, lyrics, style });
  const response = await fetchImpl("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      stream: false,
      max_tokens: 120,
      temperature: 1.1,
    }),
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.text()).slice(0, 160); } catch {}
    throw new Error(`DeepSeek HTTP ${response.status}${detail ? ` · ${detail}` : ""}`);
  }
  const data = await response.json();
  const message = data?.choices?.[0]?.message || {};
  const raw = message.content;
  const text = cleanBlessing(raw);
  if (!text) {
    // deepseek-reasoner / 某些 fast 款会走「推理模式」：正文在 reasoning_content，
    // content 是空串，finish_reason=length 说明 token 全耗在思考上。别当正常结果用。
    if (message.reasoning_content) {
      throw new Error("模型走了推理模式，未输出寄语正文");
    }
    throw new Error("寄语内容无效");
  }
  return { text, style: actualStyle };
}
