const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
function load(file, replacements) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(code, { exports: mod.exports, module: mod,
    require: name => { assert.ok(name in replacements, name); return replacements[name]; } });
  return mod.exports;
}
async function main() {
  const { notificationRoute } = load("apps/mobile/src/notification-route.ts", {});
  for (const type of ["chat_message", "astrologer_joined", "chat_cancelled"]) {
    assert.equal(notificationRoute({ type, sessionId: "qa-session_1" }), "/chat/qa-session_1");
    for (const sessionId of [undefined, "../admin", "https://example.invalid", ["qa"], "x".repeat(129)]) {
      assert.equal(notificationRoute({ type, sessionId }), "/(tabs)/chats");
    }
  }
  assert.equal(notificationRoute({ type: "wallet_recharge_success" }), "/(tabs)/wallet");
  assert.equal(notificationRoute({ type: "intro_pass_success" }), "/(tabs)/chats");
  assert.equal(notificationRoute({ url: "https://example.invalid" }), "/(tabs)/home");
  for (const malformed of [null, undefined, "text", []]) assert.equal(notificationRoute(malformed), "/(tabs)/home");
  let granted = false, requested = 0, tokenRequests = 0, channel = 0, handler;
  const calls = [], secure = new Map();
  const device = { isDevice: true };
  const push = load("apps/mobile/src/push.ts", {
    "react-native": { Platform: { OS: "android" } },
    "expo-constants": { default: { expoConfig: { extra: { eas: { projectId: "qa-project" } } } } },
    "expo-device": device,
    "expo-notifications": {
      AndroidImportance: { MAX: 5 },
      setNotificationHandler: value => { handler = value; },
      setNotificationChannelAsync: async id => { assert.equal(id, "default"); channel++; },
      getPermissionsAsync: async () => ({ status: granted ? "granted" : "denied" }),
      requestPermissionsAsync: async () => { requested++; return { status: "denied" }; },
      getExpoPushTokenAsync: async ({ projectId }) => { assert.equal(projectId, "qa-project"); tokenRequests++; return { data: "ExponentPushToken[qa]" }; },
    },
    "expo-secure-store": {
      setItemAsync: async (key, value) => secure.set(key, value),
      getItemAsync: async key => secure.get(key),
      deleteItemAsync: async key => secure.delete(key),
    },
    "@/src/api": { api: async (path, init) => { calls.push({ path, method: init.method, body: JSON.parse(init.body) }); } },
  });
  assert.equal((await handler.handleNotification()).shouldShowBanner, true);
  await push.registerPushToken("USER");
  assert.equal(requested, 1); assert.equal(tokenRequests, 0); assert.equal(calls.length, 0);
  granted = true;
  await push.registerPushToken("USER");
  assert.equal(channel, 2); assert.equal(tokenRequests, 1);
  assert.equal(calls[0].body.appType, "USER"); assert.equal(calls[0].method, "POST");
  await push.unregisterPushToken();
  assert.equal(calls[1].method, "DELETE"); assert.equal(secure.size, 0);
  device.isDevice = false;
  await push.registerPushToken("USER");
  assert.equal(tokenRequests, 1);
  console.log("PASS: notification route allowlist, invalid payload fallback, foreground display, permission denial, EAS project binding, token registration and logout unregister. Physical delivery/taps still require a device.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
