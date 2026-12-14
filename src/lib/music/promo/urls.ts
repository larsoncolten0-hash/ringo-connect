// The song's public Ringo Connect page. NOT a new URL structure: this is the canonical item page that already exists at /m/<username>/<type>/<id>
// (src/app/m/[username]/[type]/[id]/page.tsx, type "track"), the same path the page's own share metadata uses. It shows the song and its Buy button for that exact song.

export function siteBase(env: Record<string, string | undefined> = process.env): string {
  return (env.NEXT_PUBLIC_SITE_URL || "https://ringoconnectltd.com").replace(/\/$/, "");
}

export function songPublicUrl(username: string, trackId: string, env: Record<string, string | undefined> = process.env): string {
  return `${siteBase(env)}/m/${encodeURIComponent(username)}/track/${encodeURIComponent(trackId)}`;
}

/** The link as printed on the flyer: no protocol, so it reads cleanly. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "");
}
