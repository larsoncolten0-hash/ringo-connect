// TEST-ONLY helper: gives the certificate tests the SAME image renderer production uses: Next's own `next/og` ImageResponse over Next's stock, unmodified @vercel/og module.
//
// Why a helper is needed at all: that module locates its wasm and font files with `fileURLToPath(path.join(import.meta.url, "../file"))`, evaluated once when the module is first imported.
// path.join on a file:// URL only gives a usable result with POSIX path rules, which is what Vercel / Linux (where production runs) uses natively; on Windows it yields ".\file:\C:\..." and the
// import fails. So, on Windows only, the module is imported once while path.join is POSIX; every later use (including Next's own `next/og` wrapper, which imports the same module) then finds it
// already loaded. Nothing in Next or in the module is edited, copied or patched, and on Linux this helper changes nothing (path.join already is path.posix.join).
import { createRequire } from "module";
import path from "path";
import { pathToFileURL } from "url";

let loaded = null;

export async function loadOgImageResponse(repoRoot) {
  if (loaded) return loaded;
  const require = createRequire(path.join(repoRoot, "package.json"));
  const stock = require.resolve("next/dist/compiled/@vercel/og/index.node.js");
  const nodePath = require("path");
  const sync = require("module").syncBuiltinESMExports;
  const original = nodePath.join;
  nodePath.join = nodePath.posix.join;
  sync();
  try {
    await import(pathToFileURL(stock).href); // the stock module, evaluated once under POSIX rules
  } finally {
    nodePath.join = original;
    sync();
  }
  loaded = require("next/og").ImageResponse; // Next's own wrapper: what src/lib/music/certificate/render.tsx imports in production
  return loaded;
}
