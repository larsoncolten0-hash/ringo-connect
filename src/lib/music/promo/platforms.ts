// The external streaming platforms the flyer can show, as plain data (no artwork), so the dashboard can list them without loading any logo file. Apple Music is deliberately absent until the
// correct logo is supplied (the supplied file is the old iTunes icon). The artwork lives in platformLogos.ts.
export type PlatformId = "spotify" | "audiomack" | "youtube" | "deezer";

export const PLATFORM_NAMES: Record<PlatformId, string> = { spotify: "Spotify", audiomack: "Audiomack", youtube: "YouTube", deezer: "Deezer" };
// Icon-only artwork: the flyer prints the platform's name beside it.
export const PLATFORM_NAMED: Record<PlatformId, boolean> = { spotify: true, audiomack: false, youtube: true, deezer: false };
