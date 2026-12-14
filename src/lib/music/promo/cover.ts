import sharp from "sharp";

// The song's own cover, fetched server-side and re-encoded for the flyer. The cover URL is data an artist typed or uploaded, so it is NOT trusted: only https URLs on this project's own
// Supabase storage host are fetched (no internal addresses, no redirects), with a short timeout and a size cap, and the bytes are decoded and re-encoded with sharp (so only a real image can pass
// and nothing from the response is passed on as-is). Any aspect ratio is centre-cropped to a square. Any problem returns null and the flyer is drawn with a typographic cover instead.

export const COVER_TIMEOUT_MS = 3500;
export const COVER_MAX_BYTES = 8 * 1024 * 1024;
export const COVER_SIZE = 1000;

export function allowedCoverHosts(env: Record<string, string | undefined> = process.env): string[] {
  const hosts: string[] = [];
  for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"]) {
    const v = env[key];
    if (!v) continue;
    try {
      const h = new URL(v).hostname.toLowerCase();
      if (h && !hosts.includes(h)) hosts.push(h);
    } catch {
      // not a URL: ignored
    }
  }
  return hosts;
}

/** Is this cover URL one we are willing to fetch? Pure. */
export function isFetchableCoverUrl(raw: string | null | undefined, hosts: string[]): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
    return hosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

type FetchLike = (url: string, init: { signal: AbortSignal; redirect: "error" }) => Promise<{ ok: boolean; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }>;

export async function fetchCoverDataUrl(
  coverUrl: string | null | undefined,
  opts: { hosts?: string[]; fetchImpl?: FetchLike; timeoutMs?: number } = {}
): Promise<string | null> {
  const hosts = opts.hosts ?? allowedCoverHosts();
  if (!isFetchableCoverUrl(coverUrl, hosts)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? COVER_TIMEOUT_MS);
  try {
    const res = await (opts.fetchImpl ?? (fetch as unknown as FetchLike))(coverUrl as string, { signal: controller.signal, redirect: "error" });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (!type.startsWith("image/")) return null;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > COVER_MAX_BYTES) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > COVER_MAX_BYTES) return null;
    const jpeg = await sharp(bytes, { failOn: "error", limitInputPixels: 60_000_000 })
      .rotate()
      .resize(COVER_SIZE, COVER_SIZE, { fit: "cover", position: "centre" })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 90, mozjpeg: false })
      .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
