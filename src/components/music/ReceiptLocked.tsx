"use client";

import { useState } from "react";
import { Loader2, Lock } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";

// Shown instead of a receipt when the visitor holds no credential for it (see src/app/m/[username]/receipt/[id]/page.tsx).
// It is deliberately the same screen for a protected order, an unknown order and a mismatched link, so it reveals nothing
// about which orders exist. "Email me an access link" always reports the same neutral message, whether or not the order
// has an address on file, is paid, or was rate limited.
export default function ReceiptLocked({ orderId, username, unlockToken = null }: { orderId: string; username: string; unlockToken?: string | null }) {
  const { t, locale } = useLanguage();
  const [state, setState] = useState<"idle" | "sending" | "requested" | "error" | "expired">("idle");
  const a = t.music.access;

  const request = async () => {
    if (state === "sending") return;
    setState("sending");
    try {
      const res = await fetch(`/api/music/orders/${encodeURIComponent(orderId)}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale }),
      });
      setState(res.ok ? "requested" : "error");
    } catch {
      setState("error");
    }
  };

  // An emailed single-use link lands here with ?u=. Only this explicit button spends it (a plain GET never does).
  const redeem = async () => {
    if (!unlockToken || state === "sending") return;
    setState("sending");
    try {
      const res = await fetch(`/api/music/orders/${encodeURIComponent(orderId)}/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: unlockToken }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && typeof data?.key === "string") {
        window.location.assign(`/m/${encodeURIComponent(username)}/receipt/${encodeURIComponent(orderId)}?k=${encodeURIComponent(data.key)}`);
        return;
      }
      setState("expired");
    } catch {
      setState("error");
    }
  };

  return (
    <div className="min-h-screen bg-white flex flex-col items-center px-4 py-14" style={{ color: "#14202B" }}>
      <div className="w-full max-w-md flex flex-col items-center gap-4 text-center">
        <span className="w-14 h-14 rounded-full flex items-center justify-center bg-gray-100">
          <Lock size={24} />
        </span>
        <h1 className="font-display text-xl font-bold">{a.lockedTitle}</h1>
        <p className="text-sm" style={{ opacity: 0.7 }}>{a.lockedBody}</p>
        {state === "expired" && <p role="status" className="text-xs text-amber-700">{a.linkExpired}</p>}
        {unlockToken && state !== "expired" && state !== "requested" ? (
          <button
            onClick={redeem}
            disabled={state === "sending"}
            className="flex items-center justify-center gap-2 rounded-full bg-black px-6 py-3 text-sm font-semibold text-white disabled:opacity-60"
          >
            {state === "sending" && <Loader2 size={15} className="animate-spin" />}
            {a.button}
          </button>
        ) : state === "requested" ? (
          <p role="status" className="text-sm text-emerald-700">{a.requestedNote}</p>
        ) : (
          <button
            onClick={request}
            disabled={state === "sending"}
            className="flex items-center justify-center gap-2 rounded-full bg-black px-6 py-3 text-sm font-semibold text-white disabled:opacity-60"
          >
            {state === "sending" && <Loader2 size={15} className="animate-spin" />}
            {a.requestButton}
          </button>
        )}
        {state === "error" && <p role="alert" className="text-xs text-red-600">{a.requestFailed}</p>}
      </div>
    </div>
  );
}
