"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { classifyPayResponse, classifyPayStatus } from "@/lib/music/pay/clientOutcome";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ShoppingCart, X, Plus, Minus, Play, Pause, Download, Check, Loader2, Heart, Smartphone, Ticket as TicketIcon } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";
import { isValidDeliveryEmail } from "@/lib/music/delivery/email";
import { formatPrice } from "@/lib/currency";
import { getMusicRole } from "@/lib/categories";
import { eventHasTickets } from "@/lib/ticketTypes";
import ImageGallery from "@/components/ImageGallery";
import { useTrackPlayback } from "./useTrackPlayback";
import PublicLanguageSelector from "@/components/PublicLanguageSelector";
import PoweredByRingo from "@/components/PoweredByRingo";
import OptImg from "@/components/ui/OptImg";
import MusicSongCheckout from "./MusicSongCheckout";
import { displayShopName } from "@/lib/shopName";
import { MAX_QUANTITY } from "@/lib/productCheckout/constants";

type ItemType = "song" | "release" | "merch" | "ticket" | "support";
type CartLine = {
  itemType: ItemType;
  id?: string;
  // 'ticket' only — a specific tier of a multi-ticket-type event. Omitted
  // = the event's own legacy single price.
  ticketTypeId?: string;
  name: string;
  price: number;
  quantity: number;
  coverUrl?: string;
};

export default function MusicStorePage({ profile }: { profile: any }) {
  const { t, locale } = useLanguage();
  const searchParams = useSearchParams();
  const accent = profile.theme_color || "#F2B705";
  const currency = profile.currency || "USD";

  const standaloneTracks: any[] = (profile.tracks || []).filter((tr: any) => tr.available !== false && !tr.release_id && tr.price);
  const releases: any[] = (profile.music_releases || []).filter((r: any) => r.available !== false);
  const merch: any[] = (profile.products || []).filter((p: any) => p.available !== false);
  // Includes both a legacy single-price event AND one whose only path to
  // purchase is its own ticket types (event_ticket_types) — see
  // eventHasTickets. A draft event is hidden entirely, same as an
  // unpublished item elsewhere; cancelled/completed still show (so a fan
  // isn't left wondering where an event went) but purchase itself is
  // blocked server-side (see /api/music/orders) and in the ticket
  // selector (ItemDetailPage's TicketDetail).
  const tickets: any[] = (profile.events || [])
    .filter((e: any) => e.status !== "draft")
    .filter((e: any) => eventHasTickets(e, e.event_ticket_types));

  // A song for sale shows a play button for its 10-second preview (or the
  // full audio_url, for a track that isn't protected/gated) right on its
  // store card — same rule useTrackPlayback already enforces elsewhere
  // (Latest Music, Pinned Spotlight): a protected track can only ever
  // play its preview clip here, never the full file.
  const { playingId, togglePlay } = useTrackPlayback();

  const [cart, setCart] = useState<CartLine[]>([]);
  const [showCart, setShowCart] = useState(false);
  const [step, setStep] = useState<"store" | "checkout" | "mm-processing" | "mm-error" | "confirmation">("store");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  // Song checkout only (MusicSongCheckout): the Mobile Money number (falls back to the phone above when blank).
  const [payPhone, setPayPhone] = useState("");
  // Mobile Money (a real, automatic Fapshi charge) is the only payment
  // method right now — no cash (there's no in-person handoff moment for a
  // digital/ticket purchase to make that meaningful), and no Card yet
  // either: that's Stripe, deliberately not turned on until a later pass
  // (see paymentAvailable below for what a non-XAF store — the only case
  // Fapshi can't serve — shows instead of a payment method to pick).
  const paymentMethod = "mobile_money" as const;
  // Which real provider to charge. Same two options UpgradeModal.tsx
  // already offers for subscription payments.
  const [medium, setMedium] = useState<"mobile money" | "orange money">("mobile money");
  // Fapshi only ever moves XAF — until Card (Stripe) is turned back on,
  // a non-XAF store has no automatic payment method at all, and
  // deliberately no manual/declared fallback either (cash and card were
  // both removed everywhere in this flow) — see the checkout step below.
  const paymentAvailable = currency === "XAF";
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [mmError, setMmError] = useState("");
  // True only for a Fapshi-confirmed FAILED/EXPIRED transaction — as
  // opposed to a mere timeout, where the payment may still be genuinely
  // in flight. Distinguishes "this specific attempt can never succeed, an
  // artist would have to confirm a separate payment by hand" from "still
  // real automatic Mobile Money, just slow" so the confirmation screen
  // doesn't wrongly promise automatic unlocking for a transaction that
  // has already permanently failed.
  const [mmTerminalFailure, setMmTerminalFailure] = useState(false);
  // True while a payment request MAY exist but is not confirmed (the request got no clear answer): the customer is told we are checking, and is never offered a second payment.
  const [mmUncertain, setMmUncertain] = useState(false);
  const [mmChecking, setMmChecking] = useState(false);
  // True when a payment was collected but could not be matched to this order: no retry and no check is offered, only the explanation.
  const [mmReview, setMmReview] = useState(false);
  // Synchronous guards (state updates are asynchronous, so two quick taps could both pass a state check).
  const payInFlight = useRef(false);
  const placeInFlight = useRef(false);
  const [placedOrder, setPlacedOrder] = useState<{ id: string; order_number: number } | null>(null);
  // The random credential the server hands this browser once at checkout (see src/lib/music/access). Held in memory only, sent
  // with the order poll and the Play/Download calls, and added to the receipt link — the order id alone no longer opens them.
  const [orderKey, setOrderKey] = useState<string | null>(null);
  const [orderDetail, setOrderDetail] = useState<any>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval>>();
  const pollAttempts = useRef(0);

  useEffect(() => () => clearInterval(pollTimer.current), []);

  // A "Support the Artist" amount arrives as ?support=<amount> from the
  // public profile's Support widget — pre-loads the cart with that one
  // line so the fan lands straight in a normal checkout for it, the same
  // flow as any other purchase (so it gets a real order, receipt, and
  // shows up in the artist's analytics, unlike the old WhatsApp-only version).
  useEffect(() => {
    const supportAmount = Number(searchParams.get("support"));
    if (supportAmount > 0) {
      setCart((prev) => [...prev, { itemType: "support", name: "Artist Support", price: supportAmount, quantity: 1 }]);
      setShowCart(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A song, EP/Album, merch item, or ticket arrives as ?add=<type>:<id>
  // from that item's own detail page (see ItemDetailPage.tsx's "Buy Now"/
  // "Get Ticket" CTAs) — pre-loads the cart with that one line and opens
  // it, the same hand-off pattern as ?support= above, so a fan who read
  // more about an item lands straight in checkout for it instead of
  // having to find and add it again here.
  useEffect(() => {
    const add = searchParams.get("add");
    if (!add) return;
    // Ticket carries an extra segment — ticket:<eventId>:<ticketTypeId>
    // for a specific tier (from the ticket selector's own "Select"
    // buttons), or plain ticket:<eventId> for a legacy single-price event.
    const [itemType, id, ticketTypeId] = add.split(":");
    let line: CartLine | null = null;
    if (itemType === "song") {
      const tr = standaloneTracks.find((t) => t.id === id);
      if (tr && tr.price) line = { itemType: "song", id: tr.id, name: tr.title, price: Number(tr.price), quantity: 1, coverUrl: tr.cover_image_url };
    } else if (itemType === "release") {
      const r = releases.find((x) => x.id === id);
      if (r && r.price) line = { itemType: "release", id: r.id, name: r.title, price: Number(r.price), quantity: 1, coverUrl: r.cover_image_url };
    } else if (itemType === "merch") {
      // An old "?add=merch:<id>" link (shared before merchandise moved to the Shop) lands on that product in the Shop instead of filling this cart.
      const p = merch.find((x) => x.id === id);
      if (p) window.location.replace(`/${profile.username}/item/${p.id}`);
    } else if (itemType === "ticket") {
      const e = tickets.find((x) => x.id === id);
      if (e && ticketTypeId) {
        const tt = (e.event_ticket_types || []).find((x: any) => x.id === ticketTypeId);
        if (tt) line = { itemType: "ticket", id: e.id, ticketTypeId: tt.id, name: tt.name, price: Number(tt.price), quantity: 1, coverUrl: e.cover_image_url };
      } else if (e && e.price) {
        line = { itemType: "ticket", id: e.id, name: e.title, price: Number(e.price), quantity: 1, coverUrl: e.cover_image_url };
      }
    }
    if (line) {
      setCart((prev) => [...prev, line as CartLine]);
      // "Buy Now" on a song goes straight to its checkout; everything else still opens the cart first, as before.
      if (line.itemType === "song" && currency === "XAF") setStep("checkout");
      else setShowCart(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ?order=<id> reopens an already-placed order's own confirmation screen
  // — the link a fan's receipt email points at (see
  // sendMusicOrderReceiptEmail) so Play/Download (or a ticket's QR pass)
  // is still reachable after they've closed the original checkout tab, not
  // just in that one session. The order id is a random UUID never listed
  // anywhere, same access-control reasoning as every other public
  // order/ticket lookup in this app (see /api/music/orders/[id]'s own
  // comment) — no extra auth needed to view it.
  useEffect(() => {
    const orderId = searchParams.get("order");
    if (!orderId) return;
    setPlacedOrder({ id: orderId, order_number: 0 });
    setStep("confirmation");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addToCart = (line: CartLine) => setCart((prev) => [...prev, line]);
  const changeQty = (idx: number, delta: number) => {
    setCart((prev) => {
      const next = [...prev];
      const line = next[idx];
      const qty = line.quantity + delta;
      if (qty <= 0) return next.filter((_, i) => i !== idx);
      next[idx] = { ...line, quantity: qty };
      return next;
    });
  };

  const needsDeliveryEmail = cart.some((l) => l.itemType === "song" || l.itemType === "release");
  const total = cart.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const itemCount = cart.reduce((sum, l) => sum + l.quantity, 0);

  const placeOrder = async () => {
    setError("");
    if (!name.trim() || !phone.trim()) {
      setError(t.restaurant.orderRequiredError);
      return;
    }
    // A song or release is delivered by email: it needs a real address (the server enforces the same rule).
    if (needsDeliveryEmail && !isValidDeliveryEmail(email)) {
      setError(t.music.emailRequiredError);
      return;
    }
    if (placeInFlight.current) return;
    placeInFlight.current = true;
    setSubmitting(true);
    try {
      const res = await fetch("/api/music/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profile_id: profile.id,
          customer_name: name.trim(),
          customer_phone: phone.trim(),
          customer_email: email.trim(),
          locale,
          payment_method: paymentMethod,
          // The server always sells a song as one copy per line, so N copies are N song lines: it prices each from the catalogue
          // (so the charged total is N x price, never client-supplied) and the email delivery already de-duplicates a repeated track.
          items: cart.flatMap((l) =>
            Array.from({ length: l.itemType === "song" ? l.quantity : 1 }, () => ({
              item_type: l.itemType,
              id: l.id,
              ticket_type_id: l.ticketTypeId,
              quantity: l.itemType === "song" ? 1 : l.quantity,
              amount: l.itemType === "support" ? l.price : undefined,
            }))
          ),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.code === "email_required" ? t.music.emailRequiredError : data.error || t.restaurant.orderFailedError);
        return;
      }
      setOrderKey(typeof data.access_key === "string" ? data.access_key : null);
      setPlacedOrder({ id: data.id, order_number: data.order_number });

      // The only payment method right now is a real, automatically-
      // verified Fapshi Mobile Money charge — never needs the artist to
      // confirm anything by hand. (paymentAvailable being false is
      // supposed to keep the checkout form itself from ever reaching this
      // point for a non-XAF store — see the checkout step's own guard —
      // so this only ever runs for XAF.)
      startMobileMoneyPayment(data.id);
    } catch {
      setError(t.restaurant.orderFailedError);
    } finally {
      placeInFlight.current = false;
      setSubmitting(false);
    }
  };

  const startMobileMoneyPayment = async (orderId: string) => {
    // One payment request at a time. A second tap, the retry button and a re-render must never send a second request: the server also refuses it,
    // but the cheapest safeguard is not to send it.
    if (payInFlight.current) return;
    payInFlight.current = true;
    setStep("mm-processing");
    setMmError("");
    setMmTerminalFailure(false);
    setMmUncertain(false);
    setMmReview(false);
    try {
      let httpStatus: number | null = null;
      let body: unknown = null;
      try {
        const res = await fetch(`/api/music/orders/${orderId}/pay`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: (payPhone.trim() || phone.trim()), medium }),
        });
        httpStatus = res.status;
        // An HTML error page, an empty reply or a cut-off response is "no JSON", never a crash and never proof of failure.
        body = await res.json().catch(() => null);
      } catch {
        httpStatus = null; // offline, aborted or blocked: the request may or may not have arrived
      }
      // The customer is told the payment failed ONLY when it is confirmed that nothing was sent (src/lib/music/pay/clientOutcome.ts).
      const outcome = classifyPayResponse(httpStatus, body);
      switch (outcome.kind) {
        case "demo":
          // This IS a real error the fan needs to see: a demo storefront's confirmation screen would otherwise look exactly like a real pending order.
          setMmError(t.demo.checkoutDisabledBody);
          setStep("mm-error");
          return;
        case "paid":
          setStep("confirmation");
          return;
        case "started":
          pollPayStatus(orderId);
          return;
        case "not_started":
          // Confirmed: nothing was sent. Say so plainly and offer a retry: no silent fall-back to the "pending confirmation" screen.
          setMmError(
            outcome.reason === "unavailable" ? t.music.mobileMoneyNotStartedUnavailable : outcome.reason === "try_again" ? t.music.mobileMoneyNotStartedTryAgain : t.music.mobileMoneyNotStartedRejected
          );
          setStep("mm-error");
          return;
        case "review":
          setMmReview(true);
          setMmError(t.music.mobileMoneyReview);
          setStep("mm-error");
          return;
        default:
          // Uncertain: a payment request may exist. Say we are checking, do NOT offer "pay again", and follow the existing attempt.
          setMmUncertain(true);
          setMmError(t.music.mobileMoneyCheckingBody);
          setStep("mm-error");
          pollPayStatus(orderId);
      }
    } finally {
      payInFlight.current = false;
    }
  };

  // One explicit check of the existing attempt (the "Check my payment" button). It only reads; it can never start a payment.
  const checkPaymentNow = async () => {
    if (!placedOrder || mmChecking) return;
    setMmChecking(true);
    try {
      let httpStatus: number | null = null;
      let body: unknown = null;
      try {
        const res = await fetch(`/api/music/orders/${placedOrder.id}/pay-status`, { cache: "no-store" });
        httpStatus = res.status;
        body = await res.json().catch(() => null);
      } catch {
        httpStatus = null;
      }
      const verdict = classifyPayStatus(httpStatus, body);
      if (verdict === "paid") {
        clearInterval(pollTimer.current);
        setStep("confirmation");
      } else if (verdict === "failed") {
        clearInterval(pollTimer.current);
        setMmTerminalFailure(true);
        setMmUncertain(false);
        setMmError(t.music.mobileMoneyFailed);
      } else if (verdict === "pending") {
        setMmError(t.music.mobileMoneyStillWaiting);
      } else {
        setMmError(t.music.mobileMoneyCheckingBody);
      }
    } finally {
      setMmChecking(false);
    }
  };

  const pollPayStatus = (orderId: string) => {
    clearInterval(pollTimer.current); // a retry must not leave the previous poll running beside the new one
    pollAttempts.current = 0;
    pollTimer.current = setInterval(async () => {
      pollAttempts.current += 1;
      try {
        const res = await fetch(`/api/music/orders/${orderId}/pay-status`);
        const data = await res.json();
        if (data.status === "SUCCESSFUL") {
          clearInterval(pollTimer.current);
          setStep("confirmation");
        } else if (data.status === "FAILED" || data.status === "EXPIRED") {
          clearInterval(pollTimer.current);
          setMmTerminalFailure(true);
          setMmUncertain(false); // Fapshi's own final verdict: this attempt can no longer succeed
          setMmError(t.music.mobileMoneyFailed);
          setStep("mm-error");
        } else if (pollAttempts.current > 40) {
          // ~2 minutes at 3s intervals — stop the fast poll rather than
          // keep hitting Fapshi every 3s forever. The payment may still be
          // genuinely in flight (a slow USSD confirmation), so this is NOT
          // a terminal failure: once the fan continues past this screen,
          // /api/music/orders/[id]'s own poll (see the confirmation screen
          // below) keeps re-checking Fapshi on its own, slower cadence for
          // as long as that screen is open — no artist confirmation ever
          // required for a Mobile Money order that eventually does clear.
          clearInterval(pollTimer.current);
          setMmUncertain(false); // after the fast window a retry is offered again; the server still refuses a second prompt while an attempt is open
          setMmError(t.music.mobileMoneyTimeout);
          setStep("mm-error");
        }
      } catch {
        // transient network error — keep polling, next tick may succeed
      }
    }, 3000);
  };

  // Polls every 4s for a live payment_status readout — the same pattern
  // RestaurantOrderPage.tsx uses. This matters here specifically because
  // music_orders.payment_status starts 'unpaid': for cash/card it's only
  // ever flipped by the artist marking it paid by hand (there's no real
  // payment gateway behind those), while for a real Mobile Money order
  // this same GET route re-checks Fapshi on every poll and flips it on its
  // own once the charge clears (see src/lib/musicOrderPayment.ts) — no
  // artist confirmation involved either way this resolves. Without
  // polling, a fan wouldn't have any way to see Play/Download unlock
  // without manually reloading the page.
  useEffect(() => {
    if (!placedOrder) return;
    const poll = async () => {
      try {
        const res = await fetch(`/api/music/orders/${placedOrder.id}`, { headers: orderKey ? { "x-order-key": orderKey } : undefined });
        if (res.ok) setOrderDetail(await res.json());
      } catch {
        // transient network error — next tick tries again
      }
    };
    poll();
    const interval = setInterval(poll, 4000);
    return () => clearInterval(interval);
  }, [placedOrder, orderKey]);

  // The order-detail poll above keeps re-checking Fapshi in the background
  // (server-side, in the /api/music/orders/[id] route) even after the fast
  // pay-status loop above has given up and shown mm-error/mobileMoneyTimeout
  // — so if the fan's payment actually clears a bit later, jump straight to
  // the confirmation screen the moment that shows up, rather than leaving
  // them stranded on an error screen for a payment that in fact succeeded.
  useEffect(() => {
    if ((step === "mm-processing" || step === "mm-error") && orderDetail?.payment_status === "paid") {
      clearInterval(pollTimer.current);
      setStep("confirmation");
    }
  }, [orderDetail, step]);

  const musicSectionLabel = getMusicRole(profile.music_role)?.sectionLabel[locale] || t.music.storeMusicHeading;

  // Whether this order still has a real, not-yet-resolved automatic
  // payment attempt behind it — genuinely still in flight, not yet
  // FAILED/EXPIRED — as opposed to an order that's never had one (nothing
  // left to auto-confirm) or a Mobile Money attempt that has already
  // permanently failed, for which no further automatic confirmation will
  // ever arrive either.
  const autoConfirmPending = !!orderDetail?.payment_pending && orderDetail?.payment_status !== "paid" && !mmTerminalFailure;

  // A single song in the cart gets the shop-style checkout (MusicSongCheckout), which brings its own header.
  const songCheckout = paymentAvailable && cart.length === 1 && cart[0].itemType === "song";

  if (step === "confirmation" && placedOrder) {
    return (
      <div className="min-h-screen bg-white flex flex-col items-center px-4 py-10" style={{ color: "#14202B" }}>
        <div className="w-full max-w-md flex flex-col items-center gap-4 text-center">
          <span className="w-16 h-16 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}22` }}>
            <Check size={28} style={{ color: accent }} />
          </span>
          <h1 className="font-display text-xl font-bold">{t.music.purchaseSuccessfulTitle}</h1>
          <p className="text-sm" style={{ opacity: 0.6 }}>
            {t.restaurant.orderNumberLabel} #{orderDetail?.order_number || placedOrder.order_number || "…"}
          </p>

          {orderDetail?.items?.some((i: any) => i.item_type === "song" || i.item_type === "release") && (
            <p className="text-xs" style={{ opacity: 0.6 }}>
              {orderDetail.payment_status === "paid"
                ? t.music.emailDeliveryOnItsWayNote
                : autoConfirmPending
                ? t.music.purchasePendingAutoNote
                : t.music.purchasePendingNote}
            </p>
          )}

          <div className="w-full flex flex-col gap-3 mt-2">
            {(orderDetail?.items || []).map((item: any) => (
              <PurchasedItem
                key={item.id}
                item={item}
                orderId={placedOrder.id}
                orderKey={orderKey}
                paid={orderDetail?.payment_status === "paid"}
                accent={accent}
                currency={currency}
                locale={locale}
                t={t}
                username={profile.username}
              />
            ))}
          </div>

          {orderDetail?.payment_status === "paid" && (
            <Link
              href={`/m/${profile.username}/receipt/${placedOrder.id}${orderKey ? `?k=${encodeURIComponent(orderKey)}` : ""}`}
              className="flex items-center justify-center gap-2 py-2.5 px-5 rounded-full text-sm font-semibold text-white mt-1"
              style={{ backgroundColor: accent }}
            >
              {t.music.viewReceiptButton}
            </Link>
          )}

          <Link href={`/${profile.username}`} className="text-sm font-medium mt-4" style={{ color: accent }}>
            {t.music.backToProfile}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white pb-28" style={{ color: "#14202B" }}>
      {!(step === "checkout" && songCheckout) && (
      <div className="sticky top-0 z-20 bg-white border-b flex items-center gap-3 px-4 py-3" style={{ borderColor: "#E5E7EB" }}>
        <Link href={`/${profile.username}`} className="shrink-0">
          <ArrowLeft size={19} />
        </Link>
        <p className="text-sm font-semibold flex-1 truncate">{profile.name || profile.username}</p>
        {step === "store" && <PublicLanguageSelector variant="bar" />}
        {itemCount > 0 && step === "store" && (
          <button onClick={() => setShowCart(true)} className="relative shrink-0">
            <ShoppingCart size={20} />
            <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full text-[10px] font-bold flex items-center justify-center text-white" style={{ backgroundColor: accent }}>
              {itemCount}
            </span>
          </button>
        )}
      </div>
      )}

      {step === "store" && (
        <div className="max-w-md mx-auto px-4 py-5 flex flex-col gap-8">
          {standaloneTracks.length === 0 && releases.length === 0 && merch.length === 0 && tickets.length === 0 && (
            <p className="text-sm text-center py-10" style={{ opacity: 0.5 }}>—</p>
          )}

          {(standaloneTracks.length > 0 || releases.length > 0) && (
            <div className="flex flex-col gap-3">
              <p className="text-base font-bold">{musicSectionLabel}</p>
              {releases.map((r) => (
                <StoreCard
                  key={r.id}
                  image={r.cover_image_url}
                  name={r.title}
                  price={r.price}
                  currency={currency}
                  locale={locale}
                  accent={accent}
                  ctaLabel={r.release_type === "album" ? t.music.buyAlbum : t.music.buyEp}
                  onAdd={() => addToCart({ itemType: "release", id: r.id, name: r.title, price: Number(r.price), quantity: 1, coverUrl: r.cover_image_url })}
                />
              ))}
              {standaloneTracks.map((tr) => (
                <StoreCard
                  key={tr.id}
                  image={tr.cover_image_url}
                  name={tr.title}
                  price={tr.price}
                  currency={currency}
                  locale={locale}
                  accent={accent}
                  ctaLabel={t.music.buySong}
                  onAdd={() => addToCart({ itemType: "song", id: tr.id, name: tr.title, price: Number(tr.price), quantity: 1, coverUrl: tr.cover_image_url })}
                  hasPreview={!!(tr.preview_audio_url || tr.audio_url)}
                  isPlaying={playingId === tr.id}
                  onTogglePlay={() => togglePlay(tr)}
                />
              ))}
            </div>
          )}

          {merch.length > 0 && (
            <div id="merch" className="flex flex-col gap-3 scroll-mt-6">
              <Link href={`/${profile.username}/shop`} className="text-base font-bold">{displayShopName(profile, t.music.storeMerchHeading)}</Link>
              <div className="grid grid-cols-2 gap-3">
                {merch.map((p) => {
                  const soldOut = p.inventory_count === 0;
                  return (
                    <div key={p.id} className="rounded-2xl overflow-hidden" style={{ border: "1px solid #E5E7EB", opacity: soldOut ? 0.5 : 1 }}>
                      {p.image_urls?.length || p.image_url ? (
                        <ImageGallery
                          images={p.image_urls?.length ? p.image_urls : [p.image_url]}
                          alt={p.name}
                          className="w-full aspect-square bg-[#F3F4F6]"
                          imgClassName="object-cover"
                        />
                      ) : (
                        <div className="w-full aspect-square" style={{ backgroundColor: "#F3F4F6" }} />
                      )}
                      <div className="p-2.5">
                        <p className="text-xs font-semibold truncate">{p.name}</p>
                        <p className="text-xs font-bold mt-0.5" style={{ color: accent }} suppressHydrationWarning>
                          {formatPrice(p.price, currency, locale)}
                        </p>
                        {/* Merchandise is sold through the artist's Shop (the Shop checkout), not this cart: songs, releases and tickets stay here. */}
                        {soldOut ? (
                          <span className="block w-full mt-2 text-xs font-semibold py-1.5 rounded-full text-white text-center opacity-50" style={{ backgroundColor: accent }}>
                            {t.music.soldOut}
                          </span>
                        ) : (
                          <Link
                            href={`/${profile.username}/item/${p.id}`}
                            className="block w-full mt-2 text-xs font-semibold py-1.5 rounded-full text-white text-center"
                            style={{ backgroundColor: accent }}
                          >
                            {t.music.shopMerch}
                          </Link>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tickets.length > 0 && (
            <div id="tickets" className="flex flex-col gap-3 scroll-mt-6">
              <p className="text-base font-bold">{t.music.storeTicketsHeading}</p>
              {tickets.map((e) => {
                const hasTypes = (e.event_ticket_types || []).length > 0;
                // A multi-tier event has no single price to just add —
                // "Select" always opens the full ticket selector
                // (ItemDetailPage's TicketDetail) so the fan picks a tier
                // first. A legacy single-price event keeps the original
                // one-tap add-to-cart, unchanged.
                const remaining = e.ticket_capacity != null ? e.ticket_capacity - (e.tickets_sold || 0) : null;
                const soldOut = !hasTypes && remaining !== null && remaining <= 0;
                return (
                  <div key={e.id} className="flex items-center gap-3 rounded-2xl p-2.5" style={{ border: "1px solid #E5E7EB", opacity: soldOut ? 0.5 : 1 }}>
                    {e.cover_image_url ? <OptImg src={e.cover_image_url} cssWidth={56} className="w-14 h-14 rounded-xl object-cover shrink-0" /> : <div className="w-14 h-14 rounded-xl shrink-0" style={{ backgroundColor: "#F3F4F6" }} />}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{e.title}</p>
                      <p className="text-xs" style={{ opacity: 0.6 }}>{[e.location, e.event_date].filter(Boolean).join(" · ")}</p>
                      {!hasTypes && (
                        <p className="text-sm font-bold" style={{ color: accent }} suppressHydrationWarning>{formatPrice(e.price, currency, locale)}</p>
                      )}
                    </div>
                    {hasTypes ? (
                      <Link
                        href={`/m/${profile.username}/ticket/${e.id}`}
                        className="shrink-0 flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-full text-white"
                        style={{ backgroundColor: accent }}
                      >
                        <TicketIcon size={13} />
                        {t.music.viewTicketsButton}
                      </Link>
                    ) : (
                      <button
                        disabled={soldOut}
                        onClick={() => addToCart({ itemType: "ticket", id: e.id, name: e.title, price: Number(e.price), quantity: 1, coverUrl: e.cover_image_url })}
                        className="shrink-0 text-xs font-semibold px-3.5 py-2 rounded-full text-white disabled:opacity-50"
                        style={{ backgroundColor: accent }}
                      >
                        {soldOut ? t.music.soldOut : t.music.getTicketButton}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {step === "mm-processing" && (
        <div className="min-h-[70vh] flex flex-col items-center justify-center px-4 text-center gap-4">
          <span className="w-16 h-16 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}22` }}>
            <Smartphone size={26} style={{ color: accent }} />
          </span>
          <div>
            <p className="font-display text-lg font-bold">{t.music.mobileMoneyProcessingTitle}</p>
            <p className="text-sm mt-1.5 max-w-xs" style={{ opacity: 0.65 }}>{t.music.mobileMoneyProcessingBody}</p>
            <p className="text-xs mt-2 max-w-xs" style={{ opacity: 0.65 }}>
              {medium === "orange money" ? t.music.orangeDialHint : t.music.mtnDialHint}
            </p>
          </div>
          <Loader2 size={20} className="animate-spin" style={{ color: accent }} />
        </div>
      )}

      {step === "mm-error" && (
        <div className="min-h-[70vh] flex flex-col items-center justify-center px-4 text-center gap-4">
          {mmUncertain && (
            <>
              <span className="w-16 h-16 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}22` }}>
                <Smartphone size={26} style={{ color: accent }} />
              </span>
              <p className="font-display text-lg font-bold">{t.music.mobileMoneyCheckingTitle}</p>
            </>
          )}
          <p
            role={mmUncertain || mmReview ? "status" : "alert"}
            className="text-sm px-3.5 py-2.5 rounded-card max-w-xs"
            style={mmUncertain || mmReview ? { backgroundColor: `${accent}14`, color: "inherit" } : { backgroundColor: "#FEE2E2", color: "#991B1B" }}
          >
            {mmError}
          </p>
          <div className="flex flex-col gap-2 w-full max-w-xs">
            {mmReview ? null : mmUncertain ? (
              // While a payment may still be open there is deliberately NO "try again": checking is the only action that can never charge twice.
              <button
                onClick={checkPaymentNow}
                disabled={mmChecking}
                className="py-3 rounded-full text-sm font-semibold text-white disabled:opacity-60"
                style={{ backgroundColor: accent }}
              >
                {mmChecking ? t.music.mobileMoneyChecking : t.music.mobileMoneyCheckNow}
              </button>
            ) : (
              <button
                onClick={() => placedOrder && startMobileMoneyPayment(placedOrder.id)}
                className="py-3 rounded-full text-sm font-semibold text-white"
                style={{ backgroundColor: accent }}
              >
                {t.music.mobileMoneyRetry}
              </button>
            )}
            <button onClick={() => setStep("confirmation")} className="py-2.5 text-sm font-medium" style={{ opacity: 0.6 }}>
              {mmTerminalFailure ? t.music.mobileMoneyContinueAnyway : t.music.mobileMoneyContinueChecking}
            </button>
          </div>
        </div>
      )}

      {step === "checkout" && songCheckout && (
        <MusicSongCheckout
          song={{ name: cart[0].name, artist: profile.name || profile.username || "", image: cart[0].coverUrl || null, unitPrice: cart[0].price }}
          currency={currency}
          quantity={cart[0].quantity}
          onQuantity={(q) => setCart((prev) => (prev.length === 1 ? [{ ...prev[0], quantity: Math.max(1, Math.min(MAX_QUANTITY, q)) }] : prev))}
          name={name}
          phone={phone}
          email={email}
          payPhone={payPhone}
          medium={medium}
          onChange={(patch) => {
            if (patch.name !== undefined) setName(patch.name);
            if (patch.phone !== undefined) setPhone(patch.phone);
            if (patch.email !== undefined) setEmail(patch.email);
            if (patch.payPhone !== undefined) setPayPhone(patch.payPhone);
          }}
          onMedium={setMedium}
          submitting={submitting}
          error={error}
          onSubmit={placeOrder}
          onBack={() => setStep("store")}
          accent={accent}
        />
      )}

      {step === "checkout" && !songCheckout && (
        <div className="max-w-md mx-auto px-4 py-5 flex flex-col gap-4">
          <button onClick={() => setStep("store")} className="flex items-center gap-1.5 text-sm" style={{ opacity: 0.7 }}>
            <ArrowLeft size={15} /> {t.restaurant.backToMenu}
          </button>
          <h1 className="font-display text-xl font-bold">{t.restaurant.checkoutTitle}</h1>
          {error && <p className="text-sm px-3.5 py-2.5 rounded-card" style={{ backgroundColor: "#FEE2E2", color: "#991B1B" }}>{error}</p>}

          {!paymentAvailable ? (
            // Fapshi (the only payment method right now — see paymentMethod
            // above) only ever moves XAF, and there's deliberately no
            // fallback for any other currency until Card (Stripe) is
            // turned back on: no cash, no declared/artist-confirms option
            // either. Rather than let a fan fill out the whole form and
            // hit a wall (or worse, land on an order stuck unpaid forever
            // with no way to pay), this stops them right here.
            <p className="text-sm px-3.5 py-3 rounded-card" style={{ backgroundColor: "#FEF3C7", color: "#92400E" }}>
              {t.music.onlinePaymentsUnavailableNote}
            </p>
          ) : (
            <>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium" style={{ opacity: 0.7 }}>{t.restaurant.nameLabel}</span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.restaurant.namePlaceholder} className="border rounded-card px-3.5 py-2.5 text-sm" style={{ borderColor: "#E5E7EB" }} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium" style={{ opacity: 0.7 }}>{t.restaurant.phoneLabel}</span>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t.restaurant.phonePlaceholder} inputMode="tel" className="border rounded-card px-3.5 py-2.5 text-sm" style={{ borderColor: "#E5E7EB" }} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium" style={{ opacity: 0.7 }}>{needsDeliveryEmail ? t.music.emailLabelRequired : t.music.emailLabel}</span>
                <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t.music.emailPlaceholder} inputMode="email" type="email" autoComplete="email" required={needsDeliveryEmail} className="border rounded-card px-3.5 py-2.5 text-sm" style={{ borderColor: "#E5E7EB" }} />
              </label>

              <div>
                <p className="text-xs font-medium mb-1.5" style={{ opacity: 0.7 }}>{t.restaurant.paymentMethodLabel}</p>
                {/* Mobile Money (Fapshi) is the only method — nothing to
                    actually choose between, so this just states it and
                    lets the fan pick MTN vs Orange below. */}
                <p className="text-xs" style={{ opacity: 0.6 }}>{t.restaurant.paymentMobileMoney}</p>
                <div className="mt-2.5">
                  <p className="text-[11px] mb-1.5" style={{ opacity: 0.6 }}>{t.music.mobileMoneyInstantNote}</p>
                  <div className="flex gap-2">
                    {([["mobile money", "MTN MoMo"], ["orange money", "Orange Money"]] as const).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setMedium(id)}
                        className="flex-1 text-xs font-medium py-2 rounded-full border transition"
                        style={medium === id ? { backgroundColor: accent, color: "#fff", border: "1.5px solid transparent" } : { border: "1.5px solid #E5E7EB" }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-card border p-3.5 flex flex-col gap-1.5 text-sm" style={{ borderColor: "#E5E7EB" }}>
                {cart.map((l, i) => (
                  <div key={i} className="flex justify-between" style={{ opacity: 0.75 }}>
                    <span>{l.quantity} × {l.name}</span>
                    <span suppressHydrationWarning>{formatPrice(l.price * l.quantity, currency, locale)}</span>
                  </div>
                ))}
                <div className="flex justify-between font-bold pt-1.5 mt-1 border-t" style={{ borderColor: "#E5E7EB" }}>
                  <span>{t.restaurant.totalLabel}</span>
                  <span suppressHydrationWarning>{formatPrice(total, currency, locale)}</span>
                </div>
              </div>

              <button
                onClick={placeOrder}
                disabled={submitting}
                className="flex items-center justify-center gap-2 py-3 rounded-full text-sm font-semibold text-white disabled:opacity-60"
                style={{ backgroundColor: accent }}
              >
                {submitting && <Loader2 size={15} className="animate-spin" />}
                {submitting ? t.restaurant.placingOrder : t.restaurant.placeOrderButton}
              </button>
            </>
          )}
        </div>
      )}

      {showCart && step === "store" && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40" onClick={() => setShowCart(false)}>
          <div className="w-full max-w-md bg-white rounded-t-3xl p-4 max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <p className="font-bold">{t.restaurant.cartTitle}</p>
              <button onClick={() => setShowCart(false)}><X size={18} /></button>
            </div>
            {cart.length === 0 ? (
              <p className="text-sm py-8 text-center" style={{ opacity: 0.6 }}>{t.music.cartEmptyMusic}</p>
            ) : (
              <div className="flex flex-col gap-3">
                {cart.map((line, idx) => (
                  <div key={idx} className="flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: "#E5E7EB" }}>
                    <p className="text-sm font-medium flex-1 min-w-0 truncate">{line.name}</p>
                    {line.itemType === "merch" || line.itemType === "ticket" ? (
                      <div className="flex items-center gap-2 shrink-0">
                        <button onClick={() => changeQty(idx, -1)} className="w-6 h-6 rounded-full border flex items-center justify-center" style={{ borderColor: "#E5E7EB" }}><Minus size={11} /></button>
                        <span className="text-sm w-4 text-center">{line.quantity}</span>
                        <button onClick={() => changeQty(idx, 1)} className="w-6 h-6 rounded-full border flex items-center justify-center" style={{ borderColor: "#E5E7EB" }}><Plus size={11} /></button>
                      </div>
                    ) : (
                      <button onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))} className="shrink-0" style={{ opacity: 0.5 }}><X size={14} /></button>
                    )}
                    <span className="text-sm font-semibold shrink-0" suppressHydrationWarning>{formatPrice(line.price * line.quantity, currency, locale)}</span>
                  </div>
                ))}
                <button
                  onClick={() => {
                    setShowCart(false);
                    setStep("checkout");
                  }}
                  className="mt-1 py-3 rounded-full text-sm font-semibold text-white"
                  style={{ backgroundColor: accent }}
                >
                  {t.restaurant.cartReview} · <span suppressHydrationWarning>{formatPrice(total, currency, locale)}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {itemCount > 0 && step === "store" && !showCart && (
        <button
          onClick={() => setShowCart(true)}
          className="fixed bottom-5 left-4 right-4 max-w-md mx-auto flex items-center justify-between px-5 py-3.5 rounded-full text-white shadow-lg z-20"
          style={{ backgroundColor: accent }}
        >
          <span className="text-sm font-semibold">{itemCount} · {t.restaurant.cartTitle}</span>
          <span className="text-sm font-bold" suppressHydrationWarning>{formatPrice(total, currency, locale)}</span>
        </button>
      )}
      {step === "store" && <PoweredByRingo className="mt-8" />}
    </div>
  );
}

function StoreCard({
  image,
  name,
  price,
  currency,
  locale,
  accent,
  ctaLabel,
  onAdd,
  hasPreview,
  isPlaying,
  onTogglePlay,
}: {
  image?: string;
  name: string;
  price: number;
  currency: string;
  locale: string;
  accent: string;
  ctaLabel: string;
  onAdd: () => void;
  // Play button for a 10-second preview clip — only songs carry one
  // (releases are a bundle of tracks, not a single audio file to play).
  hasPreview?: boolean;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl p-2.5" style={{ border: "1px solid #E5E7EB" }}>
      {image ? <OptImg src={image} cssWidth={56} className="w-14 h-14 rounded-xl object-cover shrink-0" /> : <div className="w-14 h-14 rounded-xl shrink-0" style={{ backgroundColor: "#F3F4F6" }} />}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold truncate">{name}</p>
        <p className="text-sm font-bold" style={{ color: accent }} suppressHydrationWarning>{formatPrice(price, currency, locale)}</p>
      </div>
      {hasPreview && onTogglePlay && (
        <button
          onClick={onTogglePlay}
          aria-label={isPlaying ? "Pause" : "Play"}
          className="shrink-0 w-9 h-9 rounded-full flex items-center justify-center border"
          style={{ borderColor: "#E5E7EB", color: accent }}
        >
          {isPlaying ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
        </button>
      )}
      <button onClick={onAdd} className="shrink-0 text-xs font-semibold px-3.5 py-2 rounded-full text-white" style={{ backgroundColor: accent }}>
        {ctaLabel}
      </button>
    </div>
  );
}

// Post-purchase access — Play/Download call the protected-audio route,
// which mints a short-lived signed URL only after re-verifying this exact
// order paid for this exact track (see /api/music/tracks/[id]/audio).
// `paid` (music_orders.payment_status === "paid") gates whether those
// buttons even render as live controls: payment_status starts 'unpaid' and
// only flips once the order is actually paid for — automatically, the
// moment Fapshi confirms a real Mobile Money charge (see
// src/lib/musicOrderPayment.ts, no artist involved), or by the artist
// marking a cash/card order paid by hand (there's no payment gateway
// behind those). Either way, right after checkout the track genuinely
// isn't accessible yet — showing a live-looking Play/Download button in
// that state did nothing when tapped and gave no explanation why. Now it
// shows an honest "pending" state instead, and MusicStorePage's poll flips
// `paid` to true (and this back to real buttons) the moment it clears, no
// reload needed.
function PurchasedItem({
  item,
  orderId,
  orderKey,
  paid,
  accent,
  currency,
  locale,
  t,
  username,
}: {
  item: any;
  orderId: string;
  orderKey: string | null;
  paid: boolean;
  accent: string;
  currency: string;
  locale: string;
  t: any;
  username: string;
}) {
  const [playing, setPlaying] = useState(false);
  const [audio] = useState(() => (typeof Audio !== "undefined" ? new Audio() : null));
  const [loading, setLoading] = useState<"play" | "download" | null>(null);
  const [error, setError] = useState("");

  const isMusic = item.item_type === "song" || item.item_type === "release";

  const fetchSignedUrl = async (download: boolean) => {
    if (!item.track_id) return null;
    const res = await fetch(`/api/music/tracks/${item.track_id}/audio?order=${orderId}`, {
      headers: { ...(download ? { "x-download": "1" } : {}), ...(orderKey ? { "x-order-key": orderKey } : {}) },
    });
    const data = await res.json().catch(() => null);
    // Surfaced rather than swallowed — a stale/expired session, or a
    // track the artist never actually uploaded protected audio for,
    // previously failed here with zero feedback and looked identical to
    // "the button doesn't work."
    if (!res.ok) {
      setError(data?.error || t.music.accessFailedError);
      return null;
    }
    return data.url as string;
  };

  const togglePlay = async () => {
    if (playing) {
      audio?.pause();
      setPlaying(false);
      return;
    }
    setError("");
    setLoading("play");
    const url = await fetchSignedUrl(false);
    setLoading(null);
    if (!url || !audio) return;
    audio.src = url;
    audio.onended = () => setPlaying(false);
    await audio.play();
    setPlaying(true);
  };

  const download = async () => {
    setError("");
    setLoading("download");
    const url = await fetchSignedUrl(true);
    setLoading(null);
    if (url) window.open(url, "_blank");
  };

  return (
    <div className="w-full rounded-2xl p-3 flex flex-col gap-1.5 text-left" style={{ border: "1px solid #E5E7EB" }}>
      <div className="flex items-center gap-3">
        {item.item_type === "support" ? (
          <span className="w-10 h-10 rounded-full flex items-center justify-center shrink-0" style={{ backgroundColor: `${accent}22` }}>
            <Heart size={16} style={{ color: accent }} />
          </span>
        ) : null}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate">{item.name}</p>
          <p className="text-xs" style={{ opacity: 0.6 }} suppressHydrationWarning>
            {formatPrice(item.price, currency, locale)}
          </p>
        </div>
        {isMusic && item.track_id && (
          paid ? (
            <div className="flex gap-1.5 shrink-0">
              <button onClick={togglePlay} disabled={loading === "play"} className="w-9 h-9 rounded-full flex items-center justify-center text-white disabled:opacity-60" style={{ backgroundColor: accent }}>
                {loading === "play" ? <Loader2 size={14} className="animate-spin" /> : playing ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
              </button>
              <button onClick={download} disabled={loading === "download"} className="w-9 h-9 rounded-full flex items-center justify-center border" style={{ borderColor: "#E5E7EB" }}>
                {loading === "download" ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              </button>
            </div>
          ) : (
            <span className="shrink-0 text-[11px] font-medium px-2.5 py-1 rounded-full" style={{ backgroundColor: "#F3F4F6", color: "#6B7280" }}>
              {t.music.pendingConfirmation}
            </span>
          )
        )}
        {item.item_type === "ticket" && !paid && (
          <span className="shrink-0 text-[11px] font-medium px-2.5 py-1 rounded-full" style={{ backgroundColor: "#F3F4F6", color: "#6B7280" }}>
            {t.music.pendingConfirmation}
          </span>
        )}
      </div>

      {/* One digital ticket / QR pass per physical ticket — a quantity-3
          line gets 3 separate "View Ticket" links (see digital_tickets in
          the migration), each independently valid/used/cancelled. Only
          ever populated once the order is actually paid — see
          /api/music/orders/[id]'s own comment. */}
      {item.item_type === "ticket" && paid && item.tickets?.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {item.tickets.map((ticket: any, i: number) => (
            <Link
              key={ticket.id}
              href={`/m/${username}/ticket-pass/${ticket.code}`}
              className="flex items-center justify-center gap-1.5 text-xs font-semibold py-2 rounded-full text-white"
              style={{ backgroundColor: accent }}
            >
              <TicketIcon size={13} />
              {t.music.viewTicketButton}
              {item.tickets.length > 1 ? ` #${i + 1}` : ""}
            </Link>
          ))}
        </div>
      )}

      {error && <p className="text-xs" style={{ color: "#DC2626" }}>{error}</p>}
    </div>
  );
}
