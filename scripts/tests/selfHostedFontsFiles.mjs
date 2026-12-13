// The EXACT files the self-hosted fonts change touches: the font declarations (Space Grotesk and Inter in the root layout, Bricolage Grotesque for the landing hero, Big Shoulders Display for the Music profile) move
// from next/font/google to next/font/local, the verified font files and their SIL OFL licences live in src/assets/fonts, and one existing test is updated to the new declarations. No payment, auth, database, migration or
// Music-delivery code is involved.
// Same convention as musicDeliveryFiles.mjs / publicCatalogCacheFiles.mjs: explicit, no wildcards, no directories.
export const SELF_HOSTED_FONT_FILES = new Set([
  "scripts/tests/selfHostedFontsFiles.mjs",
  "scripts/tests/landingHero.test.mjs",
  "src/app/layout.tsx",
  "src/components/landing/heroFont.ts",
  "src/components/music/profile/musicFont.ts",
  "src/assets/fonts/README.md",
  "src/assets/fonts/space-grotesk/SpaceGrotesk-wght.woff2",
  "src/assets/fonts/space-grotesk/OFL.txt",
  "src/assets/fonts/bricolage-grotesque/BricolageGrotesque-wght-opsz14.woff2",
  "src/assets/fonts/bricolage-grotesque/OFL.txt",
  "src/assets/fonts/big-shoulders-display/BigShouldersDisplay-wght.woff2",
  "src/assets/fonts/big-shoulders-display/OFL.txt",
  "src/assets/fonts/inter/Inter-latin.woff2",
  "src/assets/fonts/inter/Inter-latin-ext.woff2",
  "src/assets/fonts/inter/Inter-vietnamese.woff2",
  "src/assets/fonts/inter/Inter-greek.woff2",
  "src/assets/fonts/inter/Inter-greek-ext.woff2",
  "src/assets/fonts/inter/Inter-cyrillic.woff2",
  "src/assets/fonts/inter/Inter-cyrillic-ext.woff2",
  "src/assets/fonts/inter/OFL.txt",
  // The older "only registered files changed" guards that exempt this change set by exact file (each one edited only to import this set).
  "scripts/tests/aiBusinessTools.test.mjs",
  "scripts/tests/avatarShape.test.mjs",
  "scripts/tests/overview.test.mjs",
  "scripts/tests/performance.test.mjs",
  "scripts/tests/saveContactAndroid.test.mjs",
  "scripts/tests/whatsappSecurityAudit.test.mjs",
]);
