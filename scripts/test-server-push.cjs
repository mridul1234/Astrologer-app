const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const moduleObject = { exports: {} };
let tokens = [], response, fetchError;
const requests = [], disabled = [];
const compiled = ts.transpileModule(fs.readFileSync("apps/web/src/lib/push-notifications.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
vm.runInNewContext(compiled, {
  exports: moduleObject.exports, module: moduleObject, AbortSignal, console: { error() {} },
  require: name => { assert.equal(name, "@astrology/db"); return { prisma: { pushToken: {
    findMany: async () => tokens.map(token => ({ token })),
    updateMany: async ({ where, data }) => { assert.equal(data.enabled, false); disabled.push(...where.token.in); },
  } } }; },
  fetch: async (_url, init) => { if (fetchError) throw new Error("Offline"); requests.push(JSON.parse(init.body)); return response; },
});
const api = moduleObject.exports;
const payload = { title: "QA notification", body: "Isolated test only" };
async function main() {
  response = { ok: true, json: async () => ({ data: [
    { status: "ok", id: "ticket-1" },
    { status: "error", details: { error: "DeviceNotRegistered" } },
    { status: "error", details: { error: "InvalidCredentials" } },
  ] }) };
  tokens = ["ExponentPushToken[one]", "ExponentPushToken[two]", "ExponentPushToken[three]", "invalid"];
  let result = await api.sendPushToUsers(["qa-user"], payload);
  assert.equal(result.sent, 1); assert.equal(result.failed, 3);
  assert.deepEqual(disabled, ["ExponentPushToken[two]"]);
  assert.ok(requests[0].every(message => message.channelId === "default"));
  response = { ok: true, json: async () => ({ data: [] }) };
  result = await api.sendPushToUsers(["qa-user"], payload);
  assert.equal(result.sent, 0); assert.equal(result.failed, 4);
  fetchError = true;
  result = await api.sendPushToUsers(["qa-user"], payload);
  assert.equal(result.sent, 0); assert.equal(result.failed, 4);
  fetchError = false;
  tokens = Array.from({ length: 101 }, (_, index) => `ExponentPushToken[qa${index}]`);
  response = { ok: true, json: async () => ({ data: requests.at(-1).map((_, index) => ({ status: "ok", id: `qa-ticket-${index}` })) }) };
  const before = requests.length;
  result = await api.sendPushToAudience("USERS", payload);
  assert.equal(result.sent, 101); assert.equal(result.failed, 0);
  assert.equal(requests.length - before, 2);
  console.log("PASS: Expo per-ticket results, invalid-token disable, explicit Android channel, malformed replies/network failures, and 100-message batching. Accepted tickets are not proof of physical delivery.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
