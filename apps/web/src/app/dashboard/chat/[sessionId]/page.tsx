"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { io, Socket } from "socket.io-client";
import VedicLoader from "../../../../components/VedicLoader";

interface Message {
  id: string;
  senderId: string;
  content: string;
  createdAt: Date;
  isMe: boolean;
}

type ParsedMessage = { type: "text"; text: string } | { type: "image"; uri: string };

function parseMessageContent(content: string): ParsedMessage {
  try {
    const parsed = JSON.parse(content) as { type?: string; uri?: string };
    if (parsed.type === "image" && typeof parsed.uri === "string" && parsed.uri.startsWith("data:image/")) {
      return { type: "image", uri: parsed.uri };
    }
  } catch {
    // Older messages are stored as plain text.
  }
  return { type: "text", text: content };
}

const WALLET_PACKS = [
  { amount: 30, label: "Rs 30", hint: "Quick top-up" },
  { amount: 50, label: "Rs 50", hint: "Popular" },
  { amount: 100, label: "Rs 100", hint: "Longer chat" },
];

declare global {
  interface Window {
    Razorpay: any;
  }
}

// Fixed star positions to avoid hydration mismatch
const STARS = [
  { top: 8, left: 12, size: 2, delay: 0, dur: 3.2 },
  { top: 15, left: 78, size: 1.5, delay: 1.1, dur: 2.8 },
  { top: 23, left: 45, size: 2.5, delay: 0.5, dur: 4.1 },
  { top: 31, left: 91, size: 1, delay: 2.2, dur: 3.6 },
  { top: 42, left: 6, size: 2, delay: 0.8, dur: 2.5 },
  { top: 55, left: 33, size: 1.5, delay: 1.7, dur: 3.9 },
  { top: 67, left: 88, size: 2, delay: 0.3, dur: 2.7 },
  { top: 72, left: 55, size: 1, delay: 2.9, dur: 4.3 },
  { top: 81, left: 19, size: 2.5, delay: 0.6, dur: 3.1 },
  { top: 88, left: 73, size: 1.5, delay: 1.4, dur: 2.9 },
  { top: 5, left: 60, size: 1, delay: 3.1, dur: 3.8 },
  { top: 48, left: 97, size: 2, delay: 0.2, dur: 2.6 },
  { top: 35, left: 70, size: 1.5, delay: 1.9, dur: 4.0 },
  { top: 62, left: 42, size: 2.5, delay: 0.7, dur: 3.3 },
  { top: 19, left: 25, size: 1, delay: 2.5, dur: 2.4 },
  { top: 76, left: 8, size: 2, delay: 1.2, dur: 3.7 },
  { top: 93, left: 50, size: 1.5, delay: 0.4, dur: 4.2 },
  { top: 28, left: 83, size: 1, delay: 2.8, dur: 2.8 },
  { top: 58, left: 17, size: 2, delay: 1.6, dur: 3.5 },
  { top: 85, left: 37, size: 1.5, delay: 0.9, dur: 2.3 },
];

const ZODIAC = ["♈","♉","♊","♋","♌","♍","♎","♏","♐","♑","♒","♓"];

export default function UserChatPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const router = useRouter();

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [balance, setBalance] = useState(0);
  const [freeMinutesLeft, setFreeMinutesLeft] = useState(0);
  const [isFreeMinute, setIsFreeMinute] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [ended, setEnded] = useState(false);
  const [duration, setDuration] = useState(0);
  const [connected, setConnected] = useState(false);
  const [astrologerJoined, setAstrologerJoined] = useState(false);
  const [, setWaitingTimeLeft] = useState(600);
  const [waitTimeOver, setWaitTimeOver] = useState(false);
  const [astrologerName, setAstrologerName] = useState("Astrologer");
  const [astrologerId, setAstrologerId] = useState("");
  const [rate, setRate] = useState(0);
  const [myUserId, setMyUserId] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  // billingStarted = server has confirmed both parties in room and billing is live.
  // Keeps the display timer perfectly in sync with actual server-side charges.
  const [billingStarted, setBillingStarted] = useState(false);

  const [rating, setRating] = useState(0);
  const [hoverRating, setHoverRating] = useState(0);
  const [comment, setComment] = useState("");
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);
  const [reviewSubmitted, setReviewSubmitted] = useState(false);
  const [latestMsgId, setLatestMsgId] = useState<string | null>(null);
  const [selectedTopUp, setSelectedTopUp] = useState(50);
  const [customTopUp, setCustomTopUp] = useState("");
  const [paying, setPaying] = useState(false);
  const [paymentSuccess, setPaymentSuccess] = useState<string | null>(null);
  const [continuingSession, setContinuingSession] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const endedRef = useRef(false);
  const astrologerJoinedRef = useRef(false);
  const billingStartedRef = useRef(false);

  useEffect(() => {
    endedRef.current = ended;
    if (ended) { setMessages([]); setInput(""); setIsTyping(false); }
  }, [ended]);
  useEffect(() => { astrologerJoinedRef.current = astrologerJoined; }, [astrologerJoined]);
  useEffect(() => { billingStartedRef.current = billingStarted; }, [billingStarted]);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  const endSessionEarly = useCallback(() => {
    if (socketRef.current) socketRef.current.emit("end_session", { sessionId });
    setEnded(true);
    router.push("/dashboard");
  }, [sessionId, router]);

  useEffect(() => { scrollToBottom(); }, [messages, scrollToBottom]);
  useEffect(() => {
    if (ended && (reviewSubmitted || !astrologerJoined)) scrollToBottom();
  }, [ended, reviewSubmitted, astrologerJoined, scrollToBottom]);

  useEffect(() => {
    // Only tick when billing is officially confirmed by the server
    if (ended || !connected || !billingStarted) return;
    timerRef.current = setInterval(() => setDuration((d) => d + 1), 1000);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [ended, connected, billingStarted]);

  useEffect(() => {
    if (ended || astrologerJoined) return;
    const interval = setInterval(() => {
      setWaitingTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          setWaitTimeOver(true);
          if (socketRef.current) socketRef.current.emit("end_session", { sessionId });
          fetch("/api/chat/cancel", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId }),
            keepalive: true,
          }).catch(() => {});
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [ended, astrologerJoined, sessionId]);

  useEffect(() => {
    let socket: Socket;
    async function init() {
      try {
        // Run all 3 fetches in parallel — none depend on each other's response
        const [sessionRes, profileRes, tokenRes] = await Promise.all([
          fetch(`/api/chat/session/${sessionId}`),
          fetch("/api/user/profile"),
          fetch("/api/chat/socket-token"),
        ]);

        if (!sessionRes.ok) { setStatus("error"); return; }

        const [sessionData, profile, tokenData] = await Promise.all([
          sessionRes.json(),
          profileRes.json(),
          tokenRes.json(),
        ]);

        setAstrologerName(sessionData.astrologer?.user?.name || "Astrologer");
        setAstrologerId(sessionData.astrologer?.id || "");
        setRate(sessionData.astrologer?.ratePerMin || 0);
        if (sessionData.review) setReviewSubmitted(true);
        setBalance(sessionData.user?.walletBalance || 0);
        if (sessionData.status === "ENDED") setEnded(true);

        // Use startedAt (which is reset on every "Continue") as the epoch for this session.
        // Messages before this timestamp are from a previous conversation — ignore them
        // for determining astrologer join status.
        const startedAtMs = new Date(sessionData.startedAt).getTime();
        const rem = Math.max(0, 600 - Math.floor((Date.now() - startedAtMs) / 1000));
        setWaitingTimeLeft(rem);
        if (rem === 0 && sessionData.status !== "ENDED") setWaitTimeOver(true);

        // If billing was already running before this page load (reconnect / rejoin),
        // seed billingStarted so the timer resumes immediately.
        if ((sessionData.totalCost || 0) > 0 && sessionData.status !== "ENDED") {
          setBillingStarted(true);
        }

        const uid = profile?.id;
        if (uid) setMyUserId(uid);
        if (profile?.freeMinutesLeft !== undefined) {
          setFreeMinutesLeft(profile.freeMinutesLeft);
          setIsFreeMinute(profile.freeMinutesLeft > 0);
        }

        // Only count messages created AFTER this session's startedAt as "current".
        // Old messages from a prior continuation would otherwise falsely indicate
        // that the astrologer has already joined the new request.
        const currentMessages = (sessionData.messages ?? []).filter(
          (m: { createdAt: string }) => new Date(m.createdAt).getTime() >= startedAtMs
        );

        if (currentMessages.length > 0) {
          setAstrologerJoined(true);
          const mapped = currentMessages.map((m: { id: string; senderId: string; content: string; createdAt: string }) => ({
            id: m.id, senderId: m.senderId, content: m.content,
            createdAt: new Date(m.createdAt), isMe: m.senderId === uid,
          }));
          setMessages(mapped);
          setLatestMsgId(mapped[mapped.length - 1]?.id || null);
        }

        // Socket token already fetched — connect immediately
        const { token } = tokenData;
        const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:3001";
        socket = io(SOCKET_URL, { auth: { token }, transports: ["websocket"], timeout: 60000, reconnection: true, reconnectionAttempts: 10, reconnectionDelay: 2000 });
        socketRef.current = socket;

        socket.on("connect", () => { setConnected(true); setStatus("ready"); socket.emit("join_session", { sessionId }); });
        socket.on("connect_error", () => setConnected(false));
        socket.on("disconnect", () => setConnected(false));

        socket.on("receive_message", (msg: { id: string; senderId: string; content: string; createdAt: string }) => {
          if (endedRef.current) return;
          setMyUserId((uid) => {
            const isMe = msg.senderId === uid;
            setMessages((prev) => {
              if (prev.some((m) => m.id === msg.id)) return prev;
              const next = [...prev, { ...msg, createdAt: new Date(msg.createdAt), isMe }];
              setLatestMsgId(msg.id);
              return next;
            });
            return uid;
          });
        });

        socket.on("user_typing", ({ isTyping: t }: { isTyping: boolean }) => {
          setIsTyping(t);
          if (t) { if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current); typingTimeoutRef.current = setTimeout(() => setIsTyping(false), 3000); }
        });
        socket.on("balance_update", ({ balance: b, freeMinutesLeft: fml, isFreeMinute: ifm }: { balance: number; freeMinutesLeft?: number; isFreeMinute?: boolean }) => {
          setBalance(b);
          if (fml !== undefined) setFreeMinutesLeft(fml);
          if (ifm !== undefined) setIsFreeMinute(ifm);
        });
        socket.on("session_ended", () => { setEnded(true); if (timerRef.current) clearInterval(timerRef.current); });
        socket.on("astrologer_joined", () => setAstrologerJoined(true));
        // Authoritative signal from server: billing is live, start display timer
        socket.on("billing_started", () => setBillingStarted(true));
        socket.on("session_cancelled", () => {
          setEnded(true);
          if (timerRef.current) clearInterval(timerRef.current);
          setMessages((prev) => [...prev, { id: "cancelled-notice", senderId: "system", content: "The astrologer has declined this session. You have not been charged.", createdAt: new Date(), isMe: false }]);
        });

        const pollWait = setInterval(async () => {
          if (astrologerJoined || ended) { clearInterval(pollWait); return; }
          try {
            const r = await fetch(`/api/chat/session/${sessionId}`);
            if (!r.ok) return;
            const d = await r.json();
            if (d.status === "ENDED") { setEnded(true); clearInterval(pollWait); }
            else {
              // Only count messages from the current session epoch (after startedAt)
              const epochMs = new Date(d.startedAt).getTime();
              const newMsgs = (d.messages ?? []).filter(
                (m: { createdAt: string }) => new Date(m.createdAt).getTime() >= epochMs
              );
              if (newMsgs.length > 0) { setAstrologerJoined(true); clearInterval(pollWait); }
            }
          } catch { /* ignore */ }
        }, 5000);

      } catch (err) { console.error(err); setStatus("error"); }
    }
    init();
    return () => {
      if (!endedRef.current && !astrologerJoinedRef.current && !billingStartedRef.current) {
        fetch("/api/chat/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId }),
          keepalive: true,
        }).catch(() => {});
      }
      if (socketRef.current) { socketRef.current.disconnect(); socketRef.current = null; }
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [sessionId]);

  useEffect(() => {
    fetch("/api/user/profile").then(r => r.json()).then(d => { if (d?.id) setMyUserId(d.id); }).catch(() => {});
  }, []);

  function sendMessage() {
    if (!input.trim() || ended || !socketRef.current) return;
    socketRef.current.emit("send_message", { sessionId, content: input.trim() });
    socketRef.current.emit("typing", { sessionId, isTyping: false });
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "56px";
  }

  function handleTyping(text: string) {
    setInput(text);
    if (!socketRef.current) return;
    socketRef.current.emit("typing", { sessionId, isTyping: text.length > 0 });
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    if (text.length > 0) typingTimeoutRef.current = setTimeout(() => { socketRef.current?.emit("typing", { sessionId, isTyping: false }); }, 1500);
  }

  const submitReview = async () => {
    if (rating === 0) return;
    setIsSubmittingReview(true);
    try {
      const res = await fetch("/api/chat/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, astrologerId, rating, comment }) });
      if (res.ok) setReviewSubmitted(true);
    } catch (e) { console.error(e); } finally { setIsSubmittingReview(false); }
  };

  const loadRazorpayScript = () =>
    new Promise<boolean>((resolve) => {
      if (document.getElementById("razorpay-script")) return resolve(true);
      const script = document.createElement("script");
      script.id = "razorpay-script";
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });

  async function handleRecharge(amount: number) {
    if (!amount || amount < 10) {
      alert("Minimum recharge amount is Rs 10.");
      return;
    }

    setPaying(true);
    setPaymentSuccess(null);

    const loaded = await loadRazorpayScript();
    if (!loaded) {
      alert("Failed to load payment gateway. Please check your connection.");
      setPaying(false);
      return;
    }

    try {
      const res = await fetch("/api/user/wallet/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      const order = await res.json();

      if (!res.ok) {
        alert(order.error || "Failed to create order.");
        setPaying(false);
        return;
      }

      const options = {
        key: order.keyId,
        amount: order.amount * 100,
        currency: order.currency,
        name: "AstroWalla",
        description: "Wallet Top-up",
        order_id: order.orderId,
        handler: async (response: any) => {
          const verifyRes = await fetch("/api/user/wallet/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              amount,
            }),
          });
          const verified = await verifyRes.json();
          if (verifyRes.ok) {
            setBalance(Number(verified.balance ?? balance + amount));
            setPaymentSuccess(`Rs ${amount} added. You can continue your chat now.`);
          } else {
            alert(verified.error || "Payment verification failed.");
          }
          setPaying(false);
        },
        theme: { color: "#f5c842" },
        modal: {
          ondismiss: () => setPaying(false),
        },
      };

      const rzp = new window.Razorpay(options);
      rzp.open();
    } catch (err) {
      console.error(err);
      alert("Something went wrong. Please try again.");
      setPaying(false);
    }
  }

  async function continueSession() {
    if (!astrologerId || continuingSession) return;
    setContinuingSession(true);
    try {
      const res = await fetch("/api/chat/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ astrologerId }),
      });
      const data = await res.json();
      if (res.status === 402) {
        alert(data.error || "Please add wallet balance to continue.");
        return;
      }
      if (!res.ok) {
        alert(data.error || "Could not continue this session.");
        return;
      }
      window.location.href = `/dashboard/chat/${data.sessionId}`;
    } catch (err) {
      console.error(err);
      alert("Something went wrong. Please try again.");
    } finally {
      setContinuingSession(false);
    }
  }

  function handleEndSession() {
    if (!socketRef.current) return;
    socketRef.current.emit("end_session", { sessionId });
    setEnded(true);
    if (timerRef.current) clearInterval(timerRef.current);
    setMessages((prev) => [...prev, { id: "ended-local", senderId: "system", content: `Session ended · ${Math.floor(duration / 60)}m ${duration % 60}s`, createdAt: new Date(), isMe: false }]);
  }

  const formatTime = (date: Date) => date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const formatDuration = (secs: number) => `${Math.floor(secs / 60).toString().padStart(2, "0")}:${(secs % 60).toString().padStart(2, "0")}`;

  // ─── CSS animations ───────────────────────────────────────────────────────
  const styles = `
    @keyframes twinkle { 0%,100%{opacity:.15;transform:scale(1)} 50%{opacity:.9;transform:scale(1.4)} }
    @keyframes aurora1 { 0%,100%{transform:translate(0,0) scale(1);opacity:.07} 50%{transform:translate(40px,-30px) scale(1.15);opacity:.12} }
    @keyframes aurora2 { 0%,100%{transform:translate(0,0) scale(1);opacity:.06} 50%{transform:translate(-30px,40px) scale(1.2);opacity:.1} }
    @keyframes aurora3 { 0%,100%{transform:translate(0,0) scale(1.05);opacity:.05} 60%{transform:translate(20px,20px) scale(0.95);opacity:.09} }
    @keyframes breatheOm { 0%,100%{opacity:.04;transform:scale(1) rotate(0deg)} 50%{opacity:.07;transform:scale(1.04) rotate(2deg)} }
    @keyframes msgIn { from{opacity:0;transform:translateY(14px) scale(.97)} to{opacity:1;transform:translateY(0) scale(1)} }
    @keyframes msgInMe { from{opacity:0;transform:translateY(14px) scale(.97)} to{opacity:1;transform:translateY(0) scale(1)} }
    @keyframes glowPulse { 0%,100%{box-shadow:0 0 0 0 rgba(255,153,51,0)} 50%{box-shadow:0 0 0 8px rgba(255,153,51,0.18)} }
    @keyframes sendGlow { 0%,100%{box-shadow:0 4px 18px rgba(255,153,51,.35)} 50%{box-shadow:0 4px 30px rgba(255,153,51,.65)} }
    @keyframes dotBounce { 0%,80%,100%{transform:translateY(0);opacity:.6} 40%{transform:translateY(-6px);opacity:1} }
    @keyframes zodiacFloat { 0%,100%{transform:translateY(0) rotate(0deg);opacity:.12} 50%{transform:translateY(-8px) rotate(8deg);opacity:.2} }
    @keyframes ringRotate { to{transform:rotate(360deg)} }
    @keyframes shimmer { 0%{background-position:-200% center} 100%{background-position:200% center} }
    @keyframes connBlink { 0%,100%{box-shadow:0 0 0 0 rgba(52,211,153,0)} 50%{box-shadow:0 0 0 5px rgba(52,211,153,0.25)} }
    .msg-in { animation: msgIn 0.35s cubic-bezier(.34,1.4,.64,1) both; }
    .msg-in-me { animation: msgInMe 0.35s cubic-bezier(.34,1.4,.64,1) both; }
  `;

  if (status === "error") return (
    <div className="flex flex-col h-screen items-center justify-center bg-[#faf8f5] gap-4 text-center p-4">
      <div className="text-6xl">🪐</div>
      <h2 className="text-xl font-cinzel font-bold text-slate-700">Connection Lost</h2>
      <p className="text-slate-400 text-sm">Could not reach the chat server</p>
      <button onClick={() => router.push("/dashboard")} className="mt-2 px-6 py-3 rounded-2xl bg-gradient-to-r from-[#FF9933] to-[#f5c842] text-white font-bold shadow-lg hover:shadow-xl transition-all hover:scale-105">← Dashboard</button>
    </div>
  );

  // ─── Unified waiting screen (covers both initial loading + waiting-for-astrologer) ───
  if ((status === "loading" || !astrologerJoined) && !ended && !waitTimeOver) {
    return (
      <div className="relative flex flex-col items-center justify-center min-h-screen overflow-hidden bg-[#faf8f5]">
        <style>{styles}</style>

        {/* Aurora blobs */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden">
          <div className="absolute top-[10%] left-[20%] w-[500px] h-[500px] rounded-full" style={{ background: "radial-gradient(circle, rgba(255,153,51,1) 0%, transparent 70%)", animation: "aurora1 9s ease-in-out infinite" }} />
          <div className="absolute bottom-[15%] right-[10%] w-[600px] h-[600px] rounded-full" style={{ background: "radial-gradient(circle, rgba(245,200,66,1) 0%, transparent 70%)", animation: "aurora2 12s ease-in-out infinite" }} />
          <div className="absolute top-[50%] left-[50%] w-[400px] h-[400px] rounded-full -translate-x-1/2 -translate-y-1/2" style={{ background: "radial-gradient(circle, rgba(255,200,100,1) 0%, transparent 70%)", animation: "aurora3 7s ease-in-out infinite" }} />
        </div>

        {/* Twinkling stars */}
        {false && STARS.map((s, i) => (
          <div key={i} className="absolute rounded-full bg-[#f5c842] pointer-events-none"
            style={{ top: `${s.top}%`, left: `${s.left}%`, width: s.size, height: s.size, animation: `twinkle ${s.dur}s ease-in-out ${s.delay}s infinite` }} />
        ))}

        {/* Floating zodiac signs */}
        {ZODIAC.map((z, i) => (
          <div key={i} className="absolute font-bold pointer-events-none select-none text-[#FF9933]"
            style={{ fontSize: `${13 + (i % 3) * 5}px`, top: `${8 + (i * 7.5)}%`, left: `${3 + (i * 8)}%`, animation: `zodiacFloat ${4 + i * 0.3}s ease-in-out ${i * 0.4}s infinite` }}>
            {z}
          </div>
        ))}

        {/* Center ॐ */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none" style={{ animation: "breatheOm 6s ease-in-out infinite" }}>
          <span className="text-[#FF9933] font-bold" style={{ fontSize: "280px", lineHeight: 1 }}>ॐ</span>
        </div>

        <div className="relative z-10 bg-white/75 backdrop-blur-2xl border border-white/60 p-10 rounded-3xl flex flex-col items-center text-center max-w-sm w-full shadow-[0_20px_60px_rgba(255,153,51,0.15)]">
          <div className="relative mb-6">
            {/* Rotating ring */}
            <div className="absolute inset-0 rounded-2xl" style={{ background: "conic-gradient(from 0deg, #FF9933, #f5c842, #FF9933)", animation: "ringRotate 3s linear infinite", padding: "2.5px", borderRadius: "18px" }}>
              <div className="w-full h-full bg-white rounded-2xl" />
            </div>
            <div className="relative w-20 h-20 rounded-2xl bg-gradient-to-br from-[#FF9933]/20 to-[#f5c842]/20 flex items-center justify-center text-5xl z-10">
              🔮
            </div>
          </div>

          <h2 className="text-2xl sm:text-3xl font-cinzel font-black text-slate-900 mb-2">
            {status === "loading" ? "Preparing your session" : "Your request is with the astrologer"}
          </h2>
          <p className="text-slate-500 text-sm sm:text-[15px] leading-relaxed mb-3">
            {status === "loading"
              ? "Your kundli is being securely shared with the astrologer."
              : <><strong className="text-[#FF9933]">{astrologerName}</strong> has received the chat request and call alert.</>}
          </p>

          <div className="mb-6 px-4 py-2 bg-[#FF9933]/10 border border-[#FF9933]/20 rounded-full text-[#FF9933] text-xs font-bold animate-pulse shadow-sm">
            Kundli shared • Astrologer notified
          </div>

          {status === "loading" ? (
            // ── Still connecting: pulse rings instead of a countdown ──
            <div className="w-full bg-[#faf8f5] border border-[#f5c842]/25 rounded-2xl px-6 py-6 mb-6 flex flex-col items-center gap-3" style={{ animation: "glowPulse 2.5s ease-in-out infinite" }}>
              <div className="text-[10px] uppercase tracking-widest font-bold text-slate-400">Connecting</div>
              <div className="flex items-center gap-2">
                {[0, 0.2, 0.4].map((d, i) => (
                  <span key={i} className="w-3 h-3 rounded-full bg-gradient-to-b from-[#f5c842] to-[#FF9933]"
                    style={{ animation: `dotBounce 1.2s ease-in-out ${d}s infinite` }} />
                ))}
              </div>
            </div>
          ) : (
            // Connected: show a calm waiting state without exposing the long timeout.
            <div className="w-full bg-[#faf8f5] border border-[#f5c842]/25 rounded-2xl px-6 py-4 mb-6" style={{ animation: "glowPulse 2.5s ease-in-out infinite" }}>
              <div className="text-[10px] uppercase tracking-widest font-bold text-slate-400 mb-3">Request window active</div>
              <div className="grid grid-cols-3 gap-2 text-left">
                {["Kundli shared", "Astrologer alerted", "Waiting to join"].map((label, i) => (
                  <div key={label} className="rounded-xl bg-white border border-slate-100 px-3 py-3">
                    <div className={`mb-1 h-2 w-2 rounded-full ${i < 2 ? "bg-emerald-500" : "bg-[#FF9933] animate-pulse"}`} />
                    <div className="text-[10px] font-bold leading-tight text-slate-600">{label}</div>
                  </div>
                ))}
              </div>
              <div className="mt-4 h-2 overflow-hidden rounded-full bg-orange-100">
                <div className="h-full w-2/3 rounded-full bg-gradient-to-r from-[#FF9933] via-[#f5c842] to-[#FF9933]" style={{ backgroundSize: "200% 100%", animation: "shimmer 2s linear infinite" }} />
              </div>
            </div>
          )}

          <div className="w-full rounded-2xl border border-orange-100 bg-orange-50/60 px-4 py-3 mb-5 text-left">
            <div className="text-[10px] uppercase tracking-widest font-black text-orange-500 mb-1">Make this session count</div>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Think of one clear question while we connect you. Specific questions usually get clearer guidance.
            </p>
          </div>

          {status !== "loading" && (
            <div className="flex items-center gap-2 mb-6">
              {[0, 0.2, 0.4].map((d, i) => (
                <span key={i} className="w-2.5 h-2.5 rounded-full bg-gradient-to-b from-[#f5c842] to-[#FF9933]"
                  style={{ animation: `dotBounce 1.2s ease-in-out ${d}s infinite` }} />
              ))}
            </div>
          )}

          <button onClick={endSessionEarly} className="text-slate-400 hover:text-red-400 text-sm transition-colors underline underline-offset-4">Cancel session</button>
        </div>
      </div>
    );
  }

  if (!astrologerJoined && waitTimeOver) return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-[#faf8f5] p-4 text-center gap-4">
      <div className="text-6xl">⌛</div>
      <h2 className="text-xl font-cinzel font-bold text-slate-700">Astrologer Unavailable</h2>
      <p className="text-slate-400 text-sm max-w-xs">Astrologer could not join in time. Session cancelled — you were not charged.</p>
      <button onClick={() => router.push("/dashboard")} className="px-6 py-3 rounded-2xl bg-gradient-to-r from-[#FF9933] to-[#f5c842] text-white font-bold shadow-lg hover:scale-105 transition-all">← Dashboard</button>
    </div>
  );

  // ─── Active chat ───────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-screen overflow-hidden bg-[#fff9ef]" style={{ fontFamily: "'Inter', sans-serif" }}>
      <style>{styles}</style>

      {/* ── REVIEW OVERLAY ── */}
      {ended && astrologerJoined && !reviewSubmitted && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(250,248,245,0.85)", backdropFilter: "blur(16px)" }}>
          {/* Stars in background of overlay */}
          {STARS.slice(0, 10).map((s, i) => (
            <div key={i} className="absolute rounded-full bg-[#f5c842] pointer-events-none"
              style={{ top: `${s.top}%`, left: `${s.left}%`, width: s.size, height: s.size, animation: `twinkle ${s.dur}s ease-in-out ${s.delay}s infinite` }} />
          ))}
          <div className="relative z-10 bg-white border border-[#f5c842]/20 p-8 rounded-3xl w-full max-w-md flex flex-col items-center shadow-[0_20px_60px_rgba(255,153,51,0.15)]">
            <div className="text-5xl mb-3" style={{ animation: "zodiacFloat 3s ease-in-out infinite" }}>⭐</div>
            <h2 className="text-2xl font-cinzel font-extrabold text-slate-800 mb-1">Rate Your Session</h2>
            <p className="text-slate-500 text-sm mb-5 text-center">How was your consultation with <strong className="text-[#FF9933]">{astrologerName}</strong>?</p>

            <div className="bg-[#faf8f5] border border-slate-100 rounded-2xl p-4 mb-5 w-full text-sm">
              <div className="flex justify-between mb-1.5">
                <span className="text-slate-400 font-bold uppercase tracking-wider text-[10px]">Duration</span>
                <span className="text-slate-700 font-bold">{Math.floor(duration / 60)}m {duration % 60}s</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400 font-bold uppercase tracking-wider text-[10px]">Total Cost</span>
                <span className="text-[#FF9933] font-extrabold font-cinzel text-lg">₹{(Math.max(1, Math.ceil(duration / 60)) * rate).toFixed(0)}</span>
              </div>
            </div>

            <div className="flex gap-3 mb-5">
              {[1, 2, 3, 4, 5].map((star) => (
                <button key={star} onMouseEnter={() => setHoverRating(star)} onMouseLeave={() => setHoverRating(0)} onClick={() => setRating(star)}
                  className="text-4xl transition-all focus:outline-none"
                  style={{ transform: star <= (hoverRating || rating) ? "scale(1.3)" : "scale(1)", filter: star <= (hoverRating || rating) ? "drop-shadow(0 0 6px rgba(245,200,66,0.7))" : "none" }}>
                  <span className={star <= (hoverRating || rating) ? "text-[#f5c842]" : "text-slate-200"}>★</span>
                </button>
              ))}
            </div>

            <textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Share your experience (optional)…"
              className="w-full bg-[#faf8f5] border border-slate-200 rounded-2xl p-4 text-slate-800 placeholder:text-slate-400 resize-none focus:outline-none focus:border-[#f5c842]/50 focus:ring-2 focus:ring-[#f5c842]/15 mb-5 font-medium text-sm" rows={3} />

            <div className="flex w-full gap-3">
              <button onClick={() => setReviewSubmitted(true)} className="flex-1 py-3.5 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-500 transition-colors text-sm font-bold">Skip</button>
              <button disabled={rating === 0 || isSubmittingReview} onClick={submitReview}
                className="flex-1 py-3.5 rounded-2xl bg-gradient-to-r from-[#FF9933] to-[#f5c842] text-white disabled:opacity-50 text-sm font-extrabold shadow-md hover:shadow-[0_4px_24px_rgba(255,153,51,0.4)] hover:scale-[1.02] transition-all">
                {isSubmittingReview ? "Submitting…" : "Submit ✨"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── HEADER ── */}
      <header className="shrink-0 z-20 bg-white border-b border-slate-200">
        {/* Shimmer line */}
        <div className="hidden absolute bottom-0 left-0 right-0 h-[1.5px] pointer-events-none"
          style={{ background: "linear-gradient(90deg, transparent, rgba(245,200,66,0.6), rgba(255,153,51,0.4), transparent)", backgroundSize: "200% 100%", animation: "shimmer 3s linear infinite" }} />

        <div className="flex items-center justify-between px-4 py-3 gap-3 max-w-5xl mx-auto">
          {/* Left: back + avatar + name — flex-1 + min-w-0 ensures name truncates before pushing right side off */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button onClick={() => router.push("/dashboard")} aria-label="Back to astrologers" className="w-10 h-10 rounded-full border-2 border-[#ff8b38] flex items-center justify-center text-[#ff8b38] hover:bg-orange-50 transition-colors text-xl font-bold shrink-0">
              ←
            </button>
            <div className="relative shrink-0">
              <div className="w-11 h-11 rounded-full bg-orange-50 border-2 border-[#ff8b38] flex items-center justify-center text-xl shadow-sm"
                style={{ animation: connected ? "glowPulse 3s ease-in-out infinite" : "none" }}>
                🧘
              </div>
              <span className={`absolute -bottom-1 -right-1 w-3 h-3 sm:w-3.5 sm:h-3.5 rounded-full border-2 border-white ${connected ? "bg-emerald-400" : "bg-red-400"}`}
                style={connected ? { animation: "connBlink 2s ease-in-out infinite" } : {}} />
            </div>
            <div className="min-w-0">
              <div className="text-slate-800 font-bold text-[13px] sm:text-[15px] tracking-tight leading-tight truncate">{astrologerName}</div>
              <div className="text-sm leading-tight text-[#e78645]">{isTyping ? "Typing..." : connected ? "Online" : "Connecting..."}</div>
              <div className="hidden text-[9px] sm:text-[10px] font-bold tracking-widest" style={{ background: "linear-gradient(90deg,#FF9933,#f5c842)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
                🔮 Astrologer
              </div>
            </div>
          </div>

          {/* Right: Time (hidden on mobile) + Balance + End — shrink-0 so it never collapses */}
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Time badge: hidden on small screens to free up space for End button */}
            <div className="hidden sm:block px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-100 text-center">
              <div className="text-[8px] uppercase tracking-widest font-bold text-amber-400">Time</div>
              <div className="font-cinzel font-bold text-xs text-amber-600">{formatDuration(duration)}</div>
            </div>
            {/* On mobile show time inline as a compact pill */}
            <div className="sm:hidden px-2 py-1 rounded-lg bg-amber-50 border border-amber-100 text-center">
              <div className="font-cinzel font-bold text-[11px] text-amber-600">{formatDuration(duration)}</div>
            </div>
            <button onClick={() => router.push("/wallet")} className={`px-3 py-2 rounded-full text-center border transition-colors ${
              isFreeMinute && freeMinutesLeft > 0
                ? "bg-emerald-50 border-emerald-200"
                : balance < rate * 2 ? "bg-red-50 border-red-200" : "bg-emerald-50 border-emerald-100"
            }`}
              style={(!isFreeMinute && balance < rate * 2) ? { animation: "glowPulse 1.5s ease-in-out infinite" } : {}}>
              <div className={`text-[8px] uppercase tracking-widest font-bold ${
                isFreeMinute && freeMinutesLeft > 0 ? "text-emerald-500" : balance < rate * 2 ? "text-red-400" : "text-emerald-500"
              }`}>
                Wallet
              </div>
              <div className={`font-cinzel font-bold text-[11px] sm:text-xs ${
                isFreeMinute && freeMinutesLeft > 0 ? "text-emerald-600" : balance < rate * 2 ? "text-red-500" : "text-emerald-600"
              }`}>
                {isFreeMinute && freeMinutesLeft > 0 ? `${freeMinutesLeft}m` : `₹${balance.toFixed(0)}`}
              </div>
            </button>
            {/* End button — always visible, never hidden */}
            {!ended && (
              <button id="end-chat-btn" onClick={handleEndSession}
                className="px-3 py-2 rounded-full text-xs font-bold bg-red-50 border border-red-200 text-red-500 hover:bg-red-500 hover:text-white transition-colors whitespace-nowrap">
                End
              </button>
            )}
          </div>
        </div>

        {/* Zodiac strip */}
        <div className="hidden px-4 py-1.5 border-t border-[#f5c842]/10 flex items-center justify-between overflow-hidden">
          <span className="text-[9px] font-bold tracking-widest" style={{ background: "linear-gradient(90deg,#FF9933,#f5c842)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>₹{rate}/min</span>
          <div className="flex gap-2.5">
            {ZODIAC.map((z, i) => (
              <span key={i} className="text-[11px] font-bold text-[#f5c842]/35 hover:text-[#f5c842]/70 transition-colors cursor-default"
                style={{ animationDelay: `${i * 0.1}s` }}>{z}</span>
            ))}
          </div>
          <span className="text-[9px] font-bold uppercase tracking-widest text-slate-300">AstroWalla</span>
        </div>
      </header>

      {/* Free trial banner */}
      {astrologerJoined && !ended && isFreeMinute && freeMinutesLeft > 0 && (
        <div className="mx-4 mt-3 shrink-0 bg-emerald-50 border border-emerald-300 text-emerald-700 px-4 py-2.5 rounded-2xl flex items-center gap-3 font-bold shadow-sm"
          style={{ animation: "glowPulse 2s ease-in-out infinite" }}>
          <span className="text-xl">🎁</span>
          <div className="text-sm">
            <div className="uppercase tracking-widest text-[9px] mb-0.5">Intro Chat Pass Active</div>
            {freeMinutesLeft} intro minute{freeMinutesLeft !== 1 ? "s" : ""} remaining
          </div>
        </div>
      )}

      {/* Low balance warning (only show after free minutes exhausted) */}
      {false && astrologerJoined && !ended && !isFreeMinute && rate > 0 && balance > 0 && balance < rate * 2 && (
        <div className="mx-4 mt-3 shrink-0 bg-amber-50 border border-amber-300 text-amber-700 px-4 py-2.5 rounded-2xl flex items-center gap-3 font-bold shadow-sm"
          style={{ animation: "glowPulse 1.5s ease-in-out infinite" }}>
          <span className="text-xl">⚠️</span>
          <div className="text-sm">
            <div className="uppercase tracking-widest text-[9px] mb-0.5">Low Balance</div>
            Less than 1 minute left — top up to continue!
          </div>
        </div>
      )}

      {/* ── MESSAGES ── */}
      <div className="flex-1 overflow-y-auto relative bg-[#fff9ef]">
        {/* Aurora blobs inside chat area */}
        <div className="hidden absolute inset-0 pointer-events-none overflow-hidden">
          <div className="absolute top-[10%] right-[5%] w-[300px] h-[300px] rounded-full" style={{ background: "radial-gradient(circle, rgba(255,153,51,1) 0%, transparent 70%)", animation: "aurora1 12s ease-in-out infinite" }} />
          <div className="absolute bottom-[10%] left-[5%] w-[250px] h-[250px] rounded-full" style={{ background: "radial-gradient(circle, rgba(245,200,66,1) 0%, transparent 70%)", animation: "aurora2 15s ease-in-out infinite" }} />
        </div>

        {/* Twinkling stars */}
        {false && STARS.map((s, i) => (
          <div key={i} className="absolute rounded-full bg-[#f5c842] pointer-events-none"
            style={{ top: `${s.top}%`, left: `${s.left}%`, width: s.size, height: s.size, animation: `twinkle ${s.dur}s ease-in-out ${s.delay}s infinite` }} />
        ))}

        {/* ॐ watermark */}
        <div className="hidden absolute inset-0 flex items-center justify-center pointer-events-none select-none" style={{ animation: "breatheOm 8s ease-in-out infinite" }}>
          <span className="text-[#FF9933] font-bold" style={{ fontSize: "220px", lineHeight: 1 }}>ॐ</span>
        </div>

        <div className="relative z-10 px-4 py-5 space-y-3 max-w-5xl mx-auto">
          <div className="flex justify-center py-2">
            <span className="rounded-full bg-slate-700 px-4 py-1.5 text-xs font-bold text-white">Today</span>
          </div>
          {messages.length === 0 && !ended && (
            <div className="flex flex-col items-center justify-center py-16 text-center gap-4">
              <div className="w-20 h-20 rounded-3xl bg-white border border-[#f5c842]/25 flex items-center justify-center text-4xl shadow-[0_8px_32px_rgba(245,200,66,0.15)]"
                style={{ animation: "zodiacFloat 4s ease-in-out infinite" }}>
                🪷
              </div>
              <div>
                <p className="font-cinzel font-bold text-slate-700 text-base mb-1">Your session has begun</p>
                <p className="text-slate-400 text-sm">Send your first message to begin the astrological journey ✨</p>
              </div>
            </div>
          )}

          {(ended ? [] : messages).map((msg) => {
            const isSystem = msg.senderId === "system";
            const isLatest = msg.id === latestMsgId;
            const parsed = parseMessageContent(msg.content);
            if (isSystem) {
              return (
                <div key={msg.id} className="flex justify-center my-3">
                  <div className={`flex items-center gap-2 px-5 py-2 rounded-full bg-white/80 border border-[#f5c842]/25 shadow-sm backdrop-blur-sm ${isLatest ? "msg-in" : ""}`}>
                    <span className="text-[#f5c842] text-xs" style={{ animation: "twinkle 2s ease-in-out infinite" }}>✦</span>
                    <span className="text-[10px] uppercase tracking-widest font-bold text-slate-400">{msg.content}</span>
                    <span className="text-[#f5c842] text-xs" style={{ animation: "twinkle 2s ease-in-out 0.3s infinite" }}>✦</span>
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className={`flex ${msg.isMe ? "justify-end msg-in-me" : "justify-start msg-in"}`}>
                {!msg.isMe && (
                  <div className="hidden w-10 h-10 rounded-2xl bg-gradient-to-br from-[#FF9933]/15 to-[#f5c842]/15 border-2 border-[#f5c842]/30 flex items-center justify-center text-xl shrink-0 mt-auto shadow-sm">
                    🧘
                  </div>
                )}
                <div className={`max-w-[82%] lg:max-w-md flex flex-col gap-1 ${msg.isMe ? "items-end" : "items-start"}`}>
                  <div className={`px-4 py-3 rounded-2xl text-[15px] leading-relaxed font-medium ${
                    msg.isMe
                      ? "bg-[#f88b43] text-white rounded-br-sm"
                      : "bg-white text-slate-800 rounded-bl-sm shadow-sm"
                  }`}>
                    {parsed.type === "image" ? (
                      <img src={parsed.uri} alt="Shared in chat" className="max-h-72 w-56 rounded-xl object-cover" />
                    ) : (
                      parsed.text
                    )}
                  </div>
                  <span className="text-[11px] font-medium text-slate-400 px-1">{formatTime(msg.createdAt)}</span>
                </div>
                {msg.isMe && (
                  <div className="hidden w-10 h-10 rounded-2xl bg-gradient-to-br from-[#FF9933]/15 to-[#f5c842]/15 border-2 border-[#f5c842]/30 flex items-center justify-center text-xs font-bold text-[#FF9933] shrink-0 mt-auto shadow-sm">
                    You
                  </div>
                )}
              </div>
            );
          })}

          {isTyping && (
            <div className="py-1 text-center text-sm italic text-slate-400">
              <span>{astrologerName} is typing...</span>
              <div className="hidden w-10 h-10 rounded-2xl bg-gradient-to-br from-[#FF9933]/15 to-[#f5c842]/15 border-2 border-[#f5c842]/30 flex items-center justify-center text-xl shrink-0 mt-auto shadow-sm">🧘</div>
              <div className="hidden bg-white/90 border border-white/60 backdrop-blur-sm rounded-2xl rounded-bl-sm px-5 py-4 flex items-center gap-2 shadow-sm">
                {[0, 0.15, 0.3].map((delay, i) => (
                  <span key={i} className="w-2.5 h-2.5 rounded-full"
                    style={{ background: `linear-gradient(135deg, #f5c842, #FF9933)`, animation: `dotBounce 1s ease-in-out ${delay}s infinite` }} />
                ))}
              </div>
            </div>
          )}

          {ended && (
            <div className="pt-8 pb-5 msg-in">
              <div className="mx-auto w-full max-w-md rounded-3xl bg-white border border-[#f5c842]/25 p-5 shadow-[0_12px_40px_rgba(255,153,51,0.13)]">
                <div className="flex items-start justify-between gap-4 mb-4">
                  <div>
                    <div className="text-[10px] uppercase tracking-widest font-extrabold text-[#FF9933] mb-1">Session ended</div>
                    <h3 className="font-cinzel text-xl font-extrabold text-slate-800">Continue when you are ready</h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">Add wallet balance instantly, then restart your chat with {astrologerName}.</p>
                  </div>
                  <div className="shrink-0 rounded-2xl bg-emerald-50 border border-emerald-100 px-3 py-2 text-right">
                    <div className="text-[8px] uppercase tracking-widest font-bold text-emerald-500">Balance</div>
                    <div className="font-cinzel font-extrabold text-emerald-600">Rs {balance.toFixed(0)}</div>
                  </div>
                </div>

                {paymentSuccess && (
                  <div className="mb-4 rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm font-bold text-emerald-700">
                    {paymentSuccess}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 mb-3">
                  {WALLET_PACKS.map((pack) => (
                    <button
                      key={pack.amount}
                      onClick={() => { setSelectedTopUp(pack.amount); setCustomTopUp(""); }}
                      disabled={paying}
                      className={`rounded-2xl border p-3 text-center transition-all disabled:opacity-50 ${
                        selectedTopUp === pack.amount && !customTopUp
                          ? "border-[#f5c842] bg-[#fffbee] shadow-[0_4px_18px_rgba(245,200,66,0.22)]"
                          : "border-slate-200 bg-[#faf8f5] hover:border-[#f5c842]/60"
                      }`}
                    >
                      <div className="text-sm font-extrabold text-slate-800">{pack.label}</div>
                      <div className="text-[9px] uppercase tracking-widest font-bold text-slate-400 mt-1">{pack.hint}</div>
                    </button>
                  ))}
                </div>

                <div className="relative mb-4">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 font-extrabold">Rs</span>
                  <input
                    type="number"
                    min={10}
                    value={customTopUp}
                    onChange={(e) => { setCustomTopUp(e.target.value); setSelectedTopUp(0); }}
                    placeholder="Custom amount"
                    className="w-full rounded-2xl border border-slate-200 bg-[#faf8f5] py-3.5 pl-11 pr-4 text-sm font-bold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#f5c842] focus:ring-2 focus:ring-[#f5c842]/15"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    onClick={() => handleRecharge(Number(customTopUp) || selectedTopUp)}
                    disabled={paying || (!selectedTopUp && !customTopUp)}
                    className="py-3.5 rounded-2xl bg-gradient-to-r from-[#f5c842] to-[#ffb347] text-stone-900 font-extrabold text-sm shadow-md shadow-amber-200/50 hover:-translate-y-0.5 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {paying ? "Opening payment..." : `Add Rs ${Number(customTopUp) || selectedTopUp}`}
                  </button>
                  <button
                    onClick={continueSession}
                    disabled={continuingSession || (!freeMinutesLeft && rate > 0 && balance < rate)}
                    className="py-3.5 rounded-2xl bg-[#FF9933] text-white font-extrabold text-sm shadow-md hover:bg-[#f08a20] active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {continuingSession ? "Continuing..." : "Continue chat"}
                  </button>
                </div>

                <button id="back-to-dashboard-btn" onClick={() => router.push("/dashboard")}
                  className="mt-4 w-full text-xs font-extrabold uppercase tracking-widest text-slate-400 hover:text-[#FF9933] transition-colors">
                  Return to Dashboard
                </button>
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* ── INPUT ── */}
      {!ended && (
        <div className="shrink-0 px-4 py-3 border-t border-slate-200 bg-white z-20">
          <div className="flex gap-3 items-end max-w-5xl mx-auto">
            <textarea
              id="chat-input"
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => {
                handleTyping(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
              }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
              placeholder="Type your message..."
              className="flex-1 px-5 py-3.5 rounded-full text-[15px] font-medium resize-none overflow-hidden bg-white border border-slate-300 placeholder:text-slate-400 focus:outline-none focus:border-[#f88b43] focus:ring-2 focus:ring-orange-100 transition-all"
              style={{ minHeight: "54px", maxHeight: "120px", lineHeight: "1.5" }}
            />
            <button
              id="send-message-btn"
              onClick={sendMessage}
              disabled={!input.trim()}
              aria-label="Send message"
              className={`w-14 h-14 rounded-full flex items-center justify-center transition-all shrink-0 font-bold text-xl ${
                input.trim()
                  ? "bg-[#f88b43] text-white hover:bg-[#e97831]"
                  : "bg-slate-200 text-white cursor-not-allowed"
              }`}
            >
              ↑
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
