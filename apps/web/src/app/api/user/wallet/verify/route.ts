import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@astrology/db";
import { getRequestUser } from "@/lib/mobile-auth";
import { sendPushToUsers } from "@/lib/push-notifications";
import crypto from "crypto";
import Razorpay from "razorpay";

export async function POST(req: NextRequest) {
  const session = await getRequestUser(req);
  if (!session?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body || {};
  if (typeof razorpay_order_id !== "string" || !/^order_[A-Za-z0-9]+$/.test(razorpay_order_id)
    || typeof razorpay_payment_id !== "string" || !/^pay_[A-Za-z0-9]+$/.test(razorpay_payment_id)
    || typeof razorpay_signature !== "string" || !/^[a-f0-9]{64}$/i.test(razorpay_signature)) {
    return NextResponse.json({ error: "Invalid payment details" }, { status: 400 });
  }
  if (!process.env.RAZORPAY_KEY_SECRET || !process.env.RAZORPAY_KEY_ID) {
    return NextResponse.json({ error: "Payment service is unavailable" }, { status: 503 });
  }

  // Cryptographic signature verification
  const expectedSignature = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest("hex");

  if (!crypto.timingSafeEqual(Buffer.from(expectedSignature, "hex"), Buffer.from(razorpay_signature, "hex"))) {
    return NextResponse.json({ error: "Invalid payment signature" }, { status: 400 });
  }

  const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID!,
    key_secret: process.env.RAZORPAY_KEY_SECRET!,
  });
  let order;
  let payment;
  try {
    [order, payment] = await Promise.all([
      razorpay.orders.fetch(razorpay_order_id),
      razorpay.payments.fetch(razorpay_payment_id),
    ]);
  } catch {
    return NextResponse.json({ error: "Could not confirm payment. Please retry verification." }, { status: 502 });
  }
  if (payment.order_id !== razorpay_order_id || payment.currency !== "INR" || order.currency !== "INR"
    || Number(payment.amount) !== Number(order.amount) || payment.status !== "captured"
    || Number(payment.amount_refunded || 0) !== 0) {
    return NextResponse.json({ error: "Payment is not a matching captured INR payment" }, { status: 409 });
  }
  const amountNum = Number(order.amount) / 100;
  const isIntroChatPass = order.notes?.purpose === "intro_chat_pass";

  if (order.notes?.userId !== session.id) {
    return NextResponse.json({ error: "This payment belongs to another account" }, { status: 403 });
  }
  if (isIntroChatPass && amountNum !== 1) {
    return NextResponse.json({ error: "Invalid intro chat pass amount" }, { status: 400 });
  }
  if (!Number.isFinite(amountNum) || !Number.isInteger(Number(order.amount)) || amountNum > 100000
    || (!isIntroChatPass && amountNum < 10)) {
    return NextResponse.json({ error: "Invalid wallet top-up amount" }, { status: 400 });
  }

  // Check if this order has already been processed (idempotency)
  const existing = await prisma.transaction.findFirst({
    where: { referenceId: razorpay_order_id },
  });
  if (existing) {
    if (existing.userId !== session.id) return NextResponse.json({ error: "Payment belongs to another account" }, { status: 403 });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: session.id } });
    return NextResponse.json({ success: true, alreadyProcessed: true, balance: user.walletBalance, introMinutesLeft: user.freeMinutesLeft });
  }

  try {
    const user = await prisma.$transaction(async tx => {
      // Serialize retries before checking the unique gateway order reference.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${session.id} FOR UPDATE`;
      const processed = await tx.transaction.findUnique({ where: { referenceId: razorpay_order_id } });
      if (processed) return tx.user.findUniqueOrThrow({ where: { id: session.id } });
      if (isIntroChatPass) {
        const claimedOffer = await tx.user.updateMany({
          where: { id: session.id, introOfferUsed: false },
          data: { freeMinutesLeft: { increment: 3 }, introOfferUsed: true },
        });
        if (claimedOffer.count !== 1) throw new Error("INTRO_OFFER_USED");
        const updatedUser = await tx.user.findUniqueOrThrow({ where: { id: session.id } });
        await tx.transaction.create({
          data: {
            userId: session.id,
            amount: amountNum,
            type: "CREDIT",
            reason: `Rs 1 Intro Chat Pass - 3 minutes unlocked (${razorpay_payment_id})`,
            referenceId: razorpay_order_id,
          },
        });
        return updatedUser;
      }

      const updatedUser = await tx.user.update({
        where: { id: session.id },
        data: { walletBalance: { increment: amountNum } },
      });
      await tx.transaction.create({
        data: {
          userId: session.id,
          amount: amountNum,
          type: "CREDIT",
          reason: `Wallet top-up via Razorpay (${razorpay_payment_id})`,
          referenceId: razorpay_order_id,
        },
      });
      return updatedUser;
    });

    await sendPushToUsers([session.id], {
      title: isIntroChatPass ? "Intro chat pass unlocked" : "Wallet recharge successful",
      body: isIntroChatPass
        ? "Your Rs 1 intro pass is ready. You can start your 3-minute chat now."
        : `Rs ${amountNum} has been added to your AstroWalla wallet.`,
      data: { type: isIntroChatPass ? "intro_pass_success" : "wallet_recharge_success" },
    }).catch((error) => console.error("[wallet/verify] Push notification error:", error));

    return NextResponse.json({
      success: true,
      balance: user.walletBalance,
      introMinutesLeft: user.freeMinutesLeft,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INTRO_OFFER_USED") {
      return NextResponse.json({ error: "This one-time intro offer has already been used" }, { status: 409 });
    }
    throw error;
  }
}
