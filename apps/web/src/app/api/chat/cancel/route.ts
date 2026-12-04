import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@astrology/db";
import { getRequestUser } from "@/lib/mobile-auth";
import { sendPushToUsers } from "@/lib/push-notifications";
import { notifySafetyEnd } from "@/lib/chat-safety";

/**
 * POST /api/chat/cancel
 * Cancels a session before it starts billing:
 * - astrologer rejects an incoming request
 * - user leaves the waiting screen before the astrologer joins
 */
export async function POST(req: NextRequest) {
  const session = await getRequestUser(req);
  if (!session?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { sessionId } = await req.json().catch(() => ({}));
  if (typeof sessionId !== "string" || !sessionId) {
    return NextResponse.json({ error: "sessionId required" }, { status: 400 });
  }

  const chatSession = await prisma.chatSession.findUnique({
    where: { id: sessionId },
    include: {
      user: true,
      astrologer: { select: { userId: true } },
    },
  });

  if (!chatSession) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  const isUser = chatSession.userId === session.id;
  const isAstrologer = chatSession.astrologer.userId === session.id;
  if (!isUser && !isAstrologer) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (chatSession.status !== "ACTIVE") {
    return NextResponse.json({ error: "Session already ended" }, { status: 400 });
  }

  const cancelled = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "ChatSession" WHERE id = ${sessionId} FOR UPDATE`;
    const current = await tx.chatSession.findUniqueOrThrow({ where: { id: sessionId } });
    if (current.status !== "ACTIVE") return false;
    const messages = await tx.message.count({ where: { sessionId } });
    const debit = await tx.transaction.findFirst({ where: { userId: current.userId, type: "DEBIT", reason: { in: [`Chat - session ${sessionId}`, `Intro Chat Pass minute - session ${sessionId}`] } } });
    if (current.totalCost > 0 || messages || debit) return false;
    await tx.chatSession.update({ where: { id: sessionId }, data: { status: "ENDED", endedAt: new Date() } });
    await tx.message.deleteMany({ where: { sessionId } });
    await tx.transaction.create({ data: { userId: current.userId, amount: 0, type: "CREDIT", reason: isUser ? "Chat cancelled by user before astrologer joined (no charge)" : "Chat cancelled by astrologer (no charge)" } });
    return true;
  }, { timeout: 15000 });
  if (!cancelled) {
    return NextResponse.json(
      { error: "Session has already started and cannot be cancelled." },
      { status: 409 }
    );
  }

  await notifySafetyEnd([sessionId]);

  const recipientId = isUser ? chatSession.astrologer.userId : chatSession.userId;
  await sendPushToUsers([recipientId], {
    title: "Chat cancelled",
    body: isUser ? "The user cancelled before the session started." : "The astrologer could not join this session.",
    data: { type: "chat_cancelled", sessionId },
  }).catch((error) => console.error("[chat/cancel] Push notification error:", error));

  return NextResponse.json({ success: true, message: "Session cancelled" });
}
