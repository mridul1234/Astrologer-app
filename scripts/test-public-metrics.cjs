const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const webRequire = require("node:module").createRequire(require("node:path").resolve("apps/web/package.json"));
const provider = { id: "qa-provider", user: { name: "QA" }, fakeOrders: 50000, reviews: [], chatSessions: [], _count: { chatSessions: 2 } };
const db = { astrologer: {
  findMany: async query => { assert.equal(query.include._count.select.chatSessions.where.status, "ENDED"); return [provider]; },
  findUnique: async query => { assert.equal(query.include.chatSessions.where.status, "ENDED"); return { ...provider, chatSessions: [{ id: "one" }, { id: "two" }] }; },
} };
function load(file) {
  const mod = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports: mod.exports, module: mod, console,
    require: name => name === "@astrology/db" ? { prisma: db } : webRequire(name) });
  return mod.exports;
}
async function main() {
  const list = await load("apps/web/src/app/api/astrologers/route.ts").GET();
  assert.equal((await list.json())[0].orderCount, 2);
  const detail = await load("apps/web/src/app/api/public/astrologer/[id]/route.ts").GET({}, { params: Promise.resolve({ id: provider.id }) });
  assert.equal((await detail.json()).orderCount, 2);
  console.log("PASS: public list and profile counts include completed consultations only; fake-order adjustments do not inflate either response.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
