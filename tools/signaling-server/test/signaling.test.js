import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import WebSocket from "ws";

const arisaHome = await mkdtemp(path.join(os.tmpdir(), "arisa-signaling-"));
process.env.ARISA_HOME = arisaHome;
const { createServer } = await import("../index.js");
after(() => rm(arisaHome, { recursive: true, force: true }));

async function start(t, options = {}) {
  const signaling = createServer({ turnUrls: ["turn:turn.example:3478"], turnSecret: "test-secret", ...options });
  signaling.server.listen(0, "127.0.0.1");
  await once(signaling.server, "listening");
  t.after(() => signaling.close());
  const { port } = signaling.server.address();
  return { ...signaling, port, httpUrl: `http://127.0.0.1:${port}/signaling`, wsUrl: `ws://127.0.0.1:${port}/signaling/ws` };
}

async function connect(signaling, room, peer) {
  const ws = new WebSocket(`${signaling.wsUrl}?room=${room}&peer=${peer}`);
  const messages = [];
  const waiting = [];
  ws.on("message", (data) => {
    const message = JSON.parse(data);
    const next = waiting.shift();
    if (next) next(message);
    else messages.push(message);
  });
  ws.on("error", () => {});
  const receive = async () => messages.shift() ?? new Promise((resolve) => waiting.push(resolve));
  return { ws, receive, first: await receive() };
}

async function rawRequest(port, text) {
  const socket = net.connect(port, "127.0.0.1");
  let response = "";
  socket.on("data", (data) => { response += data; });
  socket.write(text);
  await once(socket, "close");
  return response;
}

async function assertHealthy(signaling) {
  const response = await fetch(`${signaling.httpUrl}/health`);
  assert.equal((await response.json()).ok, true);
}

async function loadBrowserHelper(signaling, scriptUrl) {
  const source = await (await fetch(`${signaling.httpUrl}/client.js`)).text();
  const window = {};
  new Function("window", "document", source)(window, { currentScript: scriptUrl ? { src: scriptUrl } : null });
  return window.ArisaSignaling;
}

test("rejects malformed request targets without crashing", async (t) => {
  const signaling = await start(t);
  assert.match(await rawRequest(signaling.port, "GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"), /^HTTP\/1\.1 400/);
  assert.equal(await rawRequest(signaling.port, "GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"), "");
  await assertHealthy(signaling);
});

test("survives protocol errors from rejected peers", async (t) => {
  const signaling = await start(t, { maxPeersPerRoom: 1, maxMessageBytes: 1024 });
  await connect(signaling, "full", "a");
  const ws = new WebSocket(`${signaling.wsUrl}?room=full&peer=b`);
  ws.on("error", () => {});
  ws.on("open", () => ws.send("x".repeat(2048)));
  await once(ws, "close");
  await assertHealthy(signaling);
});

test("frees room capacity when the last peer leaves", async (t) => {
  const signaling = await start(t, { maxRooms: 1 });
  const first = await connect(signaling, "one", "a");
  assert.equal((await connect(signaling, "two", "a")).first.code, "too_many_rooms");
  first.ws.close();
  await once(first.ws, "close");
  assert.equal((await connect(signaling, "two", "a")).first.type, "joined");
});

test("relays direct and broadcast messages as text", async (t) => {
  const signaling = await start(t);
  const a = await connect(signaling, "room", "a");
  const b = await connect(signaling, "room", "b");
  const c = await connect(signaling, "room", "c");
  assert.deepEqual(c.first.peers, ["a", "b"]);
  assert.equal((await b.receive()).type, "peer-joined");

  const frame = once(b.ws, "message");
  a.ws.send(JSON.stringify({ type: "offer", to: "b", sdp: "ñ" }));
  assert.equal((await frame)[1], false);
  assert.deepEqual(await b.receive(), { type: "offer", sdp: "ñ", from: "a" });

  a.ws.send(JSON.stringify({ type: "broadcast", data: 1 }));
  assert.deepEqual(await b.receive(), { type: "broadcast", data: 1, from: "a" });
  assert.deepEqual(await c.receive(), { type: "broadcast", data: 1, from: "a" });

  a.ws.close();
  assert.deepEqual(await b.receive(), { type: "peer-left", peer: "a" });
});

test("disconnects a peer that stops reading", async (t) => {
  const signaling = await start(t, { maxPeersPerRoom: 2 });
  const slow = await connect(signaling, "room", "slow");
  const fast = await connect(signaling, "room", "fast");
  slow.ws.pause();
  t.after(() => slow.ws.terminate());
  const message = JSON.stringify({ type: "message", to: "slow", data: "x".repeat(60_000) });
  let departure = null;
  fast.receive().then((event) => { departure = event; });
  for (let sent = 0; !departure && sent < 2_000; sent += 1) {
    await new Promise((resolve) => fast.ws.send(message, resolve));
  }
  assert.deepEqual(departure, { type: "peer-left", peer: "slow" });
});

test("issues uncached TURN credentials with a unique quota identity", async (t) => {
  const signaling = await start(t);
  const request = async () => {
    const response = await fetch(`${signaling.httpUrl}/ice-servers`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return (await response.json()).iceServers.at(-1).username;
  };
  const [first, second] = [await request(), await request()];
  assert.match(first, /^\d+:.+$/);
  assert.notEqual(first.split(":")[1], second.split(":")[1]);
});

test("picks up the managed TURN secret after startup", async (t) => {
  const signaling = await start(t, { turnSecret: "" });
  const turnServers = async () => {
    const { iceServers } = await (await fetch(`${signaling.httpUrl}/ice-servers`)).json();
    return iceServers.filter((server) => server.credential);
  };
  assert.equal((await turnServers()).length, 0);
  const stateDir = path.join(arisaHome, "state", "tools", "turn-server");
  await mkdir(stateDir, { recursive: true });
  await writeFile(path.join(stateDir, "secret"), "managed\n");
  assert.equal((await turnServers()).length, 1);
});

test("browser helper queues early messages and targets the serving host", async (t) => {
  const signaling = await start(t);
  const b = await connect(signaling, "room", "b");
  const Helper = await loadBrowserHelper(signaling, `${signaling.httpUrl}/client.js`);
  const helper = new Helper({ room: "room", peer: "a" });
  helper.message({ hello: true }, "b");
  assert.equal((await b.receive()).type, "peer-joined");
  assert.deepEqual(await b.receive(), { type: "message", data: { hello: true }, from: "a" });
  helper.ws.close();
});

test("browser helper loaded as a module targets the public URL", async (t) => {
  const signaling = await start(t, { publicBaseUrl: "https://signal.example/signaling" });
  const Helper = await loadBrowserHelper(signaling, null);
  const originalWebSocket = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = originalWebSocket; });
  globalThis.WebSocket = class extends EventTarget {};
  assert.equal(new Helper({ room: "r", peer: "p" }).url, "wss://signal.example/signaling/ws?room=r&peer=p");
});
