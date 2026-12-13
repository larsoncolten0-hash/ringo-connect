// How much of an order's MP3s fit in one email.
//
// Resend caps a message at 40 MB AFTER base64 encoding (about +33%), so a 20 MB raw budget keeps every message
// comfortably inside the provider limit. A file that does not fit is not dropped: it stays in the email as a
// secure download link.

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export type SizedTrack = { id: string; size: number | null };

/**
 * Greedy, in purchase order. A track whose size is unknown is never attached (we will not buffer a file we
 * cannot bound). A track too big for what is left is skipped but a later, smaller one may still fit.
 */
export function planAttachments(tracks: SizedTrack[], budget: number = MAX_ATTACHMENT_BYTES): { attach: string[]; linkOnly: string[] } {
  const attach: string[] = [];
  const linkOnly: string[] = [];
  let used = 0;
  for (const t of tracks) {
    if (t.size !== null && Number.isFinite(t.size) && t.size > 0 && used + t.size <= budget) {
      attach.push(t.id);
      used += t.size;
    } else {
      linkOnly.push(t.id);
    }
  }
  return { attach, linkOnly };
}

export type AttachmentMode = "attached" | "partial" | "link_only";

export function attachmentModeFor(attachedCount: number, totalCount: number): AttachmentMode {
  if (attachedCount <= 0) return "link_only";
  return attachedCount >= totalCount ? "attached" : "partial";
}
