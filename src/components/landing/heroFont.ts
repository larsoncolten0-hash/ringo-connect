import localFont from "next/font/local";

// The landing hero's display face (Phase 2A pilot). Loaded here, in the landing module graph, and not in the root layout, so
// the font file is only requested on the page that uses it; every other route keeps loading exactly what it loaded before
// (Space Grotesk for display, Inter for body). Weights 600 and 700 only: 800 wrapped the long French headline to a fourth line.
// Self-hosted (src/assets/fonts, see its README). The file has its optical-size axis pinned at 14 and width at 100 — exactly the instance Google
// served — so the hero keeps its current letterforms at every size; only the weight axis is variable, and the two faces are still 600 and 700.
export const heroDisplay = localFont({
  src: [
    { path: "../../assets/fonts/bricolage-grotesque/BricolageGrotesque-wght-opsz14.woff2", weight: "600", style: "normal" },
    { path: "../../assets/fonts/bricolage-grotesque/BricolageGrotesque-wght-opsz14.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-hero-display",
  display: "swap",
});
