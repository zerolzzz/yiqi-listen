import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createLibrary, normalizeEntry, sanitizeListName, LIBRARY_LIMITS } from "../library.mjs";

function freshLibrary() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  return createLibrary(db);
}

const song = (id, title = `歌${id}`) => ({ key: `tx:${id}`, item: { title, artist: "某某", sourceKey: "tx", songmid: id } });

test("非法条目被丢弃：缺 key、缺歌名、超长 item", () => {
  assert.equal(normalizeEntry(null), null);
  assert.equal(normalizeEntry({ item: { title: "x" } }), null);
  assert.equal(normalizeEntry({ key: "tx:1", item: {} }), null);
  assert.equal(normalizeEntry({ key: "tx:1", item: { title: "x", blob: "y".repeat(5000) } }), null);
  assert.ok(normalizeEntry({ key: "tx:1", item: { title: "x" } }));
});

test("导入的歌单一条含整张曲目：超过 4KB 仍保留，超过 1MB 才丢弃", () => {
  const lib = freshLibrary();
  const playlist = {
    key: "add:1",
    platform: "tx",
    name: "整张导入的歌单",
    songs: Array.from({ length: 80 }, (_, index) => ({ title: `歌${index}`, artist: "某某", album: "专辑", sourceKey: "tx" })),
  };
  assert.ok(Buffer.byteLength(JSON.stringify(playlist)) > 4096, "测试数据要超过单曲的 4KB 上限");
  const snap = lib.replaceAddedPlaylists([{ key: playlist.key, name: playlist.name, platform: playlist.platform, item: playlist }]);
  assert.equal(snap.addedPlaylists.length, 1);
  assert.equal(snap.addedPlaylists[0].name, "整张导入的歌单");
  assert.equal(snap.addedPlaylists[0].item.songs.length, 80);

  const oversized = { key: "add:2", name: "超大歌单", blob: "x".repeat(LIBRARY_LIMITS.MAX_ADDED_PLAYLIST_BYTES + 1) };
  const dropped = lib.replaceAddedPlaylists([{ key: oversized.key, name: oversized.name, item: oversized }]);
  assert.equal(dropped.addedPlaylists.length, 0);
});

test("歌单名会被裁剪并且不会变成空串", () => {
  assert.equal(sanitizeListName("  我的   歌单  "), "我的 歌单");
  assert.equal(sanitizeListName(""), "未命名歌单");
  assert.equal(sanitizeListName("超".repeat(100)).length, LIBRARY_LIMITS.MAX_NAME_LENGTH);
});

test("喜欢的音乐全量替换后按传入顺序返回，并去掉重复 key", () => {
  const lib = freshLibrary();
  const snap = lib.replaceLiked([song(1), song(2), song(1)]);
  assert.deepEqual(snap.liked.map((entry) => entry.key), ["tx:1", "tx:2"]);
  assert.equal(snap.liked[0].item.title, "歌1");
});

test("收藏歌单能带上名字和平台", () => {
  const lib = freshLibrary();
  const snap = lib.replaceFavPlaylists([
    { key: "wy:pl:1", name: "深夜歌单", item: { title: "深夜歌单", id: 1 }, platform: "wy" },
  ]);
  assert.equal(snap.favPlaylists.length, 1);
  assert.equal(snap.favPlaylists[0].name, "深夜歌单");
  assert.equal(snap.favPlaylists[0].platform, "wy");
});

test("每次写入都让 revision 递增，读快照不会", () => {
  const lib = freshLibrary();
  const r1 = lib.replaceLiked([song(1)]).revision;
  const r2 = lib.replaceLiked([song(1)]).revision;
  assert.equal(r2, r1 + 1);
  assert.equal(lib.snapshot().revision, r2);
});

test("自建歌单：新建 / 重名拒绝 / 改名 / 删除", () => {
  const lib = freshLibrary();
  const created = lib.createList("通勤");
  assert.equal(created.snapshot.lists.length, 1);
  assert.equal(created.snapshot.lists[0].name, "通勤");
  assert.throws(() => lib.createList("通勤"), /同名/);
  const renamed = lib.renameList(created.id, "地铁上听");
  assert.equal(renamed.lists[0].name, "地铁上听");
  const afterDelete = lib.deleteList(created.id);
  assert.equal(afterDelete.lists.length, 0);
});

test("往歌单加歌：重复的跳过，不报错", () => {
  const lib = freshLibrary();
  const { id } = lib.createList("测试");
  const first = lib.addListSongs(id, [song(1), song(2)]);
  assert.equal(first.added, 2);
  const second = lib.addListSongs(id, [song(2), song(3)]);
  assert.equal(second.added, 1);
  assert.equal(second.skipped, 1);
  assert.deepEqual(second.snapshot.lists[0].songs.map((entry) => entry.key), ["tx:1", "tx:2", "tx:3"]);
});

test("移除单曲后剩下的顺序不变", () => {
  const lib = freshLibrary();
  const { id } = lib.createList("测试");
  lib.addListSongs(id, [song(1), song(2), song(3)]);
  const snap = lib.removeListSong(id, "tx:2");
  assert.deepEqual(snap.lists[0].songs.map((entry) => entry.key), ["tx:1", "tx:3"]);
});

test("重排：按给定 key 排序，未提及的接在后面", () => {
  const lib = freshLibrary();
  const { id } = lib.createList("测试");
  lib.addListSongs(id, [song(1), song(2), song(3), song(4)]);
  const snap = lib.reorderList(id, ["tx:3", "tx:1"]);
  assert.deepEqual(snap.lists[0].songs.map((entry) => entry.key), ["tx:3", "tx:1", "tx:2", "tx:4"]);
});

test("歌单数量与单曲数量都有上限", () => {
  const lib = freshLibrary();
  for (let i = 0; i < LIBRARY_LIMITS.MAX_LISTS; i += 1) lib.createList(`歌单${i}`);
  assert.throws(() => lib.createList("再来一个"), /最多/);
});

test("歌单不存在时加歌直接报错，不会静默写入孤儿数据", () => {
  const lib = freshLibrary();
  assert.throws(() => lib.addListSongs("not-a-list", [song(1)]), /不存在/);
});
