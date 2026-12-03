import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@astrology/db";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { createWebLoginProof } from "@/lib/web-login-proof";
import { createMobileAccessToken } from "@/lib/mobile-auth";
import { normalizeIndianPhoneNumber } from "@/lib/vobiz";
import { getPlayReviewUser, isPlayReviewPhone, verifyPlayReviewChallenge } from "@/lib/play-review-access";

const BASE_URL = "https://cpaas.messagecentral.com";
const CUSTOMER_ID = process.env.MC_CUSTOMER_ID!;
const MC_EMAIL = process.env.MC_EMAIL!;
const MC_PASSWORD = process.env.MC_PASSWORD!;

async function getMCAuthToken(): Promise<string> {
  const base64Pass = Buffer.from(MC_PASSWORD).toString("base64");
  const url = `${BASE_URL}/auth/v1/authentication/token?country=IN&customerId=${CUSTOMER_ID}&email=${encodeURIComponent(MC_EMAIL)}&key=${base64Pass}&scope=NEW`;

  const res = await fetch(url, {
    method: "GET",
    headers: { accept: "*/*" },
    cache: "no-store",
  });

  if (!res.ok) throw new Error("Failed to get MC auth token");
  const data = await res.json();
  if (!data.token) throw new Error("MC auth token missing");
  return data.token as string;
}

/**
 * POST /api/auth/otp/verify
 * Body: { phone: "9876543210", verificationId: "...", otp: "123456" }
 * Validates OTP with Message Central.
 * On success: upserts the user in DB and returns success + their DB role.
 */
export async function POST(req: NextRequest) {
  try {
    const { phone, verificationId, otp, client, name } = await req.json();

    if (typeof phone !== "string" || !/^\d{10}$/.test(phone)
      || typeof verificationId !== "string" || !verificationId || verificationId.length > 2048
      || typeof otp !== "string" || !/^\d{4}$/.test(otp)) {
      return NextResponse.json(
        { error: "phone, verificationId, and otp are required." },
        { status: 400 }
      );
    }

    if (isPlayReviewPhone(phone)) {
      if (!await verifyPlayReviewChallenge(phone, verificationId, otp, client)) {
        return NextResponse.json({ error: "Invalid login code or too many attempts. Try again later." }, { status: 401 });
      }
      const user = await getPlayReviewUser(phone);
      return NextResponse.json({
        success: true, phone,
        accessToken: createMobileAccessToken({ id: user.id, role: user.role }),
        user: { id: user.id, name: user.name, role: user.role },
      });
    }

    const authToken = await getMCAuthToken();

    const validateUrl = `${BASE_URL}/verification/v3/validateOtp?${new URLSearchParams({ countryCode: "91", mobileNumber: phone, verificationId, customerId: CUSTOMER_ID, code: otp })}`;

    const validateRes = await fetch(validateUrl, {
      method: "GET",
      headers: {
        accept: "*/*",
        authToken,
      },
      cache: "no-store",
    });

    const validateData = await validateRes.json();

    // MC response: verificationStatus === 'VERIFICATION_COMPLETED' on success
    const isVerified =
      validateData?.data?.verificationStatus === "VERIFICATION_COMPLETED" ||
      validateData?.message === "VERIFICATION_COMPLETED";

    if (!isVerified) {
      return NextResponse.json(
        {
          error:
            validateData?.data?.errorMessage ||
            validateData?.message ||
            "Invalid OTP. Please try again.",
        },
        { status: 401 }
      );
    }

    // OTP is valid — user creation is handled by NextAuth signIn callback
    if (client === "astrologer-mobile") {
      const normalizedPhone = normalizeIndianPhoneNumber(phone);
      const email = `${phone}@astrowalla.com`;
      const user = await prisma.user.findFirst({
        where: {
          role: "ASTROLOGER",
          OR: [
            { email },
            { astrologerProfile: { phoneNumber: normalizedPhone } },
          ],
        },
        include: { astrologerProfile: true },
      });

      if (!user?.astrologerProfile) {
        return NextResponse.json(
          { error: "No astrologer account is linked with this phone number." },
          { status: 403 }
        );
      }

      return NextResponse.json({
        success: true,
        phone,
        accessToken: createMobileAccessToken({ id: user.id, role: user.role }),
        user: { id: user.id, name: user.name, role: user.role },
      });
    }

    if (client === "mobile") {
      const email = `${phone}@astrowalla.com`;
      let user = await prisma.user.findUnique({ where: { email } });
      if (!user) {
        user = await prisma.user.create({
          data: {
            name: name?.trim() || phone,
            email,
            password: await bcrypt.hash(randomBytes(32).toString("hex"), 10),
            role: "USER",
          },
        });
      }
      if (user.role !== "USER") return NextResponse.json({ error: "Please use the staff login for this account." }, { status: 403 });
      return NextResponse.json({
        success: true,
        phone,
        accessToken: createMobileAccessToken({ id: user.id, role: user.role }),
        user: { id: user.id, name: user.name, role: user.role },
      });
    }

    return NextResponse.json({ success: true, phone, loginProof: await createWebLoginProof(phone) });
  } catch (err) {
    console.error("OTP verify route error:", err);
    return NextResponse.json(
      { error: "Internal server error while verifying OTP." },
      { status: 500 }
    );
  }
}
