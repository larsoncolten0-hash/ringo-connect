import sharp from "sharp";

// The song's own cover, fetched server-side and re-encoded for the certificate. The cover URL is data an artist typed or uploaded, so it is NOT trusted: only https URLs on this
// project's own Supabase storage host are fetched (no internal addresses, no redirects), with a short timeout and a size cap, and the bytes are decoded and re-encoded with sharp
// (so only a real image can pass and nothing from the response is passed on as-is). Any problem returns null and the certificate is drawn without artwork. Deterministic output.

export const ARTWORK_TIMEOUT_MS = 2500;
export const ARTWORK_MAX_BYTES = 6 * 1024 * 1024;
export const ARTWORK_SIZE = 720;

export function allowedArtworkHosts(env: Record<string, string | undefined> = process.env): string[] {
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
export function isFetchableArtworkUrl(raw: string | null | undefined, hosts: string[]): boolean {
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

export async function fetchArtworkDataUrl(
  coverUrl: string | null | undefined,
  opts: { hosts?: string[]; fetchImpl?: FetchLike; timeoutMs?: number } = {}
): Promise<string | null> {
  const hosts = opts.hosts ?? allowedArtworkHosts();
  if (!isFetchableArtworkUrl(coverUrl, hosts)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? ARTWORK_TIMEOUT_MS);
  try {
    const res = await (opts.fetchImpl ?? (fetch as unknown as FetchLike))(coverUrl as string, { signal: controller.signal, redirect: "error" });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (!type.startsWith("image/")) return null;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > ARTWORK_MAX_BYTES) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > ARTWORK_MAX_BYTES) return null;
    const jpeg = await sharp(bytes, { failOn: "error", limitInputPixels: 40_000_000 })
      .rotate()
      .resize(ARTWORK_SIZE, ARTWORK_SIZE, { fit: "cover", position: "centre" })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 88, mozjpeg: false })
      .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
