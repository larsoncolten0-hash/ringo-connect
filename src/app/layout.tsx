import type { Metadata, Viewport } from "next";
import type { CSSProperties } from "react";
import localFont from "next/font/local";
import { LanguageProvider } from "@/components/LanguageProvider";
import { SoundProvider } from "@/components/SoundProvider";
import ReferralCapture from "@/components/ReferralCapture";
import AmbassadorCodeCapture from "@/components/AmbassadorCodeCapture";
import { getBrandingSettings } from "@/lib/branding";
import "./globals.css";

// Self-hosted (src/assets/fonts, see its README): the production build no longer depends on Google Fonts answering with parseable
// URLs. Same family, same CSS variable, same two faces (500 and 700) as before — both faces are the one variable file, exactly as Google
// served it, so intermediate weights still snap to 500 / 700 as they always have.
const display = localFont({
  src: [
    { path: "../assets/fonts/space-grotesk/SpaceGrotesk-wght.woff2", weight: "500", style: "normal" },
    { path: "../assets/fonts/space-grotesk/SpaceGrotesk-wght.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-display",
  display: "swap",
});

// Inter (body), self-hosted like the display face: see src/assets/fonts/README.md. It is cut into the SAME seven unicode-range slices Google served, so a
// page still downloads only the slice(s) its text needs (normally just Latin, which is the only one preloaded). next/font/local cannot slice one font by
// unicode-range, so each slice is its own declaration; they are chained into ONE font stack below, in the order that resolves overlapping code points exactly
// as Google's single family did (the last @font-face won), with the metric-adjusted fallback face last. The files are pinned at optical size 14 (what Google
// served) with weight 100-900 variable, and carry the same OpenType features (tnum / pnum / calt / frac / kern ...) the app already relies on.
const bodyLatin = localFont({
  src: [{ path: "../assets/fonts/inter/Inter-latin.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  declarations: [{ prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" }],
});
const bodyLatinExt = localFont({
  src: [{ path: "../assets/fonts/inter/Inter-latin-ext.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF" }],
});
const bodyVietnamese = localFont({
  src: [{ path: "../assets/fonts/inter/Inter-vietnamese.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB" }],
});
const bodyGreek = localFont({
  src: [{ path: "../assets/fonts/inter/Inter-greek.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF" }],
});
const bodyGreekExt = localFont({
  src: [{ path: "../assets/fonts/inter/Inter-greek-ext.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+1F00-1FFF" }],
});
const bodyCyrillic = localFont({
  src: [{ path: "../assets/fonts/inter/Inter-cyrillic.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116" }],
});
const bodyCyrillicExt = localFont({
  src: [{ path: "../assets/fonts/inter/Inter-cyrillic-ext.woff2", weight: "100 900", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F" }],
});

// "'__Inter_xxx', '__Inter_Fallback_xxx'" -> the Latin family, and the fallback face that must come after every other slice.
const [bodyLatinFamily, bodyFallbackFamily] = bodyLatin.style.fontFamily.split(/,\s*/);
const bodyFontStack = [
  bodyLatinFamily,
  bodyLatinExt.style.fontFamily,
  bodyVietnamese.style.fontFamily,
  bodyGreek.style.fontFamily,
  bodyGreekExt.style.fontFamily,
  bodyCyrillic.style.fontFamily,
  bodyCyrillicExt.style.fontFamily,
  bodyFallbackFamily,
].join(", ");


// generateMetadata (not a static `metadata` export) so the title/favicon
// come from src/lib/branding.ts — an admin's /admin/branding change shows
// up here without a code change. dashboardMetadata.ts/adminMetadata.ts/
// profileMetadata.ts each export their own generateMetadata that
// overrides this per-route (a per-creator or per-admin identity makes
// more sense there than the platform's own), so this is really just the
// fallback for the landing page, auth pages, and anywhere else that
// doesn't define one of those.
export async function generateMetadata(): Promise<Metadata> {
  const { appName, faviconUrl } = await getBrandingSettings();
  return {
    title: appName,
    description: "Your links, your catalog, one page — connect on WhatsApp.",
    icons: { icon: faviconUrl },
  };
}

// Same reasoning as generateMetadata above — dynamic so `themeColor`
// reflects the admin's configured PWA theme color, everything else
// unchanged from the static viewport this replaces. Locking
// maximumScale/userScalable is what stops pinch- and double-tap-zoom, and
// viewportFit lets content draw under the iOS notch/home-indicator area
// (paired with the safe-area-inset padding already used for the mobile
// tab bar) — both are what make the installed PWA read as a real
// Android/iOS app rather than a zoomable mobile website.
export async function generateViewport(): Promise<Viewport> {
  const { pwaThemeColor } = await getBrandingSettings();
  return {
    width: "device-width",
    initialScale: 1,
    maximumScale: 1,
    userScalable: false,
    viewportFit: "cover",
    themeColor: pwaThemeColor,
  };
}

// Tailwind's --ringo-indigo variable holds R G B channel numbers, not a
// hex string (see globals.css's own comment on why) — this converts the
// hex color stored in branding_settings.primary_color into that form.
// Falls back to the real default's channels if the stored value is ever
// malformed, so a bad admin input can never break every ringo-indigo
// utility in the app at once.
function hexToRgbChannels(hex: string): string {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return "79 70 229";
  const n = parseInt(match[1], 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

// Runs before paint to avoid a light-mode flash for users who prefer dark.
const themeInitScript = `
(function() {
  var saved = localStorage.getItem('ringo-theme');
  var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (saved === 'dark' || (!saved && prefersDark)) {
    document.documentElement.classList.add('dark');
  }
})();
`;

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { primaryColor } = await getBrandingSettings();
  // Every profile picture, cover and artwork comes from the project's own storage host. Opening that connection (DNS + TLS, several round trips on a mobile network) while the HTML is
  // still being read, instead of when the first image is discovered, brings the main image in sooner. Images are anonymous requests, so no `crossorigin`.
  let storageOrigin: string | null = null;
  try {
    if (process.env.NEXT_PUBLIC_SUPABASE_URL) storageOrigin = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin;
  } catch {
    storageOrigin = null;
  }

  return (
    <html lang="en" className={display.variable} style={{ "--font-body": bodyFontStack } as CSSProperties}>
      <head>
        {storageOrigin && <link rel="preconnect" href={storageOrigin} />}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        {/* Overrides --ringo-indigo (defined in globals.css) with the
            admin's configured primary brand color — every `ringo-indigo`
            Tailwind utility (see tailwind.config.ts) reads this variable,
            so this one override is what makes "Primary brand color" in
            /admin/branding actually repaint the whole app's accent color,
            not just a cosmetic setting nothing reads. Inline in <head>
            (not a class toggle) so it applies before first paint, same
            reasoning as the theme-init script above. */}
        <style dangerouslySetInnerHTML={{ __html: `:root{--ringo-indigo:${hexToRgbChannels(primaryColor)};}` }} />
      </head>
      <body>
        <ReferralCapture />
        <AmbassadorCodeCapture />
        <LanguageProvider>
          <SoundProvider>{children}</SoundProvider>
        </LanguageProvider>
      </body>
    </html>
  );
}
