const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const webRequire = require("node:module").createRequire(require("node:path").resolve("apps/web/package.json"));
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const rows = new Map();
const accounts = new Map();
const db = {
  systemSetting: {
    async create({ data }) { assert.ok(!rows.has(data.key)); rows.set(data.key, data.value); },
    async deleteMany({ where }) {
      let count = 0;
      for (const [key, value] of rows) {
        if (typeof where.key === "string" ? key !== where.key : !key.startsWith(where.key.startsWith)) continue;
        if (where.value?.lt && value >= where.value.lt) continue;
        if (where.value?.gte && value < where.value.gte) continue;
        rows.delete(key); count++;
      }
      return { count };
    },
  },
  user: {
    async findUnique({ where }) { return accounts.get(where.email) || null; },
    async create({ data }) { const user = { ...data, id: `qa-${accounts.size}` }; accounts.set(user.email, user); return user; },
  },
};
const env = { NEXTAUTH_SECRET: "isolated-qa-web-login-secret-not-production" };
function load(file, replacements, globals = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  vm.runInNewContext(code, { exports: mod.exports, module: mod, process: { env }, Buffer, URLSearchParams, console,
    require: name => name in replacements ? replacements[name] : webRequire(name), ...globals });
  return mod.exports;
}
async function main() {
  const proof = load("apps/web/src/lib/web-login-proof.ts", { "@astrology/db": { prisma: db } });
  const phone = "9876543210";
  assert.equal(await proof.consumeWebLoginProof(phone, undefined), false);
  const token = await proof.createWebLoginProof(phone);
  assert.equal(await proof.consumeWebLoginProof("9876543211", token), false);
  assert.equal(await proof.consumeWebLoginProof(phone, token + "tampered"), false);
  const expired = jwt.sign({ phone }, env.NEXTAUTH_SECRET, { audience: "web-otp-login", jwtid: "expired", expiresIn: -1 });
  assert.equal(await proof.consumeWebLoginProof(phone, expired), false);
  const wrongPurpose = jwt.sign({ phone }, env.NEXTAUTH_SECRET, { audience: "mobile", jwtid: "mobile", expiresIn: 60 });
  assert.equal(await proof.consumeWebLoginProof(phone, wrongPurpose), false);
  const consumed = await Promise.all([proof.consumeWebLoginProof(phone, token), proof.consumeWebLoginProof(phone, token)]);
  assert.equal(consumed.filter(Boolean).length, 1);
  assert.equal(await proof.consumeWebLoginProof(phone, token), false);
  let config;
  load("apps/web/src/auth.ts", {
    "@astrology/db": { prisma: db }, "@/lib/web-login-proof": proof,
    "next-auth": value => { config = value; return {}; },
    "next-auth/providers/credentials": value => value,
  });
  const authorize = config.providers[0].authorize;
  assert.equal(await authorize({ phone }), null);
  assert.equal(accounts.size, 0, "Unverified login must not create an account");
  accounts.set(`${phone}@astrowalla.com`, { id: "qa-user", email: `${phone}@astrowalla.com`, role: "USER", password: await bcrypt.hash("dummy_otp_pass", 4) });
  assert.equal(await authorize({ email: `${phone}@astrowalla.com`, password: "dummy_otp_pass" }), null);
  const valid = await proof.createWebLoginProof(phone);
  assert.equal((await authorize({ phone, loginProof: valid })).id, "qa-user");
  assert.equal(await authorize({ phone, loginProof: valid }), null);
  const staff = { id: "qa-staff", email: "staff@example.invalid", role: "ADMIN", password: await bcrypt.hash("qa-staff-password", 4) };
  accounts.set(staff.email, staff);
  assert.equal((await authorize({ email: staff.email, password: "qa-staff-password" })).id, staff.id);
  assert.equal(await authorize({ email: staff.email, password: "wrong" }), null);
  accounts.set(`${phone}@astrowalla.com`, { ...staff, email: `${phone}@astrowalla.com` });
  assert.equal(await authorize({ phone, loginProof: await proof.createWebLoginProof(phone) }), null);
  let gatewayVerified = false, gatewayCalls = 0;
  env.MC_PASSWORD = "isolated-qa-value";
  env.MC_CUSTOMER_ID = "qa-customer";
  env.MC_EMAIL = "qa@example.invalid";
  const route = load("apps/web/src/app/api/auth/otp/verify/route.ts", {
    "@astrology/db": { prisma: db }, "@/lib/web-login-proof": proof,
    "@/lib/mobile-auth": { createMobileAccessToken: () => "qa-mobile-token" },
    "@/lib/vobiz": { normalizeIndianPhoneNumber: value => value },
    "@/lib/play-review-access": { isPlayReviewPhone: () => false },
  }, { fetch: async url => {
    gatewayCalls++;
    return { ok: true, json: async () => url.includes("authentication/token") ? { token: "qa-gateway-token" } : { data: { verificationStatus: gatewayVerified ? "VERIFICATION_COMPLETED" : "FAILED" } } };
  } });
  const verify = body => route.POST({ json: async () => body });
  assert.equal((await verify({ phone: "9876543210&code=0000", otp: "1234", verificationId: "qa" })).status, 400);
  assert.equal(gatewayCalls, 0);
  assert.equal((await verify({ phone, otp: "1234", verificationId: "qa" })).status, 401);
  gatewayVerified = true;
  const verified = await verify({ phone, otp: "1234", verificationId: "qa" });
  assert.equal(verified.status, 200);
  assert.equal(await proof.consumeWebLoginProof(phone, (await verified.json()).loginProof), true);
  assert.equal((await verify({ phone, otp: "1234", verificationId: "qa", client: "mobile" })).status, 403);
  console.log("PASS: phone-only login and legacy user passwords rejected; verified proof bound to phone/audience/expiry, single-use under concurrent requests; staff password login preserved; phone login cannot become staff.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
