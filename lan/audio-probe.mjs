/**
 * 音频直链探测用的小工具（纯函数，方便单测）：
 * - audioHeaderFormat：看文件头判断是不是浏览器 <audio> 能直接解码的音频；
 * - resolveQualityChain：主档位拿到的地址放不了时，按什么顺序往下降档重试。
 *
 * 背景：有的音源在「母带」档位给的是加密格式（如酷我 .mflac，开头不是任何音频魔数），
 * 有的给的是已失效的死链；浏览器 <audio> 加载就报错，整首歌会被判失败跳过。
 */

export const QUALITY_KEYS = ["master", "atmos_plus", "atmos", "flac", "320k", "128k"];
const RESOLVE_KEYS = [...QUALITY_KEYS, "max", "flac24bit", "hires"];
const PLAYABLE_FORMATS = new Set(["flac", "mp3", "ogg", "wav", "m4a"]);

/**
 * 看开头几个字节判断格式：
 * flac / mp3 / ogg / wav / m4a（浏览器能直接解码）；text（JSON/HTML 包一层地址的接口）；
 * unknown（加密格式、死链返回的乱码等）。
 */
export function audioHeaderFormat(bytes) {
  if (!bytes || bytes.length < 4) return "unknown";
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const head = Buffer.from(view.subarray(0, 12)).toString("latin1");
  if (Buffer.from(view.subarray(0, 4)).toString("hex") === "664c6143") return "flac";   // fLaC
  if (head.startsWith("ID3")) return "mp3";
  if (head.startsWith("OggS")) return "ogg";
  if (head.startsWith("RIFF")) return "wav";
  if (head.slice(4, 8) === "ftyp") return "m4a";
  if (view[0] === 0xff && (view[1] & 0xe0) === 0xe0) return "mp3";                      // MPEG / ADTS 帧同步
  if (/^\s*[{[<]/.test(head)) return "text";                                             // JSON / HTML 包装页
  return "unknown";
}

export function isPlayableAudioFormat(format) {
  return PLAYABLE_FORMATS.has(String(format || ""));
}

/**
 * 解析档位降级链：例如 master → flac → 320k → 128k。
 * atmos 档多数音源没有独立实现，不放进降级链；老客户端传的别名（max/hires/flac24bit）保留在链首。
 */
export function resolveQualityChain(value, qualityKeys = QUALITY_KEYS) {
  const raw = String(value || "").trim().toLowerCase();
  const key = raw === "max" || !raw ? "master" : (RESOLVE_KEYS.includes(raw) ? raw : "master");
  const base = ({ hires: "master", flac24bit: "flac", atmos_plus: "atmos", atmos: "atmos" })[key] || key;
  const index = Math.max(0, qualityKeys.indexOf(base));
  const rest = qualityKeys.slice(index).filter((q) => q !== "atmos" && q !== "atmos_plus" && q !== base);
  return [key, ...rest];
}
