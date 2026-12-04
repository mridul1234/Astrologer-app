const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const webRequire = require("node:module").createRequire(path.resolve("apps/web/package.json"));
const { spawn, spawnSync } = require("node:child_process");
webRequire("@next/env").loadEnvConfig(path.resolve("apps/web"));
const schema = `qa_chat_safety_${Date.now()}`;
assert.match(schema, /^qa_chat_safety_\d+$/);
const database = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL);
database.searchParams.set("schema", schema);
process.env.DATABASE_URL = database.toString();
process.env.DIRECT_URL = database.toString();
process.env.NEXT_PUBLIC_SOCKET_URL = "http://localhost:3106";
process.env.NODE_ENV = "test";
delete process.env.PLAY_REVIEW_PHONE;
delete process.env.PLAY_REVIEW_CODE;
const { PrismaClient } = require("@prisma/client");
const jwt = require("jsonwebtoken");
const { io } = require("socket.io-client");
const prisma = new PrismaClient();
const children = [];
const clients = [];
let logs = "";
let schemaCreated = false;
const base = "http://localhost:3105";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function request(route, token, method = "GET", data) {
  const response = await fetch(base + route, {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}), signal: AbortSignal.timeout(60000),
  });
  let body; try { body = await response.json(); } catch { body = {}; }
  return { status: response.status, body };
}
function child(file, args, cwd, env) {
  const processChild = spawn(process.execPath, [file, ...args], { cwd, env: { ...process.env, ...env }, windowsHide: true });
  children.push(processChild);
  processChild.stdout.on("data", value => { logs = (logs + value).slice(-8000); });
  processChild.stderr.on("data", value => { logs = (logs + value).slice(-8000); });
  return processChild;
}
async function waitReady(url) {
  for (let index = 0; index < 60; index++) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).status < 500) return; } catch {}
    await delay(1000);
  }
  throw new Error(`Test server did not start: ${url}`);
}
const socketToken = user => jwt.sign({ userId: user.id }, process.env.SOCKET_SECRET, { expiresIn: "10m" });
const mobileToken = user => jwt.sign({ userId: user.id, role: user.role, audience: "mobile" }, process.env.MOBILE_AUTH_SECRET || process.env.NEXTAUTH_SECRET, { expiresIn: "10m" });
function event(socket, name, action) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { socket.off(name, handler); reject(new Error(`Missing event ${name}`)); }, 15000);
    const handler = value => { clearTimeout(timeout); resolve(value); };
    socket.once(name, handler);
    Promise.resolve().then(() => action?.()).catch(error => {
      clearTimeout(timeout); socket.off(name, handler); reject(error);
    });
  });
}
async function connect(user) {
  const socket = io("http://localhost:3106", { auth: { token: socketToken(user) }, transports: ["websocket"], autoConnect: false });
  clients.push(socket); await event(socket, "connect", () => socket.connect()); return socket;
}
async function main() {
  const setup = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate", "--schema", "packages/db/prisma/schema.prisma"], { env: process.env, encoding: "utf8", windowsHide: true });
  assert.equal(setup.status, 0, setup.stderr);
  schemaCreated = true;
  const seeker = await prisma.user.create({ data: { name: "QA seeker", email: "qa-seeker@example.invalid", password: "test-only", introOfferUsed: true, walletBalance: 100 } });
  const astrologer = await prisma.user.create({ data: { name: "QA provider", email: "qa-provider@example.invalid", password: "test-only", role: "ASTROLOGER", astrologerProfile: { create: { ratePerMin: 1, isOnline: true } } }, include: { astrologerProfile: true } });
  const outsider = await prisma.user.create({ data: { name: "QA outsider", email: "qa-outsider@example.invalid", password: "test-only" } });
  const legacyEnded = await prisma.chatSession.create({ data: { userId: seeker.id, astrologerId: astrologer.astrologerProfile.id, status: "ENDED", endedAt: new Date(), totalCost: 12 } });
  await prisma.message.createMany({ data: [
    { sessionId: legacyEnded.id, senderId: seeker.id, content: "QA legacy completed text" },
    { sessionId: legacyEnded.id, senderId: astrologer.id, content: '{"type":"image","uri":"data:image/png;base64,QA"}' },
  ] });
  child(path.resolve("apps/socket-server/dist/index.js"), [], process.cwd(), { PORT: "3106" });
  const productionBuild = process.argv.includes("--production-build");
  child(webRequire.resolve("next/dist/bin/next"), [productionBuild ? "start" : "dev", "--port", "3105"], path.resolve("apps/web"), { NODE_ENV: productionBuild ? "production" : "development" });
  await waitReady("http://localhost:3106/health");
  await waitReady(base + "/api/user/blocks");
  const token = mobileToken(seeker);
  const otherToken = mobileToken(outsider);
  assert.equal(await prisma.message.count({ where: { sessionId: legacyEnded.id } }), 0, "Startup must purge existing ended text and images");
  const endedReceipt = await request(`/api/chat/session/${legacyEnded.id}`, token);
  assert.equal(endedReceipt.status, 200);
  assert.equal(endedReceipt.body.totalCost, 12);
  assert.equal(endedReceipt.body.messages.length, 0);
  assert.equal(endedReceipt.body.transcriptAvailable, false);
  assert.equal((await request(`/api/chat/session/${legacyEnded.id}`, mobileToken(astrologer))).body.messages.length, 0);
  assert.equal((await request(`/api/chat/session/${legacyEnded.id}`, otherToken)).status, 403);
  assert.equal((await request("/api/mobile/chats", token)).body.sessions.find(row => row.id === legacyEnded.id).lastMessage, null);
  const csrfResponse = await fetch(base + "/api/auth/csrf");
  const csrf = await csrfResponse.json();
  const csrfCookie = csrfResponse.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ");
  const login = credentials => fetch(base + "/api/auth/callback/credentials", {
    method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: csrfCookie, "X-Auth-Return-Redirect": "1" },
    body: new URLSearchParams({ csrfToken: csrf.csrfToken, callbackUrl: base + "/home", ...credentials }),
  });
  const beforeLoginCount = await prisma.user.count();
  const unverifiedLogin = await login({ phone: "9876543210" });
  assert.match((await unverifiedLogin.json()).url, /error=/, "Phone-only web login must fail");
  assert.equal(await prisma.user.count(), beforeLoginCount, "Unverified sign-in must not create an account");
  assert.equal((await request("/api/user/blocks")).status, 401);
  assert.equal((await request("/api/admin/reports", token)).status, 403);
  assert.equal((await request("/api/user/wallet/topup", token, "POST", { amount: 10000 })).status, 410);
  assert.equal(fs.existsSync("apps/web/src/app/api/dev/wipe/route.ts"), false);
  assert.equal(fs.existsSync("apps/web/src/app/api/dev/seed-admin/route.ts"), false);
  if (productionBuild) {
    assert.equal((await request("/api/dev/wipe")).status, 404);
    assert.equal((await request("/api/dev/seed-admin")).status, 404);
  }
  const started = await request("/api/chat/start", token, "POST", { astrologerId: astrologer.astrologerProfile.id });
  assert.equal(started.status, 200);
  const session = await prisma.chatSession.findUniqueOrThrow({ where: { id: started.body.sessionId } });
  assert.equal((await request("/api/user/blocks", otherToken, "POST", { sessionId: session.id })).status, 403);
  assert.equal((await request("/api/user/reports", otherToken, "POST", { sessionId: session.id, reason: "Other", details: "QA" })).status, 403);
  const first = await connect(seeker), provider = await connect(astrologer), stranger = await connect(outsider);
  await event(first, "session_joined", () => first.emit("join_session", { sessionId: session.id }));
  assert.equal((await event(stranger, "error", () => stranger.emit("send_message", { sessionId: session.id, content: "Unauthorized" }))).message, "Unauthorized");
  await event(stranger, "error", () => stranger.emit("end_session", { sessionId: session.id }));
  assert.equal((await prisma.chatSession.findUniqueOrThrow({ where: { id: session.id } })).status, "ACTIVE");
  await event(first, "balance_update", () => provider.emit("join_session", { sessionId: session.id }));
  const message = await event(first, "receive_message", () => provider.emit("send_message", { sessionId: session.id, content: "QA message to report" }));
  assert.ok(!message.id.startsWith("tmp_"));
  await event(first, "receive_message", () => provider.emit("send_message", { sessionId: session.id, content: '{"type":"image","uri":"data:image/png;base64,QA"}' }));
  const liveTranscript = await request(`/api/chat/session/${session.id}`, token);
  assert.equal(liveTranscript.body.transcriptAvailable, true);
  assert.equal(liveTranscript.body.messages.length, 2, "Live text and images must still work");
  assert.equal((await request("/api/user/reports", token, "POST", { sessionId: session.id, messageId: message.id, reason: "Other", details: "Isolated QA report" })).status, 201);
  assert.equal((await request("/api/user/reports", token, "POST", { sessionId: session.id, messageId: "wrong-message", reason: "Other", details: "QA" })).status, 400);
  await event(first, "session_ended", async () => {
    assert.equal((await request("/api/user/blocks", token, "POST", { sessionId: session.id })).status, 200);
  });
  const before = await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } });
  assert.equal(await prisma.message.count({ where: { sessionId: session.id } }), 0, "Blocking ends and purges the transcript atomically");
  assert.equal((await request(`/api/chat/session/${session.id}`, token)).body.messages.length, 0);
  const cost = (await prisma.chatSession.findUniqueOrThrow({ where: { id: session.id } })).totalCost;
  await delay(2500);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } })).walletBalance, before.walletBalance);
  assert.equal((await prisma.chatSession.findUniqueOrThrow({ where: { id: session.id } })).totalCost, cost);
  const messagesBefore = await prisma.message.count();
  await event(provider, "error", () => provider.emit("send_message", { sessionId: session.id, content: "Blocked message" }));
  assert.equal(await prisma.message.count(), messagesBefore);
  await event(provider, "session_ended", () => provider.emit("join_session", { sessionId: session.id }));
  assert.equal((await request("/api/chat/start", token, "POST", { astrologerId: astrologer.astrologerProfile.id })).status, 403);
  assert.equal((await request("/api/user/blocks", token)).body.length, 1);
  await request("/api/user/blocks", otherToken, "DELETE", { blockedId: astrologer.id });
  assert.equal(await prisma.userBlock.count(), 1, "Another account cannot unblock this user's block");
  await request("/api/user/blocks", token, "DELETE", { blockedId: astrologer.id });
  assert.equal(await prisma.userBlock.count(), 0);
  assert.equal((await prisma.chatSession.findUniqueOrThrow({ where: { id: session.id } })).status, "ENDED");
  const nextSession = await request("/api/chat/start", token, "POST", { astrologerId: astrologer.astrologerProfile.id });
  assert.equal(nextSession.status, 200);
  assert.notEqual(nextSession.body.sessionId, session.id, "New consultations must not reopen ended history");
  const simultaneous = await Promise.all([1, 2].map(() => request("/api/chat/start", token, "POST", { astrologerId: astrologer.astrologerProfile.id })));
  assert.ok(simultaneous.every(result => result.status === 200 && result.body.sessionId === nextSession.body.sessionId), "Concurrent requests resume one session");
  const resumedSession = nextSession.body.sessionId;
  let billingStarts = 0;
  first.on("billing_started", () => billingStarts++);
  await event(first, "session_joined", () => first.emit("join_session", { sessionId: resumedSession }));
  const anotherProvider = await connect(astrologer);
  await event(first, "balance_update", () => {
    provider.emit("join_session", { sessionId: resumedSession });
    anotherProvider.emit("join_session", { sessionId: resumedSession });
  });
  assert.equal(billingStarts, 1, "Simultaneous provider tabs start only one billing timer");
  assert.equal((await request("/api/chat/cancel", token, "POST", { sessionId: resumedSession })).status, 409, "Cancellation cannot erase a billed consultation");
  const confirmed = await first.timeout(15000).emitWithAck("send_message", { sessionId: resumedSession, content: "QA acknowledged draft" });
  assert.equal(confirmed.success, true);
  assert.ok(await prisma.message.findUnique({ where: { id: confirmed.message.id } }));
  const disconnected = event(first, "session_ended");
  provider.disconnect(); anotherProvider.disconnect();
  assert.equal((await disconnected).reason, "participant_disconnected");
  assert.equal(await prisma.message.count({ where: { sessionId: resumedSession } }), 0, "Disconnect end must delete completed content");
  const stoppedBalance = (await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } })).walletBalance;
  await delay(1500);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } })).walletBalance, stoppedBalance);
  const reverseSession = await request("/api/chat/start", token, "POST", { astrologerId: astrologer.astrologerProfile.id });
  await request("/api/user/blocks", mobileToken(astrologer), "POST", { sessionId: reverseSession.body.sessionId });
  assert.equal((await request("/api/chat/start", token, "POST", { astrologerId: astrologer.astrologerProfile.id })).status, 403, "Reverse-direction block must be enforced");
  // Exercise real moderation handlers with only the auth session stubbed.
  let adminIdentity = { id: outsider.id, role: "USER" };
  const ts = require("typescript");
  const compiled = ts.transpileModule(fs.readFileSync("apps/web/src/app/api/admin/reports/route.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, { exports: mod.exports, module: mod, Date, process, require: name => name === "@astrology/db" ? { prisma } : name === "@/auth" ? { auth: async () => ({ user: adminIdentity }) } : name === "@/lib/chat-safety" ? { notifySafetyEnd: async () => {} } : webRequire(name) });
  assert.equal((await mod.exports.GET()).status, 403);
  adminIdentity = { id: outsider.id, role: "ADMIN" };
  assert.equal((await mod.exports.GET()).status, 200);
  const report = await prisma.contentReport.findFirstOrThrow();
  const review = data => mod.exports.PATCH({ json: async () => data });
  assert.equal((await review({ id: report.id, status: "RESOLVED", adminNote: "" })).status, 400);
  assert.equal((await review({ id: report.id, status: "RESOLVED", adminNote: "QA removal", action: "REMOVE_MESSAGE" })).status, 200);
  assert.equal(await prisma.message.findUnique({ where: { id: message.id } }), null, "A completed transcript must not survive moderation");
  assert.equal((await prisma.contentReport.findUniqueOrThrow({ where: { id: report.id } })).content, "QA message to report");
  const explicit = await prisma.chatSession.create({ data: { userId: seeker.id, astrologerId: astrologer.astrologerProfile.id, totalCost: 15 } });
  await prisma.userBlock.deleteMany({});
  await prisma.message.create({ data: { sessionId: explicit.id, senderId: seeker.id, content: "QA explicit end transcript" } });
  await event(first, "session_joined", () => first.emit("join_session", { sessionId: explicit.id }));
  await event(first, "session_ended", () => first.emit("end_session", { sessionId: explicit.id }));
  assert.equal(await prisma.message.count({ where: { sessionId: explicit.id } }), 0);
  assert.equal((await prisma.chatSession.findUniqueOrThrow({ where: { id: explicit.id } })).totalCost, 15);
  console.log("PASS: existing and newly ended transcripts (text/images) purged; receipt and report evidence preserved; active chat works; ended API/history replay denied for both participants and outsiders.");
  await prisma.astrologer.update({ where: { id: astrologer.astrologerProfile.id }, data: { isOnline: false } });
  await prisma.userBlock.deleteMany({});
  assert.equal((await request("/api/chat/start", token, "POST", { astrologerId: astrologer.astrologerProfile.id })).status, 409);
  assert.equal((await request("/api/chat/start", mobileToken(astrologer), "POST", { astrologerId: astrologer.astrologerProfile.id })).status, 403);

  // Mock only the gateway: crediting and duplicate protection use real isolated PostgreSQL transactions.
  const crypto = require("node:crypto");
  const paymentSecret = "isolated-qa-payment-secret";
  const orderId = "order_qa123", paymentId = "pay_qa123";
  let gatewayOrder = { id: orderId, amount: 1000, currency: "INR", notes: { userId: seeker.id, purpose: "wallet_top_up" } };
  let gatewayPayment = { id: paymentId, order_id: orderId, amount: 1000, currency: "INR", status: "captured", amount_refunded: 0 };
  class Gateway { orders = { fetch: async () => gatewayOrder }; payments = { fetch: async () => gatewayPayment }; }
  const paymentModule = { exports: {} };
  const paymentCode = ts.transpileModule(fs.readFileSync("apps/web/src/app/api/user/wallet/verify/route.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  vm.runInNewContext(paymentCode, { exports: paymentModule.exports, module: paymentModule, Buffer, console,
    process: { env: { ...process.env, RAZORPAY_KEY_ID: "rzp_test_qa", RAZORPAY_KEY_SECRET: paymentSecret } },
    require: name => name === "@astrology/db" ? { prisma } : name === "@/lib/mobile-auth" ? { getRequestUser: async () => ({ id: seeker.id, role: "USER" }) } : name === "@/lib/push-notifications" ? { sendPushToUsers: async () => {} } : name === "razorpay" ? Gateway : webRequire(name) });
  const paymentBody = { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: crypto.createHmac("sha256", paymentSecret).update(`${orderId}|${paymentId}`).digest("hex") };
  const verify = body => paymentModule.exports.POST({ json: async () => body });
  assert.equal((await verify({})).status, 400);
  assert.equal((await verify({ ...paymentBody, razorpay_signature: "0".repeat(64) })).status, 400);
  gatewayPayment.status = "authorized";
  assert.equal((await verify(paymentBody)).status, 409);
  gatewayPayment.status = "captured";
  gatewayPayment.amount = 2000;
  assert.equal((await verify(paymentBody)).status, 409);
  gatewayPayment.amount = 1000;
  gatewayOrder.notes.userId = outsider.id;
  assert.equal((await verify(paymentBody)).status, 403);
  gatewayOrder.notes.userId = seeker.id;
  const beforeCredit = (await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } })).walletBalance;
  const credits = await Promise.all([verify(paymentBody), verify(paymentBody)]);
  assert.ok(credits.every(response => response.status === 200));
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } })).walletBalance, beforeCredit + 10);
  assert.equal(await prisma.transaction.count({ where: { referenceId: orderId } }), 1);
  assert.equal((await verify(paymentBody)).status, 200);
  await prisma.user.update({ where: { id: seeker.id }, data: { introOfferUsed: false, freeMinutesLeft: 0 } });
  gatewayOrder = { ...gatewayOrder, id: "order_intro123", amount: 100, notes: { userId: seeker.id, purpose: "intro_chat_pass" } };
  gatewayPayment = { ...gatewayPayment, id: "pay_intro123", order_id: gatewayOrder.id, amount: 100 };
  const introBody = () => ({ razorpay_order_id: gatewayOrder.id, razorpay_payment_id: gatewayPayment.id, razorpay_signature: crypto.createHmac("sha256", paymentSecret).update(`${gatewayOrder.id}|${gatewayPayment.id}`).digest("hex") });
  assert.equal((await verify(introBody())).status, 200);
  assert.equal((await verify(introBody())).status, 200);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } })).freeMinutesLeft, 3);
  // Exercise real deletion and cascades only on disposable accounts in this isolated schema.
  const disposable = await prisma.user.create({ data: { name: "QA delete", email: "delete@example.invalid", password: "test-only",
    kundliProfile: { create: { fullName: "QA", dateOfBirth: "2000-01-01", timeOfBirth: "12:00", placeOfBirth: "QA" } },
    pushTokens: { create: { token: "ExponentPushToken[isolated-deletion]", appType: "USER" } },
    transactions: { create: { type: "CREDIT", amount: 0, reason: "QA deletion" } },
  } });
  const deleteToken = mobileToken(disposable);
  const deleteSession = await prisma.chatSession.create({ data: { userId: disposable.id, astrologerId: astrologer.astrologerProfile.id } });
  assert.equal((await request("/api/user/profile", deleteToken, "DELETE")).status, 409);
  await prisma.chatSession.update({ where: { id: deleteSession.id }, data: { status: "ENDED", endedAt: new Date() } });
  await prisma.message.createMany({ data: [
    { senderId: disposable.id, sessionId: deleteSession.id, content: "QA user message" },
    { senderId: astrologer.id, sessionId: deleteSession.id, content: "QA provider response" },
  ] });
  await prisma.review.create({ data: { userId: disposable.id, astrologerId: astrologer.astrologerProfile.id, sessionId: deleteSession.id, rating: 3 } });
  await prisma.userBlock.create({ data: { blockerId: disposable.id, blockedId: astrologer.id } });
  await prisma.contentReport.create({ data: { reporterId: disposable.id, targetId: astrologer.id, sessionId: deleteSession.id, reason: "Other", details: "QA delete" } });
  assert.equal((await request("/api/user/profile", deleteToken, "DELETE")).status, 200);
  assert.equal(await prisma.user.count({ where: { id: disposable.id } }), 0);
  assert.equal(await prisma.chatSession.count({ where: { id: deleteSession.id } }), 0);
  assert.equal(await prisma.message.count({ where: { sessionId: deleteSession.id } }), 0);
  assert.equal(await prisma.transaction.count({ where: { userId: disposable.id } }), 0);
  assert.equal(await prisma.pushToken.count({ where: { userId: disposable.id } }), 0);
  assert.equal(await prisma.kundliProfile.count({ where: { userId: disposable.id } }), 0);
  assert.equal(await prisma.review.count({ where: { userId: disposable.id } }), 0);
  assert.equal(await prisma.userBlock.count({ where: { blockerId: disposable.id } }), 0);
  assert.equal(await prisma.contentReport.count({ where: { reporterId: disposable.id } }), 0);
  assert.equal((await request("/api/mobile/me", deleteToken)).status, 404);
  assert.equal((await request("/api/user/profile", mobileToken(astrologer), "DELETE")).status, 403);
  console.log("PASS: production web sign-in rejects phone-only bypass; account deletion blocks active consultations, rejects staff deletion and removes disposable account data and notification tokens.");
  gatewayOrder.id = "order_intro456";
  gatewayPayment.id = "pay_intro456";
  gatewayPayment.order_id = gatewayOrder.id;
  assert.equal((await verify(introBody())).status, 409, "A second order cannot grant the one-time intro again");
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: seeker.id } })).freeMinutesLeft, 3);
  console.log("PASS: captured gateway payment required; bad payload/signature/amount/owner rejected; concurrent callbacks and retries credit once; mock top-up and destructive dev endpoints unavailable; offline providers rejected; ended sessions stay ended; concurrent starts/joins use one session/timer; acknowledged messages persist; disconnect stops billing; cancellation preserves charges.");
  console.log("PASS: isolated API/socket QA: participant authorization, persistent message reports, block/unblock ownership, both block directions, no messages/rejoin/restart or billing after blocking, admin authorization, required review notes, removal with evidence retained. Production data was not used.");
}
main().catch(error => { console.error(error.stack); console.error(logs); process.exitCode = 1; }).finally(async () => {
  clients.forEach(socket => socket.disconnect());
  for (const processChild of children) {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(processChild.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else processChild.kill();
  }
  if (schemaCreated) await prisma.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await prisma.$disconnect();
});
