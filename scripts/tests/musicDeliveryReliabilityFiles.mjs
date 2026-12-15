// The EXACT already-protected music delivery files the delivery reliability pass changes on purpose (failure classification with
// jitter, missing-audio handling, recovery of paid orders with no delivery row, provider-event linkage, admin retry). The earlier
// "protected files are untouched" guards (musicShop, musicCertificate) exempt these by exact file and nothing else; every other
// protected file is still compared with that guard's starting revision. Same convention as musicPromoFiles.mjs: explicit, no wildcards.
export const MUSIC_DELIVERY_RELIABILITY_FILES = new Set([
  "src/lib/music/delivery/engine.ts",
  "src/lib/music/delivery/deps.ts",
  "src/lib/music/delivery/hooks.ts",
  "src/lib/email/provider.ts",
  "src/app/api/cron/music-delivery-retry/route.ts",
  "scripts/tests/musicDelivery.test.mjs",
]);
