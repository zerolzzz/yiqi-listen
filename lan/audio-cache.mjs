/**
 * 音频磁盘缓存（下一首预取 / 循环淘汰）。
 *
 * 为什么要有它：主机每次换歌都要现去音源解析地址、再从外网 CDN 拉流，
 * 换歌那一下经常「卡几秒」「唱一半断流」。这里把「下一首」提前下到本机磁盘，
 * 轮到时 /api/music-url 直接返回本地 /api/audio/<key>，换歌不再等网络。
 *
 * 空间循环使用：总量超过上限（默认 10GB，由 server 传入）就按「最久没用过」删，
 * 正在播放/正在下载的那一份永远不删。纯逻辑（key 计算、淘汰计划）单独导出，方便单测。
 */
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

/** 同一首歌（平台 + 歌曲 id）永远对应同一个缓存 key，和音源脚本、音质无关。 */
export function audioCacheKey(sourceKey, id) {
  const identity = `${String(sourceKey || "").trim().toLowerCase()}:${String(id || "").trim()}`;
  return crypto.createHash("sha1").update(identity).digest("hex").slice(0, 24);
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${Math.round(value / 1024 / 1024)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${Math.max(0, Math.round(value))} B`;
}

/**
 * 算这次写入要删掉哪些旧缓存。
 * - 上限为 0（关闭缓存）或单份就超过整个上限：返回 null，不缓存
 * - 保护对象（keepKeys：正在播/正在写的）不参与淘汰；它们自己占满时也返回 null
 * - 其余按「最久没用过」先删，删到装得下为止
 * @param {Array<{key:string,size:number,lastUsedAt:number}>} entries 当前全部缓存
 * @param {number} incomingBytes 新文件大小
 * @param {number} capBytes 总容量上限
 * @param {string[]} keepKeys 不允许删除的 key
 * @returns {string[]|null} 要删除的 key；null 表示放不下
 */
export function planEviction(entries, incomingBytes, capBytes, keepKeys = []) {
  const cap = Number(capBytes) || 0;
  const incoming = Math.max(0, Number(incomingBytes) || 0);
  if (cap <= 0 || incoming > cap) return null;
  const keep = new Set(keepKeys || []);
  const all = (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry && entry.key)
    .map((entry) => ({
      key: entry.key,
      size: Math.max(0, Number(entry.size) || 0),
      lastUsedAt: Number(entry.lastUsedAt) || 0,
    }));
  let total = all.reduce((sum, entry) => sum + entry.size, 0);
  if (total + incoming <= cap) return [];
  const candidates = all.filter((entry) => !keep.has(entry.key)).sort((left, right) => left.lastUsedAt - right.lastUsedAt);
  const removed = [];
  for (const entry of candidates) {
    if (total + incoming <= cap) break;
    removed.push(entry.key);
    total -= entry.size;
  }
  return total + incoming <= cap ? removed : null;
}

/**
 * 建缓存实例。目录不存在会自动创建；启动时扫描目录恢复索引（进程重启不丢）。
 * 目录里 `<key>.audio` 是音频本体，`<key>.json` 是展示用元信息，`<key>.part` 是下到一半的临时文件。
 */
export function createAudioCache({ dir }) {
  const cacheDir = String(dir);
  const entries = new Map(); // key -> { key, size, lastUsedAt, createdAt, title, artist, sourceName, quality }
  let totalBytes = 0;
  let capBytes = 0;
  let ready = null;

  const audioPath = (key) => path.join(cacheDir, `${key}.audio`);
  const metaPath = (key) => path.join(cacheDir, `${key}.json`);
  const partPath = (key) => path.join(cacheDir, `${key}.part`);

  function addEntry(key, meta, size, lastUsedAt) {
    const previous = entries.get(key);
    if (previous) totalBytes -= previous.size;
    const entry = {
      key,
      size: Math.max(0, Number(size) || 0),
      lastUsedAt: Number(lastUsedAt) || Date.now(),
      createdAt: Number(meta?.createdAt) || Date.now(),
      title: String(meta?.title || ""),
      artist: String(meta?.artist || ""),
      sourceName: String(meta?.sourceName || ""),
      quality: String(meta?.quality || ""),
    };
    entries.set(key, entry);
    totalBytes += entry.size;
    return entry;
  }

  function dropEntry(key) {
    const entry = entries.get(key);
    if (!entry) return;
    totalBytes -= entry.size;
    entries.delete(key);
  }

  async function init() {
    if (ready) return ready;
    ready = (async () => {
      await fsp.mkdir(cacheDir, { recursive: true }).catch(() => {});
      let names = [];
      try { names = await fsp.readdir(cacheDir); } catch { names = []; }
      for (const name of names) {
        if (name.endsWith(".part")) {
          // 进程被杀时留下的半截文件，留着没意义
          await fsp.rm(path.join(cacheDir, name), { force: true }).catch(() => {});
          continue;
        }
        if (!name.endsWith(".audio")) continue;
        const key = name.slice(0, -".audio".length);
        try {
          const stat = await fsp.stat(audioPath(key));
          if (!stat.isFile() || !stat.size) {
            await fsp.rm(audioPath(key), { force: true }).catch(() => {});
            continue;
          }
          let meta = {};
          try { meta = JSON.parse(await fsp.readFile(metaPath(key), "utf8")); } catch { meta = {}; }
          addEntry(key, meta, stat.size, meta.lastUsedAt || stat.mtimeMs);
        } catch {
          // 读不到就当没有
        }
      }
    })().catch(() => {});
    return ready;
  }

  async function remove(key) {
    dropEntry(key);
    await fsp.rm(audioPath(key), { force: true }).catch(() => {});
    await fsp.rm(metaPath(key), { force: true }).catch(() => {});
    await fsp.rm(partPath(key), { force: true }).catch(() => {});
  }

  return {
    dir: cacheDir,
    init,
    audioPath,
    partPath,
    get capBytes() { return capBytes; },
    setCap(bytes) { capBytes = Math.max(0, Number(bytes) || 0); },
    get totalBytes() { return totalBytes; },
    entries() { return [...entries.values()].sort((left, right) => right.lastUsedAt - left.lastUsedAt); },
    has(key) { return Boolean(key) && entries.has(key); },
    size(key) { return entries.get(key)?.size || 0; },
    meta(key) { const entry = entries.get(key); return entry ? { ...entry } : null; },

    /** 命中缓存时刷新「最近使用时间」，淘汰时按它排先后。 */
    async touch(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      entry.lastUsedAt = Date.now();
      await fsp.utimes(audioPath(key), new Date(), new Date()).catch(() => {});
      return entry;
    },

    /**
     * 把下好的临时文件放进缓存，并按上限淘汰旧文件。
     * @returns {Promise<{ok: boolean, size: number, evicted: string[], reason?: string}>}
     */
    async store(key, meta, incomingBytes, keepKeys = []) {
      await init();
      const size = Math.max(0, Number(incomingBytes) || 0);
      const others = [...entries.values()].filter((entry) => entry.key !== key);
      const evicted = planEviction(others, size, capBytes, keepKeys);
      if (evicted === null) {
        await fsp.rm(partPath(key), { force: true }).catch(() => {});
        return { ok: false, size, evicted: [], reason: capBytes <= 0 ? "缓存已关闭" : "容量不足" };
      }
      for (const evictedKey of evicted) {
        await remove(evictedKey);
      }
      await fsp.rm(audioPath(key), { force: true }).catch(() => {});
      await fsp.rename(partPath(key), audioPath(key));
      addEntry(key, { ...meta, createdAt: Date.now() }, size, Date.now());
      await fsp.writeFile(metaPath(key), JSON.stringify(entries.get(key)), "utf8").catch(() => {});
      return { ok: true, size, evicted };
    },

    remove,

    /** 清空全部缓存（管理台用）。 */
    async clear() {
      const keys = [...entries.keys()];
      for (const key of keys) await remove(key);
      totalBytes = 0;
      entries.clear();
      let names = [];
      try { names = await fsp.readdir(cacheDir); } catch { names = []; }
      for (const name of names) {
        if (/\.(audio|json|part)$/.test(name)) await fsp.rm(path.join(cacheDir, name), { force: true }).catch(() => {});
      }
    },

    /** 管理台展示用。 */
    stats() {
      return {
        capBytes,
        totalBytes,
        count: entries.size,
        entries: [...entries.values()]
          .sort((left, right) => right.lastUsedAt - left.lastUsedAt)
          .slice(0, 20)
          .map((entry) => ({
            key: entry.key,
            title: entry.title,
            artist: entry.artist,
            sourceName: entry.sourceName,
            quality: entry.quality,
            size: entry.size,
            lastUsedAt: entry.lastUsedAt,
          })),
      };
    },
  };
}
