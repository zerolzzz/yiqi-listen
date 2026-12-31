import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const port = 31947;
const base = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yiqi-lan-test-"));
let server;

async function request(pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const body = await response.json();
  return { response, body };
}

before(async () => {
  server = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
    cwd: path.resolve(import.meta.dirname, "../.."),
    env: {
      ...process.env,
      YIQI_LAN_BIND: "127.0.0.1",
      YIQI_LAN_PORT: String(port),
      YIQI_LAN_DATA_DIR: dataDir,
      YIQI_DISABLE_AUTO_POPULAR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${base}/api/state`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("局域网测试服务没有启动");
});

after(async () => {
  if (server && !server.killed) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exited;
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
});

test("用户、队列、管理员权限和黑名单可协同工作", async () => {
  const clientId = "11111111-1111-4111-8111-111111111111";
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId, nickname: "测试用户" }),
  });
  assert.equal(joined.response.status, 201);
  const userHeaders = { authorization: `Bearer ${joined.body.token}` };

  const audioBytes = Buffer.from("ID3-test-audio-bytes", "utf8");
  const uploadedAudio = await request("/api/local-music", {
    method: "POST",
    headers: {
      ...userHeaders,
      "content-type": "audio/mpeg",
      "x-file-name": encodeURIComponent("测试 本地音乐.mp3"),
    },
    body: audioBytes,
  });
  assert.equal(uploadedAudio.response.status, 201);
  assert.equal(uploadedAudio.body.item.sourceKey, "local");
  assert.equal(uploadedAudio.body.item.title, "测试 本地音乐");

  const audioRange = await fetch(`${base}${uploadedAudio.body.item.audioUrl}`, {
    headers: { range: "bytes=0-2" },
  });
  assert.equal(audioRange.status, 206);
  assert.equal(audioRange.headers.get("accept-ranges"), "bytes");
  assert.equal(audioRange.headers.get("content-range"), `bytes 0-2/${audioBytes.length}`);
  assert.deepEqual(Buffer.from(await audioRange.arrayBuffer()), audioBytes.subarray(0, 3));

  const rejectedPlaylistHost = await request("/api/playlists/import", {
    method: "POST",
    body: JSON.stringify({ url: "https://example.com/not-a-playlist" }),
  });
  assert.equal(rejectedPlaylistHost.response.status, 400);
  assert.match(rejectedPlaylistHost.body.error, /暂不支持/);

  const item = {
    type: "music",
    id: "song-1",
    title: "测试歌曲",
    artist: "测试歌手",
    sourceKey: "tx",
    sourceName: "QQ音乐",
  };
  const queued = await request("/api/queue", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ item }),
  });
  assert.equal(queued.response.status, 201);

  const initialState = await request("/api/state");
  assert.equal(initialState.body.playback.current.title, "测试歌曲");
  assert.equal(initialState.body.allowSkip, true);
  assert.equal(initialState.body.members[0].nickname, "测试用户");
  // 2026-11-28 起 /api/state 是匿名的，成员 IP 与聊天正文不再下发给访客。
  // 房间成员通过带 token 的请求或 SSE 拿完整状态（见下方 adminHeaders 段）。
  assert.equal(initialState.body.members[0].ip, "");
  assert.equal(initialState.body.messages.length, 0);

  const anonymous = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "33333333-3333-4333-8333-333333333333", nickname: "" }),
  });
  assert.equal(anonymous.response.status, 201);
  assert.equal(anonymous.body.nickname, "127.0.0.1");

  const anonymousHeaders = { authorization: `Bearer ${anonymous.body.token}` };
  const renamed = await request("/api/nickname", {
    method: "POST",
    headers: anonymousHeaders,
    body: JSON.stringify({ nickname: "匿名小夜莺" }),
  });
  assert.equal(renamed.response.status, 200);
  assert.equal(renamed.body.nickname, "匿名小夜莺");
  const afterRename = await request("/api/state");
  // 匿名状态不再下发原始 clientId，只给不透明的公开成员 ID（防止拿它去 /api/join 顶替身份）
  const renamedMember = afterRename.body.members.find((member) => member.nickname === "匿名小夜莺");
  assert.ok(renamedMember);
  assert.match(renamedMember.clientId, /^m_[a-f0-9]{32}$/);
  assert.notEqual(renamedMember.clientId, "33333333-3333-4333-8333-333333333333");

  const shortName = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "44444444-4444-4444-8444-444444444444", nickname: "林" }),
  });
  assert.equal(shortName.response.status, 201);
  assert.equal(shortName.body.nickname, "林");

  const bulk = await request("/api/queue/bulk", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ items: [
      { ...item, id: "song-bulk-1", title: "批量歌曲一" },
      { ...item, id: "song-bulk-2", title: "批量歌曲二" },
    ] }),
  });
  assert.equal(bulk.response.status, 201);
  assert.equal(bulk.body.added, 2);
  const afterBulk = await request("/api/state");
  assert.equal(afterBulk.body.queue.length, 2);

  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({
      clientId: "22222222-2222-4222-8222-222222222222",
      username: "admin",
      password: "admin",
    }),
  });
  assert.equal(adminLogin.response.status, 200);
  assert.equal(adminLogin.body.host, true);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };

  // 安全提示要按真实口令判断，而不是只看账号名是不是 admin
  const accountInfo = await request("/api/admin/account", { headers: adminHeaders });
  assert.equal(accountInfo.response.status, 200);
  assert.equal(accountInfo.body.username, "admin");
  assert.equal(accountInfo.body.defaultPassword, true);

  const beforeRepeat = await request("/api/state");
  const repeatEnabled = await request("/api/playback/repeat", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(repeatEnabled.response.status, 200);
  const repeated = await request("/api/playback/ended", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ reason: "ended" }),
  });
  assert.equal(repeated.response.status, 200);
  const afterRepeat = await request("/api/state");
  assert.equal(afterRepeat.body.repeatOne, true);
  assert.equal(afterRepeat.body.playback.current.id, "song-1");
  assert.notEqual(afterRepeat.body.playback.playbackId, beforeRepeat.body.playback.playbackId);
  assert.equal(afterRepeat.body.queue.length, beforeRepeat.body.queue.length);
  const repeatDisabled = await request("/api/playback/repeat", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(repeatDisabled.response.status, 200);
  const repeatFeatureOff = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ allowRepeatOne: false }),
  });
  assert.equal(repeatFeatureOff.response.status, 200);
  const deniedRepeat = await request("/api/playback/repeat", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(deniedRepeat.response.status, 403);
  assert.match(deniedRepeat.body.error, /管理员已关闭/);
  await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ allowRepeatOne: true }),
  });

  // 管理页「单曲循环（当前）」走同一个设置接口：服务端以前漏了这个字段，开关点了没反应
  const adminRepeatOn = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ repeatOne: true }),
  });
  assert.equal(adminRepeatOn.response.status, 200);
  assert.equal((await request("/api/state")).body.repeatOne, true);
  await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ repeatOne: false }),
  });
  assert.equal((await request("/api/state")).body.repeatOne, false);
  const adminRepeatBlocked = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ allowRepeatOne: false, repeatOne: true }),
  });
  assert.equal(adminRepeatBlocked.response.status, 400);
  await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ allowRepeatOne: true }),
  });

  const chatText = await request("/api/chat", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ body: "测试表情 😀" }),
  });
  assert.equal(chatText.response.status, 201);

  const chatImageBytes = Buffer.from("fake-png-data", "utf8");
  const chatImage = await request("/api/chat/upload", {
    method: "POST",
    headers: {
      ...userHeaders,
      "content-type": "image/png",
      "x-file-name": encodeURIComponent("办公室合照.png"),
    },
    body: chatImageBytes,
  });
  assert.equal(chatImage.response.status, 201);
  assert.equal(chatImage.body.attachment.kind, "image");

  const chatFileBytes = Buffer.from("test-document", "utf8");
  const chatFile = await request("/api/chat/upload", {
    method: "POST",
    headers: {
      ...userHeaders,
      "content-type": "application/pdf",
      "x-file-name": encodeURIComponent("会议安排.pdf"),
    },
    body: chatFileBytes,
  });
  assert.equal(chatFile.response.status, 201);
  assert.equal(chatFile.body.attachment.kind, "file");

  // 聊天记录只下发给房间内用户（2026-11-28 起不再进匿名 /api/state），
  // 所以这里必须带会话令牌请求。
  const chatState = await request("/api/state", { headers: userHeaders });
  const textMessage = chatState.body.messages.find((message) => message.body === "测试表情 😀");
  const imageMessage = chatState.body.messages.find((message) => message.attachmentName === "办公室合照.png");
  const fileMessage = chatState.body.messages.find((message) => message.attachmentName === "会议安排.pdf");
  assert.ok(textMessage);
  assert.equal(imageMessage.attachmentKind, "image");
  assert.equal(fileMessage.attachmentKind, "file");
  const imageResponse = await fetch(`${base}${imageMessage.attachmentUrl}`);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), chatImageBytes);
  const fileResponse = await fetch(`${base}${fileMessage.attachmentUrl}`);
  assert.equal(fileResponse.status, 200);
  assert.equal(fileResponse.headers.get("content-type"), "application/octet-stream");
  assert.match(fileResponse.headers.get("content-disposition"), /^attachment;/);
  assert.deepEqual(Buffer.from(await fileResponse.arrayBuffer()), chatFileBytes);

  const recalledChat = await request(`/api/chat/${textMessage.id}`, {
    method: "DELETE",
    headers: userHeaders,
  });
  assert.equal(recalledChat.response.status, 200);
  assert.equal(recalledChat.body.action, "recalled");
  const afterRecall = await request("/api/state", { headers: userHeaders });
  assert.equal(afterRecall.body.messages.find((message) => message.id === textMessage.id).recalled, true);

  const deletedChat = await request(`/api/chat/${imageMessage.id}`, {
    method: "DELETE",
    headers: adminHeaders,
  });
  assert.equal(deletedChat.response.status, 200);
  assert.equal(deletedChat.body.action, "deleted");
  const deletedImage = await fetch(`${base}${imageMessage.attachmentUrl}`);
  assert.equal(deletedImage.status, 404);

  const deniedChatClear = await request("/api/admin/chat", {
    method: "DELETE",
    headers: userHeaders,
  });
  assert.equal(deniedChatClear.response.status, 403);

  const clearedChat = await request("/api/admin/chat", {
    method: "DELETE",
    headers: adminHeaders,
  });
  assert.equal(clearedChat.response.status, 200);
  assert.equal(clearedChat.body.cleared, 2);
  const afterChatClear = await request("/api/state");
  assert.deepEqual(afterChatClear.body.messages, []);
  const deletedFile = await fetch(`${base}${fileMessage.attachmentUrl}`);
  assert.equal(deletedFile.status, 404);

  const adminPlayback = await request("/api/playback/status", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ status: "playing", position: 1, duration: 180 }),
  });
  assert.equal(adminPlayback.response.status, 200);
  const historyDb = new DatabaseSync(path.join(dataDir, "yiqi-lan.sqlite"), { readOnly: true });
  const recordedPlayback = historyDb.prepare("SELECT song_key AS songKey, source_type AS sourceType FROM playback_history ORDER BY id DESC LIMIT 1").get();
  historyDb.close();
  assert.equal(recordedPlayback.songKey, "music:tx:song-1");
  assert.equal(recordedPlayback.sourceType, "user");

  const sourceCode = "globalThis.lx = globalThis.lx || {}; lx.on = () => {};";
  const uploadedSource = await request("/api/admin/source", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ code: sourceCode, name: "测试音源" }),
  });
  assert.equal(uploadedSource.response.status, 200);
  assert.equal(uploadedSource.body.revision, 1);

  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const deniedBilibiliResolve = await request("/api/bilibili/resolve/BV1ZSJM6zEFv", { headers: userHeaders });
  assert.equal(deniedBilibiliResolve.response.status, 403);
  const invalidBilibiliResolve = await request("/api/bilibili/resolve/not-a-bvid", { headers: { "x-host-token": hostToken } });
  assert.equal(invalidBilibiliResolve.response.status, 502);
  assert.match(invalidBilibiliResolve.body.error, /编号无效/);
  const hostSource = await request("/api/host/source", {
    headers: { "x-host-token": hostToken },
  });
  assert.equal(hostSource.body.name, "测试音源");
  assert.equal(hostSource.body.code, sourceCode);

  const shutdownSchedule = await request("/api/admin/shutdown-schedule", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ minutes: 15 }),
  });
  assert.equal(shutdownSchedule.response.status, 200);
  assert.ok(shutdownSchedule.body.scheduledShutdownAt > Date.now());
  const hostSchedule = await request("/api/host/shutdown-schedule", { headers: { "x-host-token": hostToken } });
  assert.equal(hostSchedule.body.scheduledShutdownAt, shutdownSchedule.body.scheduledShutdownAt);
  const cancelSchedule = await request("/api/admin/shutdown-schedule", { method: "DELETE", headers: adminHeaders });
  assert.equal(cancelSchedule.response.status, 200);
  assert.equal((await request("/api/state")).body.scheduledShutdownAt, null);

  const settings = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      roomName: "办公室测试房",
      allowSkip: false,
      autoPlayEnabled: true,
      recentHistorySize: 35,
      repeatCooldownMinutes: 180,
      excludeDjInAutoPlay: true,
      excludeNoisyInAutoPlay: true,
      childrenMode: true,
      preferChineseInAutoPlay: true,
      foreignLanguageWeight: 0.12,
      autoPlayNoisyKeywords: ["重金属", "炸街"],
      historyMaxSize: 150,
      chartRefreshIntervalMinutes: 75,
      chartCacheTtlMinutes: 45,
      chartFetchLimit: 180,
      enableNewSongChart: true,
      enableRisingChart: false,
      newSongExploreProbability: 0.35,
      unplayedSongProbability: 0.45,
      otherSongProbability: 0.2,
      chartSourceWeights: { hot: 0.6, new: 0.3, rising: 0.1 },
      platformSourceWeights: { tx: 1.2, wy: 1, kw: 0.9, kg: 1.1 },
      preferUnplayedInCurrentRound: true,
      autoPlayExcludeKeywords: ["DJ", "Remix", "串烧"],
    }),
  });
  assert.equal(settings.response.status, 200);
  assert.equal(settings.body.autoPlay.recentHistorySize, 35);
  assert.equal(settings.body.autoPlay.repeatCooldownMinutes, 180);
  assert.deepEqual(settings.body.autoPlay.autoPlayExcludeKeywords, ["DJ", "Remix", "串烧"]);
  assert.equal(settings.body.autoPlay.chartRefreshIntervalMinutes, 75);
  assert.equal(settings.body.autoPlay.chartCacheTtlMinutes, 45);
  assert.equal(settings.body.autoPlay.chartFetchLimit, 180);
  assert.equal(settings.body.autoPlay.enableRisingChart, false);
  assert.equal(settings.body.autoPlay.newSongExploreProbability, 0.35);
  assert.deepEqual(settings.body.autoPlay.chartSourceWeights, { hot: 0.6, new: 0.3, rising: 0.1 });
  assert.equal(settings.body.autoPlay.childrenMode, true);
  assert.equal(settings.body.autoPlay.excludeNoisyInAutoPlay, true);
  assert.equal(settings.body.autoPlay.foreignLanguageWeight, 0.12);
  assert.deepEqual(settings.body.autoPlay.autoPlayNoisyKeywords, ["重金属", "炸街"]);
  assert.deepEqual(settings.body.autoPlay.platformSourceWeights, { tx: 1.2, wy: 1, kw: 0.9, kg: 1.1 });

  // r72 · 沉浸歌词外观：字体 / 字号；r73 · 「后续歌词模糊显示」开关（控制室下发，影院「沉浸」/ TV 大屏生效）
  const immersiveDefault = await request("/api/state");
  assert.equal(immersiveDefault.body.lyricsImmersiveNextBlur, true);
  assert.equal(immersiveDefault.body.lyricsImmersiveFont, "system");
  assert.equal(immersiveDefault.body.lyricsImmersiveScale, 100);
  const immersiveSet = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ lyricsImmersiveNextBlur: false, lyricsImmersiveFont: "kaiti", lyricsImmersiveScale: 130 }),
  });
  assert.equal(immersiveSet.response.status, 200);
  const immersiveState = await request("/api/state");
  assert.equal(immersiveState.body.lyricsImmersiveNextBlur, false);
  assert.equal(immersiveState.body.lyricsImmersiveFont, "kaiti");
  assert.equal(immersiveState.body.lyricsImmersiveScale, 130);
  // 越界钳制；未知字体 / 非布尔开关忽略（保留原值）；r72 的「不透明度」已下线不再回显
  await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ lyricsImmersiveNextBlur: "off", lyricsImmersiveFont: "comic-sans", lyricsImmersiveScale: 5 }),
  });
  const immersiveClamped = await request("/api/state");
  assert.equal(immersiveClamped.body.lyricsImmersiveNextBlur, false);
  assert.equal(immersiveClamped.body.lyricsImmersiveFont, "kaiti");
  assert.equal(immersiveClamped.body.lyricsImmersiveScale, 60);
  assert.equal(immersiveClamped.body.lyricsImmersiveOpacity, undefined);
  // 恢复默认，避免影响后续断言
  await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ lyricsImmersiveNextBlur: true, lyricsImmersiveFont: "system", lyricsImmersiveScale: 100 }),
  });

  const userDjRequest = await request("/api/queue", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ item: { ...item, id: "song-user-dj", title: "办公室 DJ Remix" } }),
  });
  assert.equal(userDjRequest.response.status, 201);
  const afterUserDjRequest = await request("/api/state");
  assert.ok(afterUserDjRequest.body.queue.some((song) => song.id === "song-user-dj"));

  const deniedSkip = await request("/api/playback/skip", {
    method: "POST",
    headers: userHeaders,
    body: "{}",
  });
  assert.equal(deniedSkip.response.status, 403);

  const banSelf = await request("/api/admin/ban-user", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ clientId: "admin:22222222-2222-4222-8222-222222222222" }),
  });
  assert.equal(banSelf.response.status, 403);
  assert.match(banSelf.body.error, /管理员/);

  const banned = await request("/api/admin/ban-user", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ clientId }),
  });
  assert.equal(banned.response.status, 200);

  const blocked = await request("/api/queue", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ item: { ...item, id: "song-2" } }),
  });
  assert.equal(blocked.response.status, 403);

  const adminState = await request("/api/admin/state", { headers: adminHeaders });
  assert.equal(adminState.body.users[0].nickname, "测试用户");

  const restored = await request(`/api/admin/ban-user/${encodeURIComponent(clientId)}`, {
    method: "DELETE",
    headers: adminHeaders,
  });
  assert.equal(restored.response.status, 200);
});

test("单首点歌优先于歌单批量入队，排在下一首", async () => {
  const clientId = "66666666-6666-4666-8666-666666666666";
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId, nickname: "优先测试" }),
  });
  assert.equal(joined.response.status, 201);
  const headers = { authorization: `Bearer ${joined.body.token}` };
  const item = { type: "music", id: "pri-song", title: "下一首点歌", artist: "测试", sourceKey: "tx", sourceName: "QQ音乐" };
  const bulk = await request("/api/queue/bulk", {
    method: "POST",
    headers,
    body: JSON.stringify({ items: [
      { ...item, id: "pri-playlist-1", title: "歌单歌曲一" },
      { ...item, id: "pri-playlist-2", title: "歌单歌曲二" },
    ] }),
  });
  assert.equal(bulk.response.status, 201);
  const userSong = await request("/api/queue", {
    method: "POST",
    headers,
    body: JSON.stringify({ item: { ...item, id: "pri-user", title: "用户点歌" } }),
  });
  assert.equal(userSong.response.status, 201);
  const state = await request("/api/state");
  const ids = state.body.queue.map((song) => song.id);
  assert.ok(ids.indexOf("pri-user") !== -1);
  assert.ok(ids.indexOf("pri-user") < ids.indexOf("pri-playlist-1"));
  assert.ok(ids.indexOf("pri-user") < ids.indexOf("pri-playlist-2"));
});

test("入队地址校验、本地音乐后缀 Range 和静态目录穿越防护生效", async () => {
  const clientId = "55555555-5555-4555-8555-555555555555";
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId, nickname: "安全测试" }),
  });
  assert.equal(joined.response.status, 201);
  const headers = { authorization: `Bearer ${joined.body.token}` };
  const baseItem = { type: "music", id: "safe-song", title: "安全校验歌曲", sourceKey: "tx" };
  const fileUrl = await request("/api/queue", {
    method: "POST",
    headers,
    body: JSON.stringify({ item: { ...baseItem, audioUrl: "file:///C:/secret.mp3" } }),
  });
  assert.equal(fileUrl.response.status, 400);
  assert.match(fileUrl.body.error, /http\/https/);

  const httpsItem = { ...baseItem, id: "https-song", audioUrl: "https://example.com/music.mp3" };
  const httpsQueued = await request("/api/queue", {
    method: "POST",
    headers,
    body: JSON.stringify({ item: httpsItem }),
  });
  assert.equal(httpsQueued.response.status, 201);

  const bulk = await request("/api/queue/bulk", {
    method: "POST",
    headers,
    body: JSON.stringify({ items: [
      { ...baseItem, id: "bulk-ok", title: "批量合法" },
      { ...baseItem, id: "bulk-file", title: "批量非法", audioUrl: "file:///C:/bad.mp3" },
    ] }),
  });
  assert.equal(bulk.response.status, 201);
  assert.equal(bulk.body.added, 1);
  assert.equal(bulk.body.skipped, 1);

  const audioBytes = Buffer.from("0123456789abcdef", "utf8");
  const uploaded = await request("/api/local-music", {
    method: "POST",
    headers: { ...headers, "content-type": "audio/mpeg", "x-file-name": encodeURIComponent("后缀测试.mp3") },
    body: audioBytes,
  });
  assert.equal(uploaded.response.status, 201);
  const suffixRange = await fetch(`${base}${uploaded.body.item.audioUrl}`, { headers: { range: "bytes=-4" } });
  assert.equal(suffixRange.status, 206);
  assert.equal(suffixRange.headers.get("content-range"), `bytes ${audioBytes.length - 4}-${audioBytes.length - 1}/${audioBytes.length}`);
  assert.deepEqual(Buffer.from(await suffixRange.arrayBuffer()), audioBytes.subarray(-4));

  const escapeFile = path.join(path.resolve(import.meta.dirname, "../.."), "lan", "public-escape-test.txt");
  fs.writeFileSync(escapeFile, "should-not-be-served");
  try {
    const traversal = await fetch(`${base}/%2e%2e/public-escape-test.txt`);
    assert.equal(traversal.status, 200);
    assert.match(traversal.headers.get("content-type"), /text\/html/);
    const html = await traversal.text();
    assert.ok(!html.includes("should-not-be-served"));
  } finally {
    fs.rmSync(escapeFile, { force: true });
  }
});

test("儿歌模式与普通用户管理总开关的权限边界正确", async () => {
  const userClientId = "77777777-7777-4777-8777-777777777777";
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: userClientId, nickname: "开放权限测试" }),
  });
  assert.equal(joined.response.status, 201);
  const userHeaders = { authorization: `Bearer ${joined.body.token}` };

  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "88888888-8888-4888-8888-888888888888", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };

  const baseline = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ allowUserAdmin: false, childrenMode: false, allowSkip: false, allowRepeatOne: true }),
  });
  assert.equal(baseline.response.status, 200);
  const baselineState = await request("/api/state");
  assert.equal(baselineState.body.allowUserAdmin, false);
  assert.equal(baselineState.body.childrenMode, false);

  const deniedChildren = await request("/api/room/children", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(deniedChildren.response.status, 403);

  const deniedAdminState = await request("/api/admin/state", { headers: userHeaders });
  assert.equal(deniedAdminState.response.status, 403);

  const deniedSkip = await request("/api/playback/skip", {
    method: "POST",
    headers: userHeaders,
    body: "{}",
  });
  assert.equal(deniedSkip.response.status, 403);

  const opened = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ allowUserAdmin: true }),
  });
  assert.equal(opened.response.status, 200);
  const openedState = await request("/api/state");
  assert.equal(openedState.body.allowUserAdmin, true);

  const adminState = await request("/api/admin/state", { headers: userHeaders });
  assert.equal(adminState.response.status, 200);
  assert.equal(adminState.body.allowUserAdmin, true);

  const childrenOn = await request("/api/room/children", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(childrenOn.response.status, 200);
  assert.equal(childrenOn.body.childrenMode, true);
  const childrenState = await request("/api/state");
  assert.equal(childrenState.body.childrenMode, true);

  const openSkip = await request("/api/playback/skip", {
    method: "POST",
    headers: userHeaders,
    body: "{}",
  });
  assert.equal(openSkip.response.status, 200);

  const userCannotToggleMaster = await request("/api/admin/settings", {
    method: "PUT",
    headers: userHeaders,
    body: JSON.stringify({ allowUserAdmin: false }),
  });
  assert.equal(userCannotToggleMaster.response.status, 200);
  const stillOpenState = await request("/api/admin/state", { headers: adminHeaders });
  assert.equal(stillOpenState.body.allowUserAdmin, true);

  const deniedSource = await request("/api/admin/source", {
    method: "PUT",
    headers: userHeaders,
    body: JSON.stringify({ code: "globalThis.lx = {};", name: "越权音源" }),
  });
  assert.equal(deniedSource.response.status, 403);

  const deniedAccount = await request("/api/admin/account", {
    method: "PUT",
    headers: userHeaders,
    body: JSON.stringify({ username: "hacker", newPassword: "12345678", currentPassword: "admin" }),
  });
  assert.equal(deniedAccount.response.status, 403);

  const closed = await request("/api/admin/settings", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ allowUserAdmin: false, childrenMode: false, allowSkip: true, allowRepeatOne: true }),
  });
  assert.equal(closed.response.status, 200);

  const closedChildren = await request("/api/room/children", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(closedChildren.response.status, 403);

  const finalState = await request("/api/state");
  assert.equal(finalState.body.allowUserAdmin, false);
  assert.equal(finalState.body.childrenMode, false);
});

test("TV 大屏页面可通过 /tv 访问且不包含交互功能", async () => {
  const response = await fetch(`${base}/tv`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const html = await response.text();
  assert.match(html, /tv\.js/);
  assert.match(html, /扫码点歌/);
  assert.ok(!html.includes("管理员登录"));
  assert.ok(!html.includes("聊天室"));
  assert.ok(!html.includes("音乐搜索"));
});

test("禁止点歌默认关闭，打开后只有管理员和播放主机能点", async () => {
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "99999999-9999-4999-8999-999999999999", nickname: "点歌限制测试" }),
  });
  assert.equal(joined.response.status, 201);
  const userHeaders = { authorization: `Bearer ${joined.body.token}` };
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const hostHeaders = { authorization: `Bearer ${(await request("/api/host/session", {
    method: "POST",
    body: JSON.stringify({ hostToken }),
  })).body.token}`, "x-host-token": hostToken };

  const item = { type: "music", id: "limit-song", title: "限制点歌测试曲", artist: "测试", sourceKey: "tx" };
  // 队列现在同曲去重，权限测试每次点不同的歌，避免 409 干扰断言
  const itemOf = (suffix) => ({ ...item, id: `limit-song-${suffix}`, title: `限制点歌测试曲 ${suffix}` });

  // 默认是「允许点歌」：普通用户点得动
  const defaultState = await request("/api/state");
  assert.equal(defaultState.body.allowEnqueue, true);
  const userBefore = await request("/api/queue", { method: "POST", headers: userHeaders, body: JSON.stringify({ item: itemOf("u1") }) });
  assert.equal(userBefore.response.status, 201);

  const banned = await request("/api/admin/settings", { method: "PUT", headers: adminHeaders, body: JSON.stringify({ banEnqueue: true }) });
  assert.equal(banned.response.status, 200);
  const bannedState = await request("/api/state");
  assert.equal(bannedState.body.allowEnqueue, false);
  const adminState = await request("/api/admin/state", { headers: adminHeaders });
  assert.equal(adminState.body.banEnqueue, true);

  const userBlocked = await request("/api/queue", { method: "POST", headers: userHeaders, body: JSON.stringify({ item: itemOf("u2") }) });
  assert.equal(userBlocked.response.status, 403);
  assert.match(userBlocked.body.error, /管理员已关闭点歌/);

  const adminAllowed = await request("/api/queue", { method: "POST", headers: adminHeaders, body: JSON.stringify({ item: itemOf("a1") }) });
  assert.equal(adminAllowed.response.status, 201);
  const hostAllowed = await request("/api/queue", { method: "POST", headers: hostHeaders, body: JSON.stringify({ item: itemOf("h1") }) });
  assert.equal(hostAllowed.response.status, 201);

  // 关回去：普通用户恢复点歌
  const restored = await request("/api/admin/settings", { method: "PUT", headers: adminHeaders, body: JSON.stringify({ banEnqueue: false }) });
  assert.equal(restored.response.status, 200);
  const userAgain = await request("/api/queue", { method: "POST", headers: userHeaders, body: JSON.stringify({ item: itemOf("u3") }) });
  assert.equal(userAgain.response.status, 201);
});

test("同一首歌不重复排队：点重了返回 409 且不入队", async () => {
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "88888888-8888-4888-8888-888888888888", nickname: "去重测试" }),
  });
  assert.equal(joined.response.status, 201);
  const headers = { authorization: `Bearer ${joined.body.token}` };
  const item = { type: "music", id: "dedupe-song", title: "去重测试曲", artist: "测试", sourceKey: "tx" };

  const first = await request("/api/queue", { method: "POST", headers, body: JSON.stringify({ item }) });
  assert.equal(first.response.status, 201);

  const second = await request("/api/queue", { method: "POST", headers, body: JSON.stringify({ item }) });
  assert.equal(second.response.status, 409);
  assert.equal(second.body.code, "queue-duplicate");
  assert.match(second.body.error, /已经有这首歌/);

  // 队列里只有一份
  const state = await request("/api/state");
  const copies = (state.body.queue || []).filter((row) => row.id === "dedupe-song").length;
  assert.equal(copies, 1);
});

test("曲库接口：收藏歌单与导入的歌单能整条持久化，影院版写入槽位都有对应路由", async () => {
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const hostHeaders = { "x-host-token": hostToken };

  // 影院版 LIBRARY_SLOTS 的三个槽位名必须和服务端路由一一对应（added 曾写错成 /api/library/added）
  const cinema = fs.readFileSync(path.resolve(import.meta.dirname, "../public/cinema.js"), "utf8");
  const slots = [...cinema.matchAll(/\[(?:FAV_PLAYLISTS_KEY|LIKED_SONGS_KEY|ADDED_PLAYLISTS_KEY)\]:\s*"([^"]+)"/g)]
    .map((match) => match[1])
    .sort();
  assert.deepEqual(slots, ["added-playlists", "fav-playlists", "liked"]);
  for (const slot of slots) {
    const cleared = await request(`/api/library/${slot}`, { method: "PUT", headers: hostHeaders, body: JSON.stringify({ items: [] }) });
    assert.equal(cleared.response.status, 200, `影院版写入槽位 ${slot} 必须有服务端路由`);
  }

  const fav = { key: "tx:pl:1", platform: "tx", platformName: "QQ音乐", name: "深夜歌单", cover: "https://x/cover.jpg", creator: "某人", trackCount: 12, description: "" };
  const favPut = await request("/api/library/fav-playlists", {
    method: "PUT",
    headers: hostHeaders,
    body: JSON.stringify({ items: [{ key: fav.key, name: fav.name, platform: fav.platform, item: fav }] }),
  });
  assert.equal(favPut.response.status, 200);
  assert.equal(favPut.body.favPlaylists.length, 1);
  assert.equal(favPut.body.favPlaylists[0].item.cover, fav.cover);

  // 整张歌单带 30 首歌，远超单曲的 4KB item 上限，不能因此被静默丢掉
  const added = {
    key: "add:test1",
    platform: "wy",
    platformName: "网易云音乐",
    name: "导入的三十首",
    cover: "",
    creator: "",
    trackCount: 30,
    description: "",
    sharedUrl: "https://music.163.com/playlist?id=1",
    songs: Array.from({ length: 30 }, (_, index) => ({ type: "music", id: `s${index}`, title: `歌曲${index}`, artist: "歌手", album: "专辑", duration: "3:30", sourceKey: "wy", sourceName: "网易云音乐", coverUrl: "" })),
  };
  const addedPut = await request("/api/library/added-playlists", {
    method: "PUT",
    headers: hostHeaders,
    body: JSON.stringify({ items: [{ key: added.key, name: added.name, platform: added.platform, item: added }] }),
  });
  assert.equal(addedPut.response.status, 200);
  assert.equal(addedPut.body.addedPlaylists.length, 1);
  assert.equal(addedPut.body.addedPlaylists[0].name, "导入的三十首");
  assert.equal(addedPut.body.addedPlaylists[0].item.songs.length, 30);

  const snapshot = await request("/api/library");
  assert.equal(snapshot.body.addedPlaylists.length, 1);
  assert.equal(snapshot.body.addedPlaylists[0].item.songs.length, 30);
});

test("SSE 曲库广播：写入曲库后订阅连接不断开，能连续收到 library 和后续 state 事件", async () => {
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const hostHeaders = { "x-host-token": hostToken };
  const hostSession = await request("/api/host/session", { method: "POST", headers: hostHeaders, body: JSON.stringify({ hostToken, clientId: "12121212-1212-4121-8121-121212121212" }) });
  assert.ok(hostSession.response.ok, "播放主机应能拿到会话");
  const authorization = { authorization: `Bearer ${hostSession.body.token}`, ...hostHeaders };

  const controller = new AbortController();
  const sseResponse = await fetch(`${base}/api/events?host=${encodeURIComponent(hostToken)}`, { signal: controller.signal });
  assert.equal(sseResponse.status, 200);
  const reader = sseResponse.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const raw = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = { event: "message", data: "" };
          for (const line of raw.split("\n")) {
            if (line.startsWith("event:")) event.event = line.slice(6).trim();
            else if (line.startsWith("data:")) event.data += line.slice(5).trim();
          }
          events.push(event);
        }
      }
    } catch {}
  })();
  const waitFor = (predicate, label, timeout = 4000) => new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;
    const timer = setInterval(() => {
      if (predicate()) { clearInterval(timer); resolve(); }
      else if (Date.now() > deadline) { clearInterval(timer); reject(new Error(`等待 SSE 事件超时：${label}`)); }
    }, 20);
  });
  const count = (name) => events.filter((event) => event.event === name).length;
  try {
    await waitFor(() => count("state") >= 1, "初始 state");
    // 修复前 broadcastLibrary 会把客户端当成 response 直接 write，抛错后从 eventClients 删除
    const firstPut = await request("/api/library/liked", { method: "PUT", headers: hostHeaders, body: JSON.stringify({ items: [] }) });
    assert.equal(firstPut.response.status, 200);
    await waitFor(() => count("library") >= 1, "第一次 library");
    const secondPut = await request("/api/library/liked", { method: "PUT", headers: hostHeaders, body: JSON.stringify({ items: [{ key: "sse-probe", item: { title: "探针", type: "music" } }] }) });
    assert.equal(secondPut.response.status, 200);
    await waitFor(() => count("library") >= 2, "第二次 library");
    assert.equal(JSON.parse(events.filter((event) => event.event === "library")[1].data).liked.length, 1);
    // 连接仍在 eventClients 里：触发一次普通广播，应继续收到 state
    const before = count("state");
    const queued = await request("/api/queue", {
      method: "POST",
      headers: authorization,
      body: JSON.stringify({ item: { type: "music", id: "sse-probe-song", title: "SSE 探针", artist: "测试", duration: "2:30", sourceKey: "wy", sourceName: "网易云音乐" } }),
    });
    assert.equal(queued.response.status, 201);
    await waitFor(() => count("state") > before, "曲库写入后的 state 广播");
    // 清理探针歌曲与收藏，避免影响其它用例
    const stateAfter = JSON.parse([...events].reverse().find((event) => event.event === "state").data);
    const probeRow = (stateAfter.queue || []).find((row) => row.songKey === "sse-probe-song" || row.id === "sse-probe-song");
    if (probeRow) await request(`/api/queue/${encodeURIComponent(probeRow.id)}`, { method: "DELETE", headers: authorization });
    await request("/api/library/liked", { method: "PUT", headers: hostHeaders, body: JSON.stringify({ items: [] }) });
  } finally {
    controller.abort();
    await pump;
  }
});

test("身份隔离：公开状态只给公开成员 ID，凭 clientId 无法顶替别人的会话", async () => {
  const victimId = "abababab-abab-4bab-8bab-abababababab";
  const joined = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: victimId, nickname: "受害者" }) });
  assert.equal(joined.response.status, 201);
  assert.match(joined.body.memberId, /^m_[a-f0-9]{32}$/);
  assert.notEqual(joined.body.memberId, victimId);
  const victimHeaders = { authorization: `Bearer ${joined.body.token}` };

  // 只凭 clientId、不带属于它的会话令牌：不能再次入房，也不能借机改昵称
  const hijack = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: victimId, nickname: "冒充者" }) });
  assert.equal(hijack.response.status, 409);
  assert.equal(hijack.body.code, "device-conflict");
  const hijackEmpty = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: victimId, nickname: "" }) });
  assert.equal(hijackEmpty.response.status, 409);

  // 本人带着令牌再入房正常，公开成员 ID 保持不变
  const proofJoin = await request("/api/join", { method: "POST", headers: victimHeaders, body: JSON.stringify({ clientId: victimId, nickname: "受害者" }) });
  assert.equal(proofJoin.response.status, 201);
  assert.equal(proofJoin.body.memberId, joined.body.memberId);
  assert.equal(proofJoin.body.nickname, "受害者");

  // 匿名和普通成员看到的都是公开成员 ID
  const anonState = await request("/api/state");
  assert.equal(anonState.body.members.find((member) => member.nickname === "受害者")?.clientId, joined.body.memberId);
  const memberState = await request("/api/state", { headers: victimHeaders });
  assert.equal(memberState.body.members.find((member) => member.nickname === "受害者")?.clientId, joined.body.memberId);

  // 主机/管理员（管理态）仍拿到原始 clientId，拉黑、管理功能不受影响
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const managerState = await request("/api/state", { headers: { "x-host-token": hostToken } });
  assert.equal(managerState.body.members.find((member) => member.nickname === "受害者")?.clientId, victimId);

  // /api/me 返回自己的公开成员 ID，未入房为 401
  const me = await request("/api/me", { headers: victimHeaders });
  assert.equal(me.body.memberId, joined.body.memberId);
  const meAnon = await request("/api/me");
  assert.equal(meAnon.response.status, 401);

  // 管理员登录后带 Bearer 令牌读 /api/state：管理态（原始 clientId + 聊天数组正常下发）
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  assert.match(adminLogin.body.memberId, /^m_[a-f0-9]{32}$/);
  const adminState = await request("/api/state", { headers: { authorization: `Bearer ${adminLogin.body.token}` } });
  assert.equal(adminState.body.members.find((member) => member.nickname === "受害者")?.clientId, victimId);
  assert.ok(Array.isArray(adminState.body.messages));
});

test("身份：会话过期后原设备可认领自己的记录，有在线会话仍拒绝，拉黑优先于设备冲突", async () => {
  const expireSessions = (id) => {
    const db = new DatabaseSync(path.join(dataDir, "yiqi-lan.sqlite"));
    try {
      db.prepare("UPDATE sessions SET last_seen = ? WHERE client_id = ?").run(Date.now() - 8 * 86400_000, id);
    } finally {
      db.close();
    }
  };
  const clientA = "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1";
  const clientB = "d2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2";
  const banA = "d3d3d3d3-d3d3-4d3d-8d3d-d3d3d3d3d3d3";

  // 正常入房，记下公开成员 ID
  const joinedA = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: clientA, nickname: "隔周回来" }) });
  assert.equal(joinedA.response.status, 201);
  assert.match(joinedA.body.memberId, /^m_[a-f0-9]{32}$/);

  // 会话过期（>7 天）：原设备带相同昵称回来，应认领原记录（公开成员 ID 不变）
  expireSessions(clientA);
  const reclaimed = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: clientA, nickname: "隔周回来" }) });
  assert.equal(reclaimed.response.status, 201);
  assert.equal(reclaimed.body.memberId, joinedA.body.memberId);
  assert.equal(reclaimed.body.nickname, "隔周回来");
  assert.match(reclaimed.body.token, /\S+/);

  // 过期后换昵称冒充：仍按设备冲突拒绝
  expireSessions(clientA);
  const renamed = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: clientA, nickname: "换名冒充" }) });
  assert.equal(renamed.response.status, 409);
  assert.equal(renamed.body.code, "device-conflict");

  // 留空昵称回来：沿用原昵称认领（服务器自动分配的 IP 昵称也走这条）
  const joinedB = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: clientB, nickname: "在线用户甲" }) });
  assert.equal(joinedB.response.status, 201);
  expireSessions(clientB);
  const reclaimedEmpty = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: clientB, nickname: "" }) });
  assert.equal(reclaimedEmpty.response.status, 201);
  assert.equal(reclaimedEmpty.body.nickname, "在线用户甲");
  assert.equal(reclaimedEmpty.body.memberId, joinedB.body.memberId);

  // 有未过期会话在用这个身份：即使昵称对得上也不能无凭证认领
  const activeJoin = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: clientB, nickname: "在线用户甲" }) });
  assert.equal(activeJoin.response.status, 409);
  assert.equal(activeJoin.body.code, "device-conflict");

  // 被拉黑的设备：会话过期后应直接 403，而不是先给 device-conflict 让客户端换新 clientId 绕过
  const joinedBan = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: banA, nickname: "拉黑测试" }) });
  assert.equal(joinedBan.response.status, 201);
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "f4f4f4f4-f4f4-4f4f-8f4f-f4f4f4f4f4f4", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };
  const banned = await request("/api/admin/ban-user", { method: "POST", headers: adminHeaders, body: JSON.stringify({ clientId: banA }) });
  assert.equal(banned.response.status, 200);
  expireSessions(banA);
  try {
    const bannedRejoin = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: banA, nickname: "拉黑测试" }) });
    assert.equal(bannedRejoin.response.status, 403);
    assert.match(bannedRejoin.body.error, /拉黑/);
    assert.equal(bannedRejoin.body.code, undefined);
    const bannedRename = await request("/api/join", { method: "POST", body: JSON.stringify({ clientId: banA, nickname: "换个名字" }) });
    assert.equal(bannedRename.response.status, 403);
    assert.match(bannedRename.body.error, /拉黑/);
  } finally {
    await request(`/api/admin/ban-user/${encodeURIComponent(banA)}`, { method: "DELETE", headers: adminHeaders });
  }
});

test("P1：批量点歌每人上限、入队字段白名单与点歌附言生效", async () => {
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };

  // 保证当前有歌在播，入队条目才会留在 queue 里方便断言
  let stateNow = await request("/api/state");
  if (!stateNow.body.playback?.current) {
    const seed = await request("/api/queue", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ item: { type: "music", id: "p1-seed-blocker", title: "占位测试曲", artist: "测试", sourceKey: "tx" } }),
    });
    assert.equal(seed.response.status, 201);
    stateNow = await request("/api/state");
  }
  assert.ok(stateNow.body.playback?.current, "需要一个正在播放的占位歌曲");

  try {
    // —— 每人排队上限 2：普通用户 bulk 4 首只进 2 首，后续请求 429 ——
    const setLimit = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ queuePerUserLimit: 2 }),
    });
    assert.equal(setLimit.response.status, 200);
    const adminStateAfterLimit = await request("/api/admin/state", { headers: adminHeaders });
    assert.equal(adminStateAfterLimit.body.queuePerUserLimit, 2);

    const joinedLimit = await request("/api/join", {
      method: "POST",
      body: JSON.stringify({ clientId: "e2e2e2e2-e2e2-4e2e-8e2e-e2e2e2e2e2e2", nickname: "上限测试" }),
    });
    assert.equal(joinedLimit.response.status, 201);
    const limitHeaders = { authorization: `Bearer ${joinedLimit.body.token}` };
    const bulkItems = Array.from({ length: 4 }, (_, index) => ({
      type: "music", id: `qlimit-probe-${index + 1}`, title: `上限探针 ${index + 1}`, artist: "测试", sourceKey: "tx",
    }));
    const bulkLimited = await request("/api/queue/bulk", {
      method: "POST",
      headers: limitHeaders,
      body: JSON.stringify({ items: bulkItems }),
    });
    assert.equal(bulkLimited.response.status, 201);
    assert.equal(bulkLimited.body.added, 2);
    assert.equal(bulkLimited.body.skipped, 2);
    assert.equal(bulkLimited.body.limitHit, true);
    const queuedAfterBulk = (await request("/api/state")).body.queue.filter((row) => String(row.id).startsWith("qlimit-probe-"));
    assert.equal(queuedAfterBulk.length, 2);

    const bulkAgain = await request("/api/queue/bulk", {
      method: "POST",
      headers: limitHeaders,
      body: JSON.stringify({ items: [{ type: "music", id: "qlimit-probe-5", title: "上限探针 5", artist: "测试", sourceKey: "tx" }] }),
    });
    assert.equal(bulkAgain.response.status, 429);
    assert.equal(bulkAgain.body.code, "queue-limit");
    assert.equal(bulkAgain.body.pending, 2);
    assert.equal(bulkAgain.body.limit, 2);
    assert.match(bulkAgain.body.error, /你已经有 2 首在排队了/);

    const singleLimited = await request("/api/queue", {
      method: "POST",
      headers: limitHeaders,
      body: JSON.stringify({ item: { type: "music", id: "qlimit-probe-6", title: "上限探针 6", artist: "测试", sourceKey: "tx" } }),
    });
    assert.equal(singleLimited.response.status, 429);
    assert.equal(singleLimited.body.code, "queue-limit");

    // 管理员（特权端）不受上限约束
    const adminBulk = await request("/api/queue/bulk", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ items: [1, 2, 3].map((n) => ({ type: "music", id: `qlimit-admin-${n}`, title: `上限管理端 ${n}`, artist: "测试", sourceKey: "tx" })) }),
    });
    assert.equal(adminBulk.response.status, 201);
    assert.equal(adminBulk.body.added, 3);
    assert.equal(adminBulk.body.limitHit, false);

    // 恢复默认上限 5，再验证字段白名单与点歌附言（白名单用户的 5 首探针刚好在上限内）
    const restoredLimit = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ queuePerUserLimit: 5 }),
    });
    assert.equal(restoredLimit.response.status, 200);

    // —— 字段白名单：未知字段与嵌套对象不进库；audioUrl 协议仍要校验 ——
    const joinedClean = await request("/api/join", {
      method: "POST",
      body: JSON.stringify({ clientId: "e3e3e3e3-e3e3-4e3e-8e3e-e3e3e3e3e3e3", nickname: "白名单测试" }),
    });
    assert.equal(joinedClean.response.status, 201);
    const cleanHeaders = { authorization: `Bearer ${joinedClean.body.token}` };
    const richItem = await request("/api/queue", {
      method: "POST",
      headers: cleanHeaders,
      body: JSON.stringify({
        item: {
          type: "music", id: "sanitize-probe", title: "白名单探针", artist: "测试", sourceKey: "tx", sourceName: "QQ音乐",
          evilField: "<script>alert(1)</script>", nested: { hack: true }, isAdmin: true,
        },
      }),
    });
    assert.equal(richItem.response.status, 201);
    const sanitizeRow = (await request("/api/state")).body.queue.find((row) => row.id === "sanitize-probe");
    assert.ok(sanitizeRow, "白名单探针应已入队");
    assert.equal(sanitizeRow.title, "白名单探针");
    assert.equal(sanitizeRow.sourceName, "QQ音乐");
    assert.equal(sanitizeRow.evilField, undefined);
    assert.equal(sanitizeRow.nested, undefined);
    assert.equal(sanitizeRow.isAdmin, undefined);

    const badUrl = await request("/api/queue", {
      method: "POST",
      headers: cleanHeaders,
      body: JSON.stringify({ item: { type: "music", id: "sanitize-bad-url", title: "坏地址", artist: "测试", sourceKey: "tx", audioUrl: "javascript:alert(1)" } }),
    });
    assert.equal(badUrl.response.status, 400);
    assert.match(badUrl.body.error, /播放地址/);

    const missingTitle = await request("/api/queue", {
      method: "POST",
      headers: cleanHeaders,
      body: JSON.stringify({ item: { type: "music", id: "sanitize-no-title", artist: "测试", sourceKey: "tx" } }),
    });
    assert.equal(missingTitle.response.status, 400);

    // —— 点歌附言：单人/批量入队都带 note，控制字符折叠，按码点截断 40 字 ——
    const joinedNote = await request("/api/join", {
      method: "POST",
      body: JSON.stringify({ clientId: "e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4", nickname: "附言测试" }),
    });
    assert.equal(joinedNote.response.status, 201);
    const noteHeaders = { authorization: `Bearer ${joinedNote.body.token}` };

    const singleNote = await request("/api/queue", {
      method: "POST",
      headers: noteHeaders,
      body: JSON.stringify({
        item: { type: "music", id: "note-single-1", title: "附言单曲", artist: "测试", sourceKey: "tx" },
        note: "  晚安\n\n大家\t好  ",
      }),
    });
    assert.equal(singleNote.response.status, 201);
    const longNoteText = "字".repeat(50);
    const longNote = await request("/api/queue", {
      method: "POST",
      headers: noteHeaders,
      body: JSON.stringify({
        item: { type: "music", id: "note-long-1", title: "附言长文", artist: "测试", sourceKey: "tx" },
        note: longNoteText,
      }),
    });
    assert.equal(longNote.response.status, 201);
    const nonStringNote = await request("/api/queue", {
      method: "POST",
      headers: noteHeaders,
      body: JSON.stringify({
        item: { type: "music", id: "note-obj-1", title: "附言对象", artist: "测试", sourceKey: "tx" },
        note: { text: "不是字符串" },
      }),
    });
    assert.equal(nonStringNote.response.status, 201);
    const bulkNote = await request("/api/queue/bulk", {
      method: "POST",
      headers: noteHeaders,
      body: JSON.stringify({
        items: [1, 2].map((n) => ({ type: "music", id: `note-bulk-${n}`, title: `附言批量 ${n}`, artist: "测试", sourceKey: "tx" })),
        note: "一起听真好",
      }),
    });
    assert.equal(bulkNote.response.status, 201);

    const queueRows = (await request("/api/state")).body.queue;
    const rowOf = (id) => queueRows.find((row) => row.id === id);
    assert.equal(rowOf("note-single-1")?.note, "晚安 大家 好");
    assert.equal(rowOf("note-long-1")?.note, longNoteText.slice(0, 40));
    assert.equal([...(rowOf("note-long-1")?.note || "")].length, 40);
    assert.equal(rowOf("note-obj-1")?.note, "");
    assert.equal(rowOf("note-bulk-1")?.note, "一起听真好");
    assert.equal(rowOf("note-bulk-2")?.note, "一起听真好");
  } finally {
    // 清理本次探针歌曲与设置，避免影响其它用例
    const cleanupState = await request("/api/state");
    for (const row of cleanupState.body.queue || []) {
      if (/^(qlimit-|sanitize-|note-)/.test(String(row.id || ""))) {
        await request(`/api/queue/${encodeURIComponent(row.queueId ?? row.id)}`, { method: "DELETE", headers: adminHeaders });
      }
    }
    await request("/api/admin/settings", { method: "PUT", headers: adminHeaders, body: JSON.stringify({ queuePerUserLimit: 5 }) });
  }
});

test("P1：远程音量/播放模式开关、缺省音源 404 与网易 Cookie 权限隔离", async () => {
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const hostHeaders = { "x-host-token": hostToken };
  const hostSession = await request("/api/host/session", {
    method: "POST",
    headers: hostHeaders,
    body: JSON.stringify({ hostToken, clientId: "f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3" }),
  });
  assert.ok(hostSession.response.ok, "播放主机应能拿到会话");
  const hostAuthHeaders = { ...hostHeaders, authorization: `Bearer ${hostSession.body.token}` };

  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", nickname: "权限测试用户" }),
  });
  assert.equal(joined.response.status, 201);
  const userHeaders = { authorization: `Bearer ${joined.body.token}` };

  // —— 音源读取只给播放主机（前面用例已导入过音源，空音源 404 见下一个独立用例）——
  const sourceForbidden = await request("/api/host/source");
  assert.equal(sourceForbidden.response.status, 403);
  const sourceForHost = await request("/api/host/source", { headers: hostHeaders });
  assert.equal(sourceForHost.response.status, 200);
  assert.ok(String(sourceForHost.body.code || "").length > 0);

  const before = await request("/api/state");
  const originalVolume = Number(before.body.volume);
  const originalMode = before.body.playMode;
  const adminBefore = await request("/api/admin/state", { headers: adminHeaders });
  const originalAllowUserAdmin = Boolean(adminBefore.body.allowUserAdmin);
  const originalNeteaseCookie = adminBefore.body.neteaseCookie || "";

  try {
    // —— 关掉远程音量 / 普通用户切播放模式：普通用户 403，管理员与主机仍可操作 ——
    const closed = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ allowRemoteVolume: false, allowPlayMode: false }),
    });
    assert.equal(closed.response.status, 200);
    const closedState = await request("/api/state");
    assert.equal(closedState.body.allowRemoteVolume, false);
    assert.equal(closedState.body.allowPlayMode, false);

    const deniedVolume = await request("/api/playback/volume", {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({ volume: 30 }),
    });
    assert.equal(deniedVolume.response.status, 403);
    assert.match(deniedVolume.body.error, /远程调节音量/);

    const deniedMode = await request("/api/playback/mode", {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({ mode: "shuffle" }),
    });
    assert.equal(deniedMode.response.status, 403);
    assert.match(deniedMode.body.error, /切换播放模式/);

    const adminVolume = await request("/api/playback/volume", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ volume: originalVolume }),
    });
    assert.equal(adminVolume.response.status, 200);
    const hostMode = await request("/api/playback/mode", {
      method: "POST",
      headers: hostAuthHeaders,
      body: JSON.stringify({ mode: originalMode || "order" }),
    });
    assert.equal(hostMode.response.status, 200);

    const reopened = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ allowRemoteVolume: true, allowPlayMode: true }),
    });
    assert.equal(reopened.response.status, 200);
    const userModeAgain = await request("/api/playback/mode", {
      method: "POST",
      headers: userHeaders,
      body: JSON.stringify({ mode: originalMode || "order" }),
    });
    assert.equal(userModeAgain.response.status, 200);

    // —— allowUserAdmin 打开后，普通用户管理员可以进控制室，但碰不到网易 Cookie ——
    const opened = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ allowUserAdmin: true, neteaseCookie: "MUSIC_U=server-secret-token" }),
    });
    assert.equal(opened.response.status, 200);

    const adminSensitive = await request("/api/admin/state", { headers: adminHeaders });
    assert.equal(adminSensitive.body.role, "admin");
    assert.equal(adminSensitive.body.neteaseCookie, "MUSIC_U=server-secret-token");
    assert.equal(adminSensitive.body.neteaseConfigured, true);

    const userAdminState = await request("/api/admin/state", { headers: userHeaders });
    assert.equal(userAdminState.response.status, 200);
    assert.equal(userAdminState.body.role, "user");
    assert.equal(userAdminState.body.neteaseCookie, "");
    assert.equal(userAdminState.body.neteaseConfigured, true);

    const userWriteCookie = await request("/api/admin/settings", {
      method: "PUT",
      headers: userHeaders,
      body: JSON.stringify({ neteaseCookie: "MUSIC_U=user-overwrite-attempt" }),
    });
    assert.equal(userWriteCookie.response.status, 200);
    const stillSecret = await request("/api/admin/state", { headers: adminHeaders });
    assert.equal(stillSecret.body.neteaseCookie, "MUSIC_U=server-secret-token");
  } finally {
    await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        allowRemoteVolume: true,
        allowPlayMode: true,
        allowUserAdmin: originalAllowUserAdmin,
        neteaseCookie: originalNeteaseCookie,
      }),
    });
  }
});

test("P1：未导入音源时 /api/host/source 返回 404 no-source，而不是 200 + 空 code", async () => {
  const freshPort = 31948;
  const freshBase = `http://127.0.0.1:${freshPort}`;
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), "yiqi-lan-nosource-"));
  const child = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
    cwd: path.resolve(import.meta.dirname, "../.."),
    env: {
      ...process.env,
      YIQI_LAN_BIND: "127.0.0.1",
      YIQI_LAN_PORT: String(freshPort),
      YIQI_LAN_DATA_DIR: freshDir,
      YIQI_DISABLE_AUTO_POPULAR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        const response = await fetch(`${freshBase}/api/state`);
        if (response.ok) { ready = true; break; }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, "独立测试服务应能启动");
    const hostToken = fs.readFileSync(path.join(freshDir, "host-token.txt"), "utf8").trim();
    const noSource = await fetch(`${freshBase}/api/host/source`, { headers: { "x-host-token": hostToken } });
    assert.equal(noSource.status, 404);
    const body = await noSource.json();
    assert.equal(body.code, "no-source");
    assert.match(body.error, /还没有导入音源/);
    const forbidden = await fetch(`${freshBase}/api/host/source`);
    assert.equal(forbidden.status, 403);
  } finally {
    if (!child.killed) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        fs.rmSync(freshDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
});

test("新功能：自动播放来源可选热门/红心/自建歌单，歌单删除后自动回退；曲库快照对手机可见", async () => {
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const hostHeaders = { "x-host-token": hostToken };

  const before = await request("/api/admin/state", { headers: adminHeaders });
  assert.equal(before.body.autoPlay.autoPlaySource, "hot");
  assert.ok(Array.isArray(before.body.autoPlayPlaylists));
  assert.equal(typeof before.body.autoPlayLikedCount, "number");

  const created = await request("/api/library/lists", {
    method: "POST",
    headers: hostHeaders,
    body: JSON.stringify({ name: "自动播放测试歌单" }),
  });
  assert.equal(created.response.status, 200);
  assert.ok(created.body.id);
  const listId = created.body.id;
  const listSource = `list:${listId}`;

  try {
    const addedSongs = await request(`/api/library/lists/${listId}/songs`, {
      method: "POST",
      headers: hostHeaders,
      body: JSON.stringify({
        items: [
          { key: "auto-list-1", item: { type: "music", id: "auto-list-1", title: "歌单一号", artist: "测试歌手", sourceKey: "wy" } },
          { key: "auto-list-2", item: { type: "music", id: "auto-list-2", title: "歌单二号", artist: "测试歌手", sourceKey: "tx" } },
        ],
      }),
    });
    assert.equal(addedSongs.response.status, 200);
    assert.equal(addedSongs.body.added, 2);

    // 匿名 / 手机端读同一份曲库快照就能看到主机建的自建歌单（共享歌单 tab 的数据源）
    const sharedSnapshot = await request("/api/library");
    const sharedList = sharedSnapshot.body.lists.find((list) => list.id === listId);
    assert.ok(sharedList, "曲库快照应包含自建歌单");
    assert.equal(sharedList.name, "自动播放测试歌单");
    assert.equal(sharedList.songs.length, 2);
    assert.equal(sharedList.songs[0].item.title, "歌单一号");

    const setList = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ autoPlaySource: listSource }),
    });
    assert.equal(setList.response.status, 200);
    assert.equal(setList.body.autoPlay.autoPlaySource, listSource);
    const withList = await request("/api/admin/state", { headers: adminHeaders });
    assert.equal(withList.body.autoPlay.autoPlaySource, listSource);
    const playlistEntry = withList.body.autoPlayPlaylists.find((list) => list.id === listId);
    assert.ok(playlistEntry, "控制室下拉要有自建歌单可选");
    assert.equal(playlistEntry.name, "自动播放测试歌单");
    assert.equal(playlistEntry.count, 2);

    const setLiked = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ autoPlaySource: "liked" }),
    });
    assert.equal(setLiked.response.status, 200);
    assert.equal(setLiked.body.autoPlay.autoPlaySource, "liked");

    const missingList = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ autoPlaySource: "list:not-a-real-list-id-1234" }),
    });
    assert.equal(missingList.response.status, 400);
    assert.match(missingList.body.error, /自建歌单不存在/);
    const afterRejected = await request("/api/admin/state", { headers: adminHeaders });
    assert.equal(afterRejected.body.autoPlay.autoPlaySource, "liked", "非法来源不能覆盖原设置");

    const unknownSource = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ autoPlaySource: "something-else" }),
    });
    assert.equal(unknownSource.response.status, 200);
    assert.equal(unknownSource.body.autoPlay.autoPlaySource, "hot");

    // 选中歌单后把歌单删掉：自动回退热门，不报错、不卡在失效来源
    const setListAgain = await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ autoPlaySource: listSource }),
    });
    assert.equal(setListAgain.response.status, 200);
    assert.equal(setListAgain.body.autoPlay.autoPlaySource, listSource);
    const deletedList = await request(`/api/library/lists/${listId}`, { method: "DELETE", headers: hostHeaders });
    assert.equal(deletedList.response.status, 200);
    const afterDelete = await request("/api/admin/state", { headers: adminHeaders });
    assert.equal(afterDelete.body.autoPlay.autoPlaySource, "hot");
    assert.ok(!afterDelete.body.autoPlayPlaylists.some((list) => list.id === listId));
  } finally {
    await request(`/api/library/lists/${listId}`, { method: "DELETE", headers: hostHeaders });
    await request("/api/admin/settings", {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ autoPlaySource: "hot" }),
    });
  }
});


test("播放状态心跳：纯位置漂移不触发全量 SSE 广播，状态切换仍然立即广播", async () => {
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const hostHeaders = { "x-host-token": hostToken };
  const controller = new AbortController();
  const sseResponse = await fetch(`${base}/api/events?host=${encodeURIComponent(hostToken)}`, { signal: controller.signal });
  assert.equal(sseResponse.status, 200);
  const reader = sseResponse.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const raw = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = { event: "message", data: "" };
          for (const line of raw.split("\n")) {
            if (line.startsWith("event:")) event.event = line.slice(6).trim();
            else if (line.startsWith("data:")) event.data += line.slice(5).trim();
          }
          events.push(event);
        }
      }
    } catch {}
  })();
  const waitFor = (predicate, label, timeout = 4000) => new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;
    const timer = setInterval(() => {
      if (predicate()) { clearInterval(timer); resolve(); }
      else if (Date.now() > deadline) { clearInterval(timer); reject(new Error(`等待 SSE 事件超时：${label}`)); }
    }, 20);
  });
  const stateCount = () => events.filter((event) => event.event === "state").length;
  try {
    await waitFor(() => stateCount() >= 1, "初始 state");
    const postStatus = (body) => request("/api/playback/status", {
      method: "POST",
      headers: hostHeaders,
      body: JSON.stringify(body),
    });

    // 先切到 paused：状态变化必须立刻广播
    let before = stateCount();
    assert.equal((await postStatus({ status: "paused", position: 0, duration: 0 })).response.status, 200);
    await waitFor(() => stateCount() > before, "paused 广播");

    // 再切到 playing：同样必须立刻广播
    before = stateCount();
    const now = Date.now();
    assert.equal((await postStatus({ status: "playing", startedAt: now - 1000, position: 1, duration: 180 })).response.status, 200);
    await waitFor(() => stateCount() > before, "playing 广播");

    // 紧随其后的纯心跳：状态/时长没变、位置只跟着时间线走 → 不该再广播
    before = stateCount();
    assert.equal((await postStatus({ status: "playing", startedAt: Date.now() - 1500, position: 1.5, duration: 180 })).response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(stateCount(), before, "纯心跳不应触发全量 SSE 广播");

    // 暂停仍然即时广播，且把状态留在 paused 免得影响后续测试
    before = stateCount();
    assert.equal((await postStatus({ status: "paused", position: 2, duration: 180 })).response.status, 200);
    await waitFor(() => stateCount() > before, "再次 paused 广播");
  } finally {
    controller.abort();
    await pump;
  }
});

test("一键清空队列：播放主机/管理员可清空，普通访客 403，不影响正在播放", async () => {
  const hostToken = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
  const hostHeaders = { "x-host-token": hostToken };
  const hostSession = await request("/api/host/session", {
    method: "POST",
    headers: hostHeaders,
    body: JSON.stringify({ hostToken, clientId: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1" }),
  });
  assert.equal(hostSession.response.status, 200);
  const hostAuth = { ...hostHeaders, authorization: `Bearer ${hostSession.body.token}` };
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3", nickname: "清空队列测试用户" }),
  });
  assert.equal(joined.response.status, 201);
  const userHeaders = { authorization: `Bearer ${joined.body.token}` };

  const clearItem = (suffix) => ({
    type: "music", id: `clear-queue-${suffix}`, title: `清空队列测试曲 ${suffix}`, artist: "测试", sourceKey: "tx",
  });

  // 先由主机清空一次，给本用例一个干净起点（同时覆盖空队列清空返回 cleared: 0）
  const cleanStart = await request("/api/queue", { method: "DELETE", headers: hostAuth });
  assert.equal(cleanStart.response.status, 200);
  assert.equal(cleanStart.body.ok, true);
  const startState = await request("/api/state");
  assert.equal(startState.body.queue.length, 0);
  assert.equal((await request("/api/queue", { method: "DELETE", headers: hostAuth })).body.cleared, 0);

  // 普通用户点一首，确保没有任何待播也能区分「清别人点的歌」的权限
  const userQueued = await request("/api/queue", { method: "POST", headers: userHeaders, body: JSON.stringify({ item: clearItem("u1") }) });
  assert.equal(userQueued.response.status, 201);
  const adminQueued = await request("/api/queue", { method: "POST", headers: adminHeaders, body: JSON.stringify({ item: clearItem("a1") }) });
  assert.equal(adminQueued.response.status, 201);
  const hostQueued = await request("/api/queue", { method: "POST", headers: hostAuth, body: JSON.stringify({ item: clearItem("h1") }) });
  assert.equal(hostQueued.response.status, 201);
  const before = await request("/api/state");
  assert.equal(before.body.queue.length, 3);
  const playbackBefore = { title: before.body.playback.current?.title || null, playbackId: before.body.playback.playbackId };

  // 普通访客（哪怕队列里有自己点的歌）不能一键清空
  const denied = await request("/api/queue", { method: "DELETE", headers: userHeaders });
  assert.equal(denied.response.status, 403);
  assert.match(denied.body.error, /只有管理员或播放主机/);
  assert.equal((await request("/api/state")).body.queue.length, 3);

  // 播放主机清空：整队清空、返回最新 state、正在播放不受影响
  const clearedByHost = await request("/api/queue", { method: "DELETE", headers: hostAuth });
  assert.equal(clearedByHost.response.status, 200);
  assert.equal(clearedByHost.body.cleared, 3);
  assert.equal(clearedByHost.body.state.queue.length, 0);
  assert.equal(clearedByHost.body.state.playback.playbackId, playbackBefore.playbackId);
  assert.equal(clearedByHost.body.state.playback.current?.title || null, playbackBefore.title);
  assert.equal((await request("/api/state")).body.queue.length, 0);

  // 管理员也能清空
  assert.equal((await request("/api/queue", { method: "POST", headers: userHeaders, body: JSON.stringify({ item: clearItem("u2") }) })).response.status, 201);
  const clearedByAdmin = await request("/api/queue", { method: "DELETE", headers: adminHeaders });
  assert.equal(clearedByAdmin.response.status, 200);
  assert.equal(clearedByAdmin.body.cleared, 1);
  assert.equal((await request("/api/state")).body.queue.length, 0);
});

test("音频缓存：默认 10GB（10240MB），管理端可调并限幅在 0–20480MB", async () => {
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };
  const initial = await request("/api/admin/state", { headers: adminHeaders });
  assert.equal(initial.response.status, 200);
  assert.equal(initial.body.audioCache.mb, 10240);
  assert.equal(initial.body.audioCache.capText, "10.00 GB");

  const setCache = (audioCacheMb) => request("/api/admin/settings", {
    method: "PUT", headers: adminHeaders, body: JSON.stringify({ audioCacheMb }),
  });
  const readMb = async () => (await request("/api/admin/state", { headers: adminHeaders })).body.audioCache.mb;
  try {
    assert.equal((await setCache(20480)).response.status, 200);
    assert.equal(await readMb(), 20480);
    assert.equal((await setCache(999999)).response.status, 200);
    assert.equal(await readMb(), 20480);
    assert.equal((await setCache(512)).response.status, 200);
    assert.equal(await readMb(), 512);
    assert.equal((await setCache(-1)).response.status, 200);
    assert.equal(await readMb(), 0);
  } finally {
    await setCache(10240);
  }
  assert.equal(await readMb(), 10240);
});

test("音频缓存：老库显式存着旧默认值 512 时启动一次性迁移到 10240，之后管理员改回 512 不再覆盖", async () => {
  const altDir = fs.mkdtempSync(path.join(os.tmpdir(), "yiqi-lan-migrate-test-"));
  const altPort = 31948;
  const altBase = `http://127.0.0.1:${altPort}`;
  const seedDb = new DatabaseSync(path.join(altDir, "yiqi-lan.sqlite"));
  seedDb.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  seedDb.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("audio_cache_mb", "512");
  seedDb.close();
  const spawnAlt = () => spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
    cwd: path.resolve(import.meta.dirname, "../.."),
    env: { ...process.env, YIQI_LAN_BIND: "127.0.0.1", YIQI_LAN_PORT: String(altPort), YIQI_LAN_DATA_DIR: altDir, YIQI_DISABLE_AUTO_POPULAR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const waitUp = async () => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try { if ((await fetch(`${altBase}/api/state`)).ok) return; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("迁移测试服务没有启动");
  };
  const stopChild = async (child) => {
    if (!child || child.killed) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
  };
  const readMigrated = async () => {
    const login = await (await fetch(`${altBase}/api/admin/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "d2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2", username: "admin", password: "admin" }),
    })).json();
    const state = await (await fetch(`${altBase}/api/admin/state`, { headers: { authorization: `Bearer ${login.token}` } })).json();
    return state.audioCache?.mb;
  };
  let child = spawnAlt();
  try {
    await waitUp();
    assert.equal(await readMigrated(), 10240, "旧默认值 512 应在启动时迁移成 10240");
    // 管理员主动改回 512 → 重启后保持不变（一次性迁移不反复覆盖）
    const login = await (await fetch(`${altBase}/api/admin/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "d3d3d3d3-d3d3-4d3d-8d3d-d3d3d3d3d3d3", username: "admin", password: "admin" }),
    })).json();
    assert.equal((await fetch(`${altBase}/api/admin/settings`, {
      method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${login.token}` },
      body: JSON.stringify({ audioCacheMb: 512 }),
    })).status, 200);
    await stopChild(child);
    child = spawnAlt();
    await waitUp();
    assert.equal(await readMigrated(), 512, "管理员手动设置的 512 重启后不应被再次迁移");
  } finally {
    await stopChild(child);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try { fs.rmSync(altDir, { recursive: true, force: true }); break; } catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
    }
  }
});

test("r79：自定义歌词扩展字段（译文/逐字轨/来源）与删除后回退音源", async () => {
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "a7a7a7a7-a7a7-4a7a-8a7a-a7a7a7a7a7a7", nickname: "歌词测试" }),
  });
  assert.equal(joined.response.status, 201);
  const userHeaders = { authorization: `Bearer ${joined.body.token}` };
  const item = { type: "music", id: "custom-lyric-1", title: "自定义歌词测试歌", artist: "测试歌手", sourceKey: "local", sourceName: "本地音乐" };

  // 未登录不能上传 / 删除
  const unauth = await request("/api/lyrics/custom", { method: "POST", body: JSON.stringify({ item, lyric: "[00:01.00]词" }) });
  assert.equal(unauth.response.status, 401);
  assert.equal((await request("/api/lyrics/custom", { method: "DELETE", body: JSON.stringify({ item }) })).response.status, 401);

  // 没时间轴 / 空内容 → 400
  assert.equal((await request("/api/lyrics/custom", { method: "POST", headers: userHeaders, body: JSON.stringify({ item, lyric: "纯文本没有时间轴" }) })).response.status, 400);
  assert.equal((await request("/api/lyrics/custom", { method: "POST", headers: userHeaders, body: JSON.stringify({ item, lyric: "   " }) })).response.status, 400);

  // 搜索结果里挑的那份：带译文 / 逐字轨 / 来源说明
  const lyric = "[00:01.00]第一句歌词\n[00:05.50]第二句歌词";
  const tlyric = "[00:01.00]line one\n[00:05.50]line two";
  const yrc = "[1000,2000](1000,500,0)第(1500,500,0)一(2000,500,0)句";
  const ytlrc = "[1000,2000](1000,500,0)line(1500,500,0) one";
  const saved = await request("/api/lyrics/custom", {
    method: "POST",
    headers: userHeaders,
    body: JSON.stringify({ item, lyric, tlyric, yrc, ytlrc, kind: "search", origin: "  网易云音乐 ·  同名版 - 别的歌手  " }),
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(saved.body.custom, true);
  assert.equal(saved.body.customKind, "search");
  assert.equal(saved.body.customOrigin, "网易云音乐 · 同名版 - 别的歌手");
  assert.equal(saved.body.customUploader, "歌词测试");
  assert.ok(saved.body.customUpdatedAt > 0);

  // /api/lyrics 返回自定义歌词及来源字段（前端据此显示「删除歌词」）
  const fetched = await request("/api/lyrics", { method: "POST", body: JSON.stringify({ item }) });
  assert.equal(fetched.response.status, 200);
  assert.equal(fetched.body.lyric, lyric);
  assert.equal(fetched.body.tlyric, tlyric);
  assert.equal(fetched.body.yrc, yrc);
  assert.equal(fetched.body.ytlrc, ytlrc);
  assert.equal(fetched.body.custom, true);
  assert.equal(fetched.body.customKind, "search");
  assert.equal(fetched.body.customOrigin, "网易云音乐 · 同名版 - 别的歌手");
  assert.equal(fetched.body.customUploader, "歌词测试");
  assert.equal(fetched.body.customUpdatedAt, saved.body.customUpdatedAt);

  // 追问 forceSearch 也不能把用户选的那份顶掉
  const forced = await request("/api/lyrics", { method: "POST", body: JSON.stringify({ item, forceSearch: true }) });
  assert.equal(forced.body.lyric, lyric);
  assert.equal(forced.body.custom, true);

  // 超大译文被拒，且不破坏已存的歌词
  const tooBig = await request("/api/lyrics/custom", { method: "POST", headers: userHeaders, body: JSON.stringify({ item, lyric, tlyric: "x".repeat(300_001) }) });
  assert.equal(tooBig.response.status, 413);
  assert.equal((await request("/api/lyrics", { method: "POST", body: JSON.stringify({ item }) })).body.tlyric, tlyric);

  // 手动上传（kind 缺省 upload）覆盖：没带的译文/逐字轨清空，不再残留上一份
  const uploaded = await request("/api/lyrics/custom", { method: "POST", headers: userHeaders, body: JSON.stringify({ item, lyric: "[00:02.00]手动上传的词" }) });
  assert.equal(uploaded.response.status, 200);
  assert.equal(uploaded.body.customKind, "upload");
  assert.equal(uploaded.body.customOrigin, "");
  const afterUpload = await request("/api/lyrics", { method: "POST", body: JSON.stringify({ item }) });
  assert.equal(afterUpload.body.lyric, "[00:02.00]手动上传的词");
  assert.equal(afterUpload.body.tlyric, "");
  assert.equal(afterUpload.body.yrc, "");
  assert.equal(afterUpload.body.ytlrc, "");

  // 删除歌词 → 回到音源自带的歌词（这里用 local 音源：没有自带歌词，custom:false 且为空）
  const deleted = await request("/api/lyrics/custom", { method: "DELETE", headers: userHeaders, body: JSON.stringify({ item }) });
  assert.equal(deleted.response.status, 200);
  assert.equal(deleted.body.ok, true);
  const afterDelete = await request("/api/lyrics", { method: "POST", body: JSON.stringify({ item }) });
  assert.equal(afterDelete.response.status, 200);
  assert.equal(afterDelete.body.lyric, "");
  assert.equal(afterDelete.body.custom, false);
  assert.equal(afterDelete.body.customKind, "");
  assert.equal(afterDelete.body.customOrigin, "");
});

test("r79：歌词搜索接口参数校验（缺歌名 / 非音乐条目直接 400，无需登录）", async () => {
  assert.equal((await request("/api/lyrics/search", { method: "POST", body: JSON.stringify({}) })).response.status, 400);
  const noTitle = await request("/api/lyrics/search", { method: "POST", body: JSON.stringify({ item: { type: "music", title: "  " } }) });
  assert.equal(noTitle.response.status, 400);
  assert.match(noTitle.body.error, /缺少歌曲信息/);
  const video = await request("/api/lyrics/search", { method: "POST", body: JSON.stringify({ item: { type: "video", title: "某视频" } }) });
  assert.equal(video.response.status, 400);
});

test("r79：自定义默认专辑封面：仅管理员可传、魔数校验、公开地址与无封面兜底、删除恢复内置", async () => {
  const adminLogin = await request("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ clientId: "b7b7b7b7-b7b7-4b7b-8b7b-b7b7b7b7b7b7", username: "admin", password: "admin" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminHeaders = { authorization: `Bearer ${adminLogin.body.token}` };
  const joined = await request("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId: "c7c7c7c7-c7c7-4c7c-8c7c-c7c7c7c7c7c7", nickname: "封面测试" }),
  });
  assert.equal(joined.response.status, 201);
  const userHeaders = { authorization: `Bearer ${joined.body.token}` };

  // 初始：没有自定义默认封面；/api/cover/by-song 找不到封面时也不能兜底 → 404
  assert.equal((await request("/api/state")).body.defaultCoverUrl, "");
  assert.equal((await request("/api/admin/state", { headers: adminHeaders })).body.defaultCoverUrl, "");
  assert.equal((await request("/api/cover/by-song?source=zz&id=no-such-1")).response.status, 404);

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake-png-payload")]);
  const uploadCover = (headers, body, fileName = "我的默认封面.png") => request("/api/admin/default-cover", {
    method: "POST",
    headers: { ...headers, "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(fileName) },
    body,
  });

  // 普通用户 / 未登录不能传、不能删
  assert.equal((await uploadCover(userHeaders, png)).response.status, 403);
  assert.equal((await uploadCover({}, png)).response.status, 401);
  assert.equal((await request("/api/admin/default-cover", { method: "DELETE", headers: userHeaders })).response.status, 403);

  // 扩展名不支持 / 伪装成 png 的非图片 → 400，且不留下文件
  const badExt = await uploadCover(adminHeaders, png, "封面.bmp");
  assert.equal(badExt.response.status, 400);
  assert.match(badExt.body.error, /只支持/);
  const fake = await uploadCover(adminHeaders, Buffer.from("this is not an image at all"));
  assert.equal(fake.response.status, 400);
  assert.match(fake.body.error, /不是有效的图片/);
  assert.equal((await request("/api/state")).body.defaultCoverUrl, "");

  // 管理员上传 PNG → 公开状态 / 管理端状态都能看到
  const saved = await uploadCover(adminHeaders, png);
  assert.equal(saved.response.status, 200);
  assert.equal(saved.body.ok, true);
  assert.match(saved.body.defaultCoverUrl, /^\/api\/default-cover\/default-cover\.png\?v=\d+$/);
  assert.equal((await request("/api/state")).body.defaultCoverUrl, saved.body.defaultCoverUrl);
  const admin = await request("/api/admin/state", { headers: adminHeaders });
  assert.equal(admin.body.defaultCoverUrl, saved.body.defaultCoverUrl);
  assert.equal(admin.body.defaultCoverSize, png.length);

  const served = await fetch(`${base}${saved.body.defaultCoverUrl}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);

  // 歌曲拿不到封面时 /api/cover/by-song 回落成自定义默认封面（x-default-cover 标记）
  const fallback = await fetch(`${base}/api/cover/by-song?source=zz&id=no-such-1`);
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers.get("x-default-cover"), "1");
  assert.equal(fallback.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await fallback.arrayBuffer()), png);

  // 换成 JPG（.jpeg 原名）：按真实扩展名落盘成 .jpg，旧的 .png 被清掉
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fake-jpg-payload")]);
  const savedJpg = await uploadCover(adminHeaders, jpg, "封面.jpeg");
  assert.equal(savedJpg.response.status, 200);
  assert.match(savedJpg.body.defaultCoverUrl, /^\/api\/default-cover\/default-cover\.jpg\?v=\d+$/);
  assert.equal((await fetch(`${base}/api/default-cover/default-cover.png`)).status, 404);
  const servedJpg = await fetch(`${base}${savedJpg.body.defaultCoverUrl}`);
  assert.equal(servedJpg.status, 200);
  assert.equal(servedJpg.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await servedJpg.arrayBuffer()), jpg);

  // 删除 → 公开状态清空，兜底恢复 404
  const removed = await request("/api/admin/default-cover", { method: "DELETE", headers: adminHeaders });
  assert.equal(removed.response.status, 200);
  assert.equal(removed.body.defaultCoverUrl, "");
  assert.equal((await request("/api/state")).body.defaultCoverUrl, "");
  assert.equal((await request("/api/cover/by-song?source=zz&id=no-such-1")).response.status, 404);
  const adminAfter = await request("/api/admin/state", { headers: adminHeaders });
  assert.equal(adminAfter.body.defaultCoverUrl, "");
  assert.equal(adminAfter.body.defaultCoverSize, 0);
});
