/**
 * 房间曲库：收藏歌单 / 喜欢的音乐 / 我加的歌单 / 自建歌单。
 *
 * 为什么要有这一层：这些数据原来只写在各端 localStorage 里，而桌面版页面端口
 * 是「优先固定、被占则随机」，端口一变 origin 就变，收藏直接归零；手机与主机
 * 之间也各自为政。统一落到 sqlite 之后，换端口、重装、换设备都不丢，主机和手机
 * 看到的是同一份。
 *
 * 设计约定：
 * - 写操作一律「全量替换 + 事务」，读操作返回完整快照。数据量小（上限见下），
 *   换来的是前端不需要做增量合并，逻辑最简单也最不容易错。
 * - 快照带 revision（单调递增），前端用它丢弃自己那次写入产生的回声事件。
 * - 单条 item 的 JSON 限制在 4KB 以内：item 是搜索结果的精简副本，正常几百字节，
 *   超限说明调用方塞了不该塞的东西。「导入的歌单」一条含整张歌单的曲目，单独放宽到 1MB。
 */

import { randomUUID } from "node:crypto";

const MAX_LIKED = 1000;
const MAX_FAV_PLAYLISTS = 400;
const MAX_ADDED_PLAYLISTS = 400;
const MAX_LISTS = 30;
const MAX_LIST_SONGS = 2000;
const MAX_NAME_LENGTH = 40;
const MAX_ITEM_BYTES = 4096;
/** 「导入的歌单」一条就是一整张歌单（含曲目列表），不能套用单曲的 4KB 上限。 */
const MAX_ADDED_PLAYLIST_BYTES = 1024 * 1024;
const MAX_KEY_LENGTH = 200;

/** 单条记录的归一化：key 必填且长度受限，item 必须是带歌名的对象。 */
export function normalizeEntry(raw, { withName = false, maxItemBytes = MAX_ITEM_BYTES } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const key = String(raw.key || "").trim();
  if (!key || key.length > MAX_KEY_LENGTH) return null;
  const item = raw.item;
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const title = item.title || item.name || item.songName || item.songname;
  if (!title) return null;
  let itemJson;
  try {
    itemJson = JSON.stringify(item);
  } catch {
    return null;
  }
  if (Buffer.byteLength(itemJson) > maxItemBytes) return null;
  const entry = {
    key,
    item: JSON.parse(itemJson),
    savedAt: Number(raw.savedAt) > 0 ? Math.round(Number(raw.savedAt)) : Date.now(),
  };
  if (withName) {
    const name = String(raw.name || title).slice(0, MAX_NAME_LENGTH);
    entry.name = name;
    entry.platform = String(raw.platform || item.sourceKey || "").slice(0, 16);
  }
  return entry;
}

export function sanitizeListName(value, fallback = "未命名歌单") {
  const name = String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
  return name || fallback;
}

/** 数组去重（同 key 保留先出现的），并截断到上限。 */
function dedupe(entries, limit) {
  const seen = new Set();
  const result = [];
  for (const entry of entries) {
    if (!entry || seen.has(entry.key)) continue;
    seen.add(entry.key);
    result.push(entry);
    if (result.length >= limit) break;
  }
  return result;
}

export function createLibrary(db, options = {}) {
  /**
   * revision 变化时通知宿主清掉设置缓存。
   * server.mjs 的 setting() 有进程内缓存（见那边的注释），而这里直接写 settings 表，
   * 不通知的话宿主会一直读到旧的 library_revision。
   */
  const onSettingChanged = typeof options.onSettingChanged === "function" ? options.onSettingChanged : () => {};
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_liked (
      song_key TEXT PRIMARY KEY,
      item_json TEXT NOT NULL,
      added_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_fav_playlists (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT '',
      item_json TEXT NOT NULL,
      added_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_added_playlists (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT '',
      item_json TEXT NOT NULL,
      added_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_lists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_list_songs (
      list_id TEXT NOT NULL,
      song_key TEXT NOT NULL,
      item_json TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (list_id, song_key)
    );
    CREATE INDEX IF NOT EXISTS idx_user_list_songs_order ON user_list_songs(list_id, sort_order);
  `);

  function bumpRevision() {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'library_revision'").get();
    const next = String((Number(row?.value) || 0) + 1);
    if (row) db.prepare("UPDATE settings SET value = ? WHERE key = 'library_revision'").run(next);
    else db.prepare("INSERT INTO settings (key, value) VALUES ('library_revision', ?)").run(next);
    onSettingChanged("library_revision");
    return Number(next);
  }

  function readRevision() {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'library_revision'").get();
    return Number(row?.value) || 0;
  }

  function readLiked() {
    return db.prepare("SELECT song_key AS key, item_json, added_at FROM library_liked ORDER BY added_at DESC")
      .all()
      .flatMap((row) => {
        try {
          return [{ key: row.key, item: JSON.parse(row.item_json), savedAt: row.added_at }];
        } catch {
          return [];
        }
      });
  }

  function readFavPlaylists() {
    return db.prepare("SELECT key, name, platform, item_json, added_at FROM library_fav_playlists ORDER BY added_at DESC")
      .all()
      .flatMap((row) => {
        try {
          return [{ key: row.key, name: row.name, platform: row.platform || "", item: JSON.parse(row.item_json), savedAt: row.added_at }];
        } catch {
          return [];
        }
      });
  }

  function readAddedPlaylists() {
    return db.prepare("SELECT key, name, platform, item_json, added_at FROM library_added_playlists ORDER BY added_at DESC")
      .all()
      .flatMap((row) => {
        try {
          return [{ key: row.key, name: row.name, platform: row.platform || "", item: JSON.parse(row.item_json), savedAt: row.added_at }];
        } catch {
          return [];
        }
      });
  }

  function readLists() {
    const lists = db.prepare("SELECT id, name, created_at, updated_at FROM user_lists ORDER BY created_at ASC").all();
    const songRows = db.prepare("SELECT list_id, song_key AS key, item_json, added_at FROM user_list_songs ORDER BY list_id, sort_order ASC").all();
    const byList = new Map();
    for (const row of songRows) {
      let item;
      try {
        item = JSON.parse(row.item_json);
      } catch {
        continue;
      }
      if (!byList.has(row.list_id)) byList.set(row.list_id, []);
      byList.get(row.list_id).push({ key: row.key, item, addedAt: row.added_at });
    }
    return lists.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      songs: byList.get(row.id) || [],
    }));
  }

  function snapshot() {
    return {
      revision: readRevision(),
      liked: readLiked(),
      favPlaylists: readFavPlaylists(),
      addedPlaylists: readAddedPlaylists(),
      lists: readLists(),
    };
  }

  function transaction(fn) {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  function touchList(listId) {
    db.prepare("UPDATE user_lists SET updated_at = ? WHERE id = ?").run(Date.now(), listId);
  }

  return {
    snapshot,
    revision: readRevision,

    /** 全量替换「喜欢的音乐」。顺序即传入顺序（前端把新收藏 unshift 在首位）。 */
    replaceLiked(rawItems) {
      const entries = dedupe(
        (Array.isArray(rawItems) ? rawItems : []).map((raw) => normalizeEntry(raw)),
        MAX_LIKED,
      );
      transaction(() => {
        db.prepare("DELETE FROM library_liked").run();
        const insert = db.prepare("INSERT INTO library_liked (song_key, item_json, added_at) VALUES (?, ?, ?)");
        for (const entry of entries) insert.run(entry.key, JSON.stringify(entry.item), entry.savedAt);
        bumpRevision();
      });
      return snapshot();
    },

    replaceFavPlaylists(rawItems) {
      const entries = dedupe(
        (Array.isArray(rawItems) ? rawItems : []).map((raw) => normalizeEntry(raw, { withName: true })),
        MAX_FAV_PLAYLISTS,
      );
      transaction(() => {
        db.prepare("DELETE FROM library_fav_playlists").run();
        const insert = db.prepare("INSERT INTO library_fav_playlists (key, name, platform, item_json, added_at) VALUES (?, ?, ?, ?, ?)");
        for (const entry of entries) insert.run(entry.key, entry.name, entry.platform, JSON.stringify(entry.item), entry.savedAt);
        bumpRevision();
      });
      return snapshot();
    },

    replaceAddedPlaylists(rawItems) {
      const entries = dedupe(
        (Array.isArray(rawItems) ? rawItems : []).map((raw) =>
          normalizeEntry(raw, { withName: true, maxItemBytes: MAX_ADDED_PLAYLIST_BYTES }),
        ),
        MAX_ADDED_PLAYLISTS,
      );
      transaction(() => {
        db.prepare("DELETE FROM library_added_playlists").run();
        const insert = db.prepare("INSERT INTO library_added_playlists (key, name, platform, item_json, added_at) VALUES (?, ?, ?, ?, ?)");
        for (const entry of entries) insert.run(entry.key, entry.name, entry.platform, JSON.stringify(entry.item), entry.savedAt);
        bumpRevision();
      });
      return snapshot();
    },

    createList(rawName) {
      const count = db.prepare("SELECT COUNT(*) AS n FROM user_lists").get().n;
      if (count >= MAX_LISTS) throw new Error(`最多只能建 ${MAX_LISTS} 个歌单`);
      const name = sanitizeListName(rawName);
      const same = db.prepare("SELECT id FROM user_lists WHERE lower(name) = lower(?)").get(name);
      if (same) throw new Error("已经有同名歌单了");
      const id = randomUUID();
      const now = Date.now();
      transaction(() => {
        db.prepare("INSERT INTO user_lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, name, now, now);
        bumpRevision();
      });
      return { id, snapshot: snapshot() };
    },

    renameList(listId, rawName) {
      const exists = db.prepare("SELECT id FROM user_lists WHERE id = ?").get(listId);
      if (!exists) throw new Error("歌单不存在");
      const name = sanitizeListName(rawName);
      const same = db.prepare("SELECT id FROM user_lists WHERE lower(name) = lower(?) AND id <> ?").get(name, listId);
      if (same) throw new Error("已经有同名歌单了");
      transaction(() => {
        db.prepare("UPDATE user_lists SET name = ?, updated_at = ? WHERE id = ?").run(name, Date.now(), listId);
        bumpRevision();
      });
      return snapshot();
    },

    deleteList(listId) {
      transaction(() => {
        db.prepare("DELETE FROM user_list_songs WHERE list_id = ?").run(listId);
        db.prepare("DELETE FROM user_lists WHERE id = ?").run(listId);
        bumpRevision();
      });
      return snapshot();
    },

    /** 往歌单里加歌。已在里面的跳过（不报错），返回 {added, skipped}。 */
    addListSongs(listId, rawItems) {
      const exists = db.prepare("SELECT id FROM user_lists WHERE id = ?").get(listId);
      if (!exists) throw new Error("歌单不存在");
      const incoming = dedupe(
        (Array.isArray(rawItems) ? rawItems : []).map((raw) => normalizeEntry(raw)),
        MAX_LIST_SONGS,
      );
      if (!incoming.length) throw new Error("没有可加入的有效歌曲");
      const currentCount = db.prepare("SELECT COUNT(*) AS n FROM user_list_songs WHERE list_id = ?").get(listId).n;
      let added = 0;
      let skipped = 0;
      transaction(() => {
        const has = db.prepare("SELECT 1 AS hit FROM user_list_songs WHERE list_id = ? AND song_key = ?");
        const insert = db.prepare("INSERT INTO user_list_songs (list_id, song_key, item_json, sort_order, added_at) VALUES (?, ?, ?, ?, ?)");
        let order = currentCount;
        for (const entry of incoming) {
          if (currentCount + added >= MAX_LIST_SONGS) { skipped += 1; continue; }
          if (has.get(listId, entry.key)) { skipped += 1; continue; }
          insert.run(listId, entry.key, JSON.stringify(entry.item), order, entry.savedAt);
          order += 1;
          added += 1;
        }
        if (added > 0) touchList(listId);
        bumpRevision();
      });
      return { added, skipped, snapshot: snapshot() };
    },

    removeListSong(listId, songKey) {
      transaction(() => {
        db.prepare("DELETE FROM user_list_songs WHERE list_id = ? AND song_key = ?").run(listId, String(songKey));
        touchList(listId);
        bumpRevision();
      });
      return snapshot();
    },

    /** 按传入的 key 顺序重排；没出现在列表里的歌保持相对顺序接在后面。 */
    reorderList(listId, keys) {
      const exists = db.prepare("SELECT id FROM user_lists WHERE id = ?").get(listId);
      if (!exists) throw new Error("歌单不存在");
      const wanted = [...new Set((Array.isArray(keys) ? keys : []).map(String))];
      const current = db.prepare("SELECT song_key FROM user_list_songs WHERE list_id = ? ORDER BY sort_order ASC").all(listId).map((row) => row.song_key);
      const ordered = [...wanted.filter((key) => current.includes(key)), ...current.filter((key) => !wanted.includes(key))];
      transaction(() => {
        const update = db.prepare("UPDATE user_list_songs SET sort_order = ? WHERE list_id = ? AND song_key = ?");
        ordered.forEach((key, index) => update.run(index, listId, key));
        touchList(listId);
        bumpRevision();
      });
      return snapshot();
    },
  };
}

export const LIBRARY_LIMITS = {
  MAX_LIKED,
  MAX_FAV_PLAYLISTS,
  MAX_ADDED_PLAYLISTS,
  MAX_LISTS,
  MAX_LIST_SONGS,
  MAX_NAME_LENGTH,
  MAX_ADDED_PLAYLIST_BYTES,
};
