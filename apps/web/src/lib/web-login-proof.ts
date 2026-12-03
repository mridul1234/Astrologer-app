import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { prisma } from "@astrology/db";

const audience = "web-otp-login";
const prefix = "web-login-proof:";
const keyFor = (id: string) => prefix + createHash("sha256").update(id).digest("hex");

export async function createWebLoginProof(phone: string) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || !/^\d{10}$/.test(phone)) throw new Error("Web login unavailable");
  const id = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 120_000).toISOString();
  await prisma.systemSetting.deleteMany({ where: { key: { startsWith: prefix }, value: { lt: new Date().toISOString() } } });
  await prisma.systemSetting.create({ data: { key: keyFor(id), value: expires } });
  return jwt.sign({ phone }, secret, { audience, jwtid: id, expiresIn: "2m", algorithm: "HS256" });
}

export async function consumeWebLoginProof(phone: unknown, proof: unknown) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || typeof phone !== "string" || !/^\d{10}$/.test(phone) || typeof proof !== "string") return false;
  try {
    const payload = jwt.verify(proof, secret, { audience, algorithms: ["HS256"] }) as jwt.JwtPayload;
    if (payload.phone !== phone || !payload.jti) return false;
    // Atomic consumption prevents reuse across requests and server instances.
    const consumed = await prisma.systemSetting.deleteMany({ where: { key: keyFor(payload.jti), value: { gte: new Date().toISOString() } } });
    return consumed.count === 1;
  } catch { return false; }
}
