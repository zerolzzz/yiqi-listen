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
  assert.ok(afterRename.body.members.some((member) => member.clientId === "33333333-3333-4333-8333-333333333333" && member.nickname === "匿名小夜莺"));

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
