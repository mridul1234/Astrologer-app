const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const source = ts.transpileModule(fs.readFileSync("apps/mobile/src/api.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const mod = { exports: {} };
let fetchMock;
vm.runInNewContext(source, {
  exports: mod.exports, module: mod, process: { env: { EXPO_PUBLIC_API_URL: "https://example.invalid" } },
  require: name => { assert.equal(name, "expo-secure-store"); return { getItemAsync: async () => "qa-token" }; },
  fetch: (...args) => fetchMock(...args), AbortController,
  setTimeout: action => setTimeout(action, 30), clearTimeout,
});
async function main() {
  fetchMock = async (url, init) => {
    assert.equal(url, "https://example.invalid/api/mobile/me");
    assert.equal(init.headers.Authorization, "Bearer qa-token");
    return { ok: true, json: async () => ({ name: "QA" }) };
  };
  assert.equal((await mod.exports.api("/api/mobile/me")).name, "QA");
  fetchMock = async () => ({ ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) });
  await assert.rejects(mod.exports.api("/private"), error => error.status === 401 && error.message === "Unauthorized");
  fetchMock = async () => ({ ok: true, status: 200, json: async () => { throw new Error("Not JSON"); } });
  await assert.rejects(mod.exports.api("/malformed"), /unreadable response/);
  fetchMock = (_url, init) => new Promise((_resolve, reject) => {
    const rejectAbort = () => reject(new Error("Aborted"));
    if (init.signal.aborted) rejectAbort();
    else init.signal.addEventListener("abort", rejectAbort, { once: true });
  });
  await assert.rejects(mod.exports.api("/stalled"), /request timed out/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(mod.exports.api("/cancelled", { signal: controller.signal }), /Aborted/);
  console.log("PASS: mobile API URL/auth, HTTP error status, stalled request timeout and caller cancellation.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
