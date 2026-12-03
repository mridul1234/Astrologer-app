const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
require("@next/env").loadEnvConfig(path.resolve("apps/web"));
const { PrismaClient } = require("@prisma/client");
const { io } = require("socket.io-client");
const bcrypt = require("bcryptjs");

// Explicit opt-in: this creates and removes only its own labelled production QA records.
assert.ok(process.argv.includes("--production"), "Pass --production to run the live, non-payment QA test");
const prisma = new PrismaClient();
const base = "https://www.astrowalla.com";
const socketBase = "https://astrologer-socket-server.onrender.com";
const tag = `qa-live-${crypto.randomUUID()}`;
const users = [];
const sockets = [];
let provider, sessionId;
let reviewerId;
async function request(route, auth, data) {
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
  try { response = await fetch(base + route, {
    method: data ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}), signal: AbortSignal.timeout(60000),
  }); break; } catch (error) {
    if (attempt) throw new Error(`Network failure at ${route}: ${error.cause?.code || error.message}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  }
  const body = await response.json();
  return { status: response.status, body };
}
function event(socket, name, action, accept = () => true) {
  return new Promise((resolve, reject) => {
    const handler = value => { if (!accept(value)) return; clearTimeout(timeout); socket.off(name, handler); resolve(value); };
    const timeout = setTimeout(() => { socket.off(name, handler); reject(new Error(`Live socket timed out: ${name}`)); }, 20000);
    socket.on(name, handler);
    Promise.resolve().then(action).catch(error => { clearTimeout(timeout); socket.off(name, handler); reject(error); });
  });
}
async function connect(auth) {
  const result = await request("/api/chat/socket-token", auth);
  assert.equal(result.status, 200, "Production socket token endpoint");
  const socket = io(socketBase, { auth: { token: result.body.token }, transports: ["websocket"], autoConnect: false, reconnection: false });
  sockets.push(socket);
  await event(socket, "connect", () => socket.connect());
  return socket;
}
async function main() {
  const password = crypto.randomBytes(32).toString("hex");
  const hash = await bcrypt.hash(password, 10);
  const reviewer = JSON.parse(fs.readFileSync("release-private/play-review-access.json", "utf8"));
  const sent = await request("/api/auth/otp/send", null, { phone: reviewer.phone });
  assert.equal(sent.status, 200);
  const verified = await request("/api/auth/otp/verify", null, { phone: reviewer.phone, verificationId: sent.body.verificationId, otp: reviewer.code, client: "mobile" });
  assert.equal(verified.status, 200);
  const seeker = await prisma.user.findUniqueOrThrow({ where: { id: verified.body.user.id } });
  reviewerId = seeker.id;
  assert.ok(seeker.freeMinutesLeft > 0, "Reviewer must have an unused intro minute: no paid test is allowed");
  provider = await prisma.user.create({ data: { name: "QA live test - not a real astrologer", email: `${tag}-provider@example.invalid`, password: hash, role: "ASTROLOGER", astrologerProfile: { create: { bio: "Temporary automated release QA. Not available for consultations.", ratePerMin: 1, isOnline: false } } }, include: { astrologerProfile: true } });
  users.push(provider.id);
  const outsider = await prisma.user.create({ data: { name: "QA live test outsider", email: `${tag}-outsider@example.invalid`, password: hash, role: "ASTROLOGER", astrologerProfile: { create: { isOnline: false } } } });
  users.push(outsider.id);
  const login = await request("/api/mobile/astrologer/login", null, { email: provider.email, password });
  assert.equal(login.status, 200, "Real provider credential login");
  const otherLogin = await request("/api/mobile/astrologer/login", null, { email: outsider.email, password });
  assert.equal(otherLogin.status, 200);
  const seekerAuth = verified.body.accessToken, providerAuth = login.body.accessToken, outsiderAuth = otherLogin.body.accessToken;
  await prisma.astrologer.update({ where: { id: provider.astrologerProfile.id }, data: { isOnline: true } });
  let started;
  try {
    started = await request("/api/chat/start", seekerAuth, { astrologerId: provider.astrologerProfile.id });
  } finally {
    await prisma.astrologer.update({ where: { id: provider.astrologerProfile.id }, data: { isOnline: false } });
  }
  assert.equal(started.status, 200, "Production chat start");
  sessionId = started.body.sessionId;
  assert.equal((await request(`/api/chat/session/${sessionId}`, outsiderAuth)).status, 403);
  const customer = await connect(seekerAuth), astrologer = await connect(providerAuth), stranger = await connect(outsiderAuth);
  await event(customer, "session_joined", () => customer.emit("join_session", { sessionId }));
  await event(customer, "balance_update", () => astrologer.emit("join_session", { sessionId }));
  const first = await event(astrologer, "receive_message", () => customer.emit("send_message", { sessionId, content: "Automated release QA: customer to astrologer." }));
  const [reply, acknowledgement] = await Promise.all([
    event(customer, "receive_message", undefined, message => message.senderId === provider.id),
    astrologer.timeout(15000).emitWithAck("send_message", { sessionId, content: "Automated release QA: astrologer reply received." }),
  ]);
  assert.equal(acknowledgement.success, true, "Deployed Render server confirms message persistence");
  assert.equal(acknowledgement.message.id, reply.id);
  assert.equal(first.senderId, seeker.id);
  assert.equal(reply.senderId, provider.id);
  const typing = await event(customer, "user_typing", () => astrologer.emit("typing", { sessionId, isTyping: true }));
  assert.equal(typing.isTyping, true);
  const image = JSON.stringify({ type: "image", uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=" });
  const attachment = await event(astrologer, "receive_message", () => customer.emit("send_message", { sessionId, content: image }));
  assert.equal(attachment.content, image);
  const denied = await event(stranger, "error", () => stranger.emit("join_session", { sessionId }));
  assert.equal(denied.message, "Unauthorized");
  customer.disconnect();
  const reconnected = await connect(seekerAuth);
  await event(reconnected, "session_joined", () => reconnected.emit("join_session", { sessionId }));
  const history = await request(`/api/chat/session/${sessionId}`, seekerAuth);
  assert.equal(history.status, 200);
  assert.ok([first.id, reply.id, attachment.id].every(id => history.body.messages.some(message => message.id === id)), "Server persisted the exchanged text and image");
  await event(reconnected, "session_ended", () => astrologer.emit("end_session", { sessionId }));
  const ended = await prisma.chatSession.findUniqueOrThrow({ where: { id: sessionId } });
  assert.equal(ended.status, "ENDED");
  assert.equal(ended.totalCost, 0);
  const customerState = await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } });
  assert.equal(customerState.walletBalance, seeker.walletBalance);
  assert.equal(customerState.freeMinutesLeft, seeker.freeMinutesLeft - 1, "Exactly one intro minute charged during this short test");
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: provider.id } })).walletBalance, 0);
  console.log("PASS: production provider login, chat start, authenticated Render WebSockets, two-way text, image payload, typing, persisted history, reconnect, outsider isolation, explicit end, exactly one intro minute, no money charged.");
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
  sockets.forEach(socket => socket.disconnect());
  try {
    if (provider) await prisma.astrologer.update({ where: { id: provider.astrologerProfile.id }, data: { isOnline: false } });
    // Guard every cleanup operation by this run's exact user IDs and unique email prefix.
    const owned = await prisma.user.findMany({ where: { id: { in: users }, email: { startsWith: tag + "-" } }, select: { id: true } });
    assert.equal(owned.length, users.length, "QA ownership check failed; refusing cleanup");
    const ids = owned.map(user => user.id);
    const sessions = await prisma.chatSession.findMany({ where: { OR: [{ userId: { in: ids } }, { astrologer: { userId: { in: ids } } }] }, select: { id: true, userId: true } });
    assert.ok(sessions.every(session => ids.includes(session.userId) || session.userId === reviewerId), "Unexpected participant: leave records intact for manual review");
    for (const session of sessions) {
      await prisma.chatSession.update({ where: { id: session.id }, data: { status: "ENDED", endedAt: new Date() } });
      const response = await fetch(socketBase + "/internal/session-ended", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.SOCKET_SECRET}` }, body: JSON.stringify({ sessionId: session.id }), signal: AbortSignal.timeout(15000) });
      assert.equal(response.status, 200, "Render cleared QA billing state before cleanup");
    }
    await prisma.$transaction(async tx => {
      await tx.contentReport.deleteMany({ where: { reporterId: { in: ids } } });
      await tx.chatSession.deleteMany({ where: { id: { in: sessions.map(session => session.id) } } });
      await tx.transaction.deleteMany({ where: { userId: { in: ids } } });
      if (reviewerId) await tx.transaction.deleteMany({ where: { userId: reviewerId, amount: 0, OR: sessions.map(session => ({ reason: { endsWith: session.id } })) } });
      await tx.user.deleteMany({ where: { id: { in: ids }, email: { startsWith: tag + "-" } } });
    }, { timeout: 15000 });
    console.log("CLEANUP: temporary QA accounts, sessions, messages and zero-value QA ledger entries removed. Existing reviewer account and wallet preserved; one intro minute is consumed if chat started.");
  } catch (error) { console.error("QA cleanup requires attention:", error.message); process.exitCode = 1; }
  await prisma.$disconnect();
});
