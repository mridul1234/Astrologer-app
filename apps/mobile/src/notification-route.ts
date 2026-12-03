type NotificationRoute = "/(tabs)/chats" | "/(tabs)/wallet" | "/(tabs)/home" | `/chat/${string}`;

export function notificationRoute(payload: unknown): NotificationRoute {
  const data = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  if (["chat_message", "astrologer_joined", "chat_cancelled"].includes(String(data.type))) {
    if (typeof data.sessionId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(data.sessionId)) {
      return `/chat/${data.sessionId}`;
    }
    return "/(tabs)/chats";
  }
  if (data.type === "wallet_recharge_success") return "/(tabs)/wallet";
  if (data.type === "intro_pass_success") return "/(tabs)/chats";
  // Never navigate to an arbitrary URL or route supplied in a push payload.
  return "/(tabs)/home";
}
