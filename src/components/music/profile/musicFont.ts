import localFont from "next/font/local";

// Poster-style display face for the artist's name and titles. Loaded once, only by the Music profile and its destination pages (nothing else imports this module).
// Self-hosted (src/assets/fonts, see its README): the file carries the latin, latin-ext and vietnamese glyphs the app used to request, with the same two faces (800 and 900).
export const display = localFont({
  src: [
    { path: "../../../assets/fonts/big-shoulders-display/BigShouldersDisplay-wght.woff2", weight: "800", style: "normal" },
    { path: "../../../assets/fonts/big-shoulders-display/BigShouldersDisplay-wght.woff2", weight: "900", style: "normal" },
  ],
  variable: "--font-mp-display",
  display: "swap",
});
