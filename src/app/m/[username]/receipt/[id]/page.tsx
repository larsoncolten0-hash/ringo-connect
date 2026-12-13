import type { Metadata, ResolvingMetadata } from "next";
import ReceiptPageView from "@/components/music/ReceiptPageView";
import ReceiptLocked from "@/components/music/ReceiptLocked";
import { resolveReceiptPage } from "@/lib/music/access/receiptPage";
import { generateNoIndexMetadata, generateViewport } from "@/lib/profileMetadata";

// A receipt is reachable only with a credential: not indexable (see profileMetadata.generateNoIndexMetadata), and the link
// is never leaked onward in a Referer header (this also covers the same-origin hop from the unlock screen to the receipt).
export { generateViewport };
export async function generateMetadata(props: { params: { username: string } }, parent: ResolvingMetadata): Promise<Metadata> {
  return { ...(await generateNoIndexMetadata(props, parent)), referrer: "no-referrer" };
}

// The premium fan-facing receipt for a music/ticket/merch order — the "View Receipt" destination linked from
// MusicStorePage's confirmation screen, the receipt email and My Ringo. It contains the buyer's name and email, so the
// order's id alone does not open it. See src/lib/music/access/receiptPage.ts for the decision (it runs BEFORE any receipt
// data is read) and src/lib/music/access/engine.ts for what counts as a credential. An unknown, protected or mismatched
// link all show the same "confirm it's you" screen. There is deliberately no redirect here: a single-use ?u= link is
// exchanged only by the button's POST, never by loading this page.
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ReceiptPage({
  params,
  searchParams,
}: {
  params: { username: string; id: string };
  searchParams: { k?: string | string[]; u?: string | string[] };
}) {
  const result = await resolveReceiptPage(params.username, params.id, { k: first(searchParams.k), u: first(searchParams.u) });

  if (result.kind === "locked") {
    return <ReceiptLocked orderId={params.id} username={params.username} unlockToken={result.unlockToken} />;
  }
  return <ReceiptPageView data={result.data} grant={result.grant} />;
}
