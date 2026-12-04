const assert = require("node:assert/strict");
const path = require("node:path");
const webRequire = require("node:module").createRequire(path.resolve("apps/web/package.json"));
assert.ok(process.argv.includes("--production"), "Explicit --production required for read-only production counts");
webRequire("@next/env").loadEnvConfig(path.resolve("apps/web"));
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
async function main() {
  const [completedTranscripts, activeMessages, receipts, transactions, reports, users] = await Promise.all([
    prisma.message.count({ where: { session: { status: "ENDED" } } }),
    prisma.message.count({ where: { session: { status: "ACTIVE" } } }),
    prisma.chatSession.count({ where: { status: "ENDED" } }),
    prisma.transaction.count(), prisma.contentReport.count(), prisma.user.count(),
  ]);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), completedTranscripts, activeMessages, receipts, transactions, reports, users }, null, 2));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
