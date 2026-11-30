/**
 * 「这段地址是不是试听片段」的判定。
 *
 * 付费 / VIP 曲目经常被音源脚本当成普通结果返回一段 30 秒试听文件
 * （QQ 音乐固定是 .../RS02<歌曲mid>.mp3 这种前台地址）。以前它被当成解析成功，
 * 并行赛跑里又往往最快，于是第一遍点歌一定拿到试听、客户端播几秒就判失败整首跳过，
 * 第二遍因为别的音源脚本已缓存才播得出来。判定收到这里是为了能单测：
 * 宁可少判一段完整版（客户端还会按真实时长复核），也不能把试听当完整版交出去。
 */

const PREVIEW_PATTERNS = [
  // QQ 音乐：RS00 / RS01 / RS02 前缀的试听文件，如 http://ws.stream.qqmusic.qq.com/RS02003aAPj81VWrbL.mp3
  /\/RS0\d[0-9A-Za-z_-]+\.(?:mp3|m4a|flac|ogg|aac|wav)(?:[?#]|$)/i,
];

export function looksLikePreviewUrl(url) {
  const text = String(url || "").trim();
  if (!text) return false;
  return PREVIEW_PATTERNS.some((pattern) => pattern.test(text));
}
