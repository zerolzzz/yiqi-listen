import assert from "node:assert/strict";
import { test } from "node:test";
import {
  identityFromPlaylistHtml,
  importKgPlaylistResolver,
  kgSongsFromHtml,
  kgSongsFromJson,
  kgSongsFromValue,
} from "../kg-playlist.mjs";

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

function htmlResponse(html, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return html;
    },
  };
}

function trackRow(id, title, artist, duration = 210) {
  return {
    album_audio_id: String(id),
    audio_id: String(id),
    filename: `${artist} - ${title}.mp3`,
    songname: title,
    singername: artist,
    duration,
  };
}

test("酷狗歌单 API JSON 能解析出歌曲", () => {
  const body = {
    data: {
      specialname: "我的测试歌单",
      info: [
        {
          album_audio_id: "111",
          filename: "歌手A - 歌曲A.mp3",
          songname: "歌曲A",
          singername: "歌手A",
          duration: 205,
          imgurl: "http://example.com/{size}.jpg",
        },
        {
          audio_id: "222",
          songname: "歌曲B",
          singername: "歌手B",
          album_name: "专辑B",
          duration: 95,
        },
      ],
    },
  };
  const songs = kgSongsFromJson(body);
  assert.equal(songs.length, 2);
  assert.equal(songs[0].id, "111");
  assert.equal(songs[0].title, "歌曲A");
  assert.equal(songs[0].artist, "歌手A");
  assert.equal(songs[0].duration, "3:25");
  assert.equal(songs[0].coverUrl, "https://example.com/400.jpg");
  assert.equal(songs[1].album, "专辑B");
});

test("酷狗歌单 HTML 属性和内嵌 JSON 都能解析", () => {
  const html = `
    <html><head><title>测试歌单 - 歌单 - 酷狗音乐</title></head><body>
      <a data-audio-id="123" data-hash="HASH123" data-songname="歌曲甲" data-singername="歌手甲" data-duration="120">歌曲甲</a>
      <a data-hash="HASH456" data-filename="歌手乙 - 歌曲乙.flac"></a>
      <script>window.__NUXT__={"songList":[{"hash":"HASH789","fileName":"歌手丙 - 歌曲丙.mp3","duration":180}]}</script>
    </body></html>
  `;
  const songs = kgSongsFromHtml(html);
  assert.ok(songs.length >= 3, `期望至少 3 首，实际 ${songs.length}`);
  const ids = songs.map((song) => song.id);
  assert.ok(ids.includes("123"));
  assert.ok(ids.includes("HASH456"));
  assert.ok(ids.includes("HASH789"));
  const byId = new Map(songs.map((song) => [song.id, song]));
  assert.equal(byId.get("123").title, "歌曲甲");
  assert.equal(byId.get("HASH456").title, "歌曲乙");
  assert.equal(byId.get("HASH789").duration, "3:00");
});

test("酷狗分享页 HTML 能识别 gcid 和旧版歌单编号", () => {
  const gcidHtml = `{"global_collection_id":"AbC123_xYz"} <a href="https://www.kugou.com/songlist/gcid_AbC123_xYz">歌单</a>`;
  assert.deepEqual(identityFromPlaylistHtml("www.kugou.com", gcidHtml), {
    platform: "kg-modern",
    id: "AbC123_xYz",
  });

  const oldHtml = `<a href="https://www.kugou.com/mixsonglist/88442200.html">旧歌单</a>`;
  assert.deepEqual(identityFromPlaylistHtml("m.kugou.com", oldHtml), {
    platform: "kg",
    id: "88442200",
  });

  const jsonHtml = `window.__INITIAL_STATE__={"specialid":99337722}`;
  assert.deepEqual(identityFromPlaylistHtml("www.kugou.com", jsonHtml), {
    platform: "kg",
    id: "99337722",
  });
});

test("酷狗解析器能识别 src_cid、chain 和 share/zlist 链接", async () => {
  const cases = [
    ["https://m.kugou.com/share/index.php?src_cid=AbC123xYz", "AbC123xYz"],
    ["https://m.kugou.com/share/index.php?chain=abc123", "abc123"],
    ["https://www.kugou.com/share/AbC123xYz.html", "AbC123xYz"],
    ["https://www.kugou.com/zlist/AbC123xYz.html", "AbC123xYz"],
  ];
  for (const [url, expectedChain] of cases) {
    let sawChain = null;
    let sawGlobal = null;
    const fetchFn = async (input) => {
      const u = String(input);
      if (u.startsWith("https://t.kugou.com/v1/songlist/batch_decode")) {
        return jsonResponse({ data: { list: [{ global_collection_id: "collection_global123" }] } });
      }
      if (u.includes("schain/transfer")) {
        return jsonResponse({ data: { info: { global_collection_id: "collection_global123" } } });
      }
      if (u.includes("/v3/get_list_info")) {
        return jsonResponse({ data: [{ specialname: "链接歌单", imgurl: "http://img.example.com/{size}.jpg" }] });
      }
      if (u.includes("schain/transfer")) {
      return jsonResponse({ data: { info: { global_collection_id: "collection_gcid123" } } });
    }
    if (u.includes("api.vsaa.cn")) {
      return jsonResponse({ data: { songs: [] } });
    }
    if (u.includes("get_other_list_file_nofilt")) {
        return jsonResponse({
          data: { count: 1, songs: [trackRow(31, "链接歌曲", "链接歌手", 180)] },
        });
      }
      if (u.includes("schain/transfer")) {
      return jsonResponse({ data: { info: { global_collection_id: "collection_gcid123" } } });
    }
    if (u.includes("api.vsaa.cn")) {
        const action = new URL(u).searchParams.get("act");
        if (action === "playlist.detail") {
          return jsonResponse({ data: [{ specialname: "概念版歌单" }] });
        }
        if (action === "playlist.track.all") {
          return jsonResponse({ data: { songs: [trackRow(41, "概念版歌曲", "概念版歌手", 200)] } });
        }
      }
      if (u.includes("v5/special/info")) {
        return jsonResponse({ data: { global_specialid: "collection_global123" } });
      }
      throw new Error(`未预期的请求: ${u}`);
    };
    const result = await importKgPlaylistResolver(url, {}, fetchFn);
    assert.ok(result.songs.length >= 1, `链接 ${url} 应解析出歌曲`);
    assert.equal(result.name, "链接歌单");
  }
});

test("酷狗解析器支持短链转移与官方签名接口", async () => {
  let sawTransfer = false;
  let sawGateway = false;
  const fetchFn = async (input, init = {}) => {
    const u = String(input);
    const method = String(init?.method || "GET");
    if (u.includes("schain/transfer")) {
      sawTransfer = true;
      return jsonResponse({
        data: {
          info: {
            global_collection_id: "collection_short123",
            specialid: "99887766",
            specialname: "短链歌单",
          },
          list: [trackRow(11, "短链歌曲", "短链歌手", 190)],
        },
      });
    }
    if (u.includes("/v3/get_list_info") && method === "POST") {
      return jsonResponse({ data: [{ specialname: "短链歌单", imgurl: "http://img.example.com/{size}.jpg" }] });
    }
    if (u.includes("schain/transfer")) {
      return jsonResponse({ data: { info: { global_collection_id: "collection_gcid123" } } });
    }
    if (u.includes("api.vsaa.cn")) {
      return jsonResponse({ data: { songs: [] } });
    }
    if (u.includes("get_other_list_file_nofilt")) {
      sawGateway = true;
      return jsonResponse({ data: { count: 1, songs: [trackRow(12, "短链歌曲", "短链歌手", 190)] } });
    }
    throw new Error(`未预期的请求: ${u}`);
  };
  const result = await importKgPlaylistResolver("https://kugou.com/songlist/gcid_short123", {}, fetchFn);
  assert.ok(sawTransfer, "应请求 schain/transfer");
  assert.ok(sawGateway, "应请求官方签名接口");
  assert.equal(result.name, "短链歌单");
  assert.equal(result.songs[0].id, "12");
  assert.equal(result.songs[0].title, "短链歌曲");
});

test("酷狗解析器支持 collection_ 与 batch_decode", async () => {
  let sawDecode = false;
  let sawGateway = false;
  const fetchFn = async (input) => {
    const u = String(input);
    if (u.startsWith("https://t.kugou.com/v1/songlist/batch_decode")) {
      sawDecode = true;
      return jsonResponse({ data: { list: [{ global_collection_id: "collection_gcid123" }] } });
    }
    if (u.includes("/v3/get_list_info")) {
      return jsonResponse({ data: [{ specialname: "收藏歌单", imgurl: "http://img.example.com/{size}.jpg" }] });
    }
    if (u.includes("schain/transfer")) {
      return jsonResponse({ data: { info: { global_collection_id: "collection_gcid123" } } });
    }
    if (u.includes("api.vsaa.cn")) {
      return jsonResponse({ data: { songs: [] } });
    }
    if (u.includes("get_other_list_file_nofilt")) {
      sawGateway = true;
      return jsonResponse({ data: { count: 1, songs: [trackRow(21, "收藏歌曲", "收藏歌手", 170)] } });
    }
    throw new Error(`未预期的请求: ${u}`);
  };
  const result = await importKgPlaylistResolver("https://kugou.com/songlist/gcid_gcid123", {}, fetchFn);
  assert.ok(sawDecode, "应请求 batch_decode");
  assert.ok(sawGateway, "应请求官方签名接口");
  assert.equal(result.songs[0].title, "收藏歌曲");
  assert.equal(result.name, "收藏歌单");
});

test("酷狗解析器支持概念版备用接口", async () => {
  const calls = [];
  const fetchFn = async (input) => {
    const u = String(input);
    calls.push(u);
    if (u.startsWith("https://t.kugou.com/v1/songlist/batch_decode")) {
      return jsonResponse({ data: { list: [] } });
    }
    if (u.includes("schain/transfer")) {
      throw new Error("transfer 失败");
    }
    if (u.includes("schain/transfer")) {
      return jsonResponse({ data: { info: { global_collection_id: "collection_gcid123" } } });
    }
    if (u.includes("api.vsaa.cn")) {
      const action = new URL(u).searchParams.get("act");
      if (action === "playlist.detail") {
        return jsonResponse({ data: [{ specialname: "概念版歌单", img: "http://img.example.com/{size}.jpg" }] });
      }
      if (action === "playlist.track.all") {
        return jsonResponse({ data: { songs: [trackRow(51, "概念版歌曲", "概念版歌手", 200)] } });
      }
    }
    throw new Error(`未预期的请求: ${u}`);
  };
  const result = await importKgPlaylistResolver("collection_concept123", {}, fetchFn);
  assert.ok(calls.some((u) => u.includes("api.vsaa.cn")), "应请求概念版接口");
  assert.equal(result.name, "概念版歌单");
  assert.equal(result.songs[0].title, "概念版歌曲");
});

test("酷狗旧版接口只返回 name 字段也能标准化歌曲", () => {
  const songs = kgSongsFromValue([
    { audio_id: 302413235, hash: "8FEE3FF59AC6D991C1DB5B7AB9765BFD", name: "庾澄庆 - 情非得已", duration: 210 },
  ]);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].id, "302413235");
  assert.equal(songs[0].title, "情非得已");
  assert.equal(songs[0].artist, "庾澄庆");
});

test("酷狗解析器能通过旧版 pubsongscdn 接口导入 collection_ 歌单", async () => {
  let sawLegacy = false;
  const fetchFn = async (input) => {
    const u = String(input);
    if (u.includes("get_other_list_file_nofilt")) throw new Error("404");
    if (u.includes("/v5/special/song_v2")) throw new Error("mid 类型错误");
    if (u.includes("pubsongscdn.kugou.com/v2/get_other_list_file")) {
      sawLegacy = true;
      return jsonResponse({ data: { count: 1, info: [{ audio_id: 302413235, hash: "HASH123", name: "庾澄庆 - 情非得已", duration: 210 }] } });
    }
    if (u.includes("/v3/get_list_info")) {
      return jsonResponse({ data: [{ specialname: "旧版歌单", imgurl: "http://img.example.com/{size}.jpg" }] });
    }
    if (u.includes("api.vsaa.cn")) return jsonResponse({ data: { songs: [] } });
    if (u.includes("schain/transfer")) return jsonResponse({ data: { info: { global_collection_id: "collection_old123" } } });
    throw new Error(`未预期的请求: ${u}`);
  };
  const result = await importKgPlaylistResolver("collection_old123", {}, fetchFn);
  assert.ok(sawLegacy, "应请求旧版 pubsongscdn 接口");
  assert.equal(result.name, "旧版歌单");
  assert.equal(result.songs[0].title, "情非得已");
  assert.equal(result.songs[0].artist, "庾澄庆");
});
