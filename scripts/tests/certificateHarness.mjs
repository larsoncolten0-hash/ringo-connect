// Shared test harness for the Artist Appreciation Certificate suites: a tiny module loader (sucrase + vm, with injectable shims so a test can swap or break any import), an in-memory
// Supabase-like client, and a reader for a TTF's cmap. No network, no real database.
import fs from "fs";
import path from "path";
import vm from "vm";
import { createRequire } from "module";
import { fileURLToPath, pathToFileURL } from "url";
import { loadOgImageResponse } from "./certificateOg.mjs";

export const REPO = fileURLToPath(new URL("../../", import.meta.url));
export const SRC = path.join(REPO, "src");
const require = createRequire(import.meta.url);
const { transform } = require("sucrase");

let ogPromise = null;
const realOg = () => (ogPromise ||= loadOgImageResponse(REPO));
const ImageResponse = class {
  constructor(...args) {
    this._p = realOg().then((OG) => new OG(...args));
  }
  async arrayBuffer() {
    return (await this._p).arrayBuffer();
  }
};

/** overrides: { "<import id>": exports | () => exports (may throw) } checked before anything else. */
export function makeLoader(overrides = {}) {
  const cache = new Map();
  const resolveFile = (p) => [p + ".ts", p + ".tsx", path.join(p, "index.ts"), p].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const code = transform(fs.readFileSync(file, "utf8"), { transforms: ["typescript", "jsx", "imports"], jsxRuntime: "automatic", production: true }).code;
    const mod = { exports: {} };
    cache.set(file, mod);
    vm.runInThisContext(`(function(require, module, exports){${code}\n})`)(makeRequire(path.dirname(file)), mod, mod.exports);
    return mod.exports;
  };
  const makeRequire = (fromDir) => (id) => {
    if (id in overrides) {
      const o = overrides[id];
      return typeof o === "function" ? o() : o;
    }
    if (id === "next/og") return { ImageResponse };
    if (id === "next/link") return { __esModule: true, default: (p) => p.children };
    if (id.startsWith("@/") || id.startsWith(".")) {
      const file = resolveFile(id.startsWith("@/") ? path.join(SRC, id.slice(2)) : path.resolve(fromDir, id));
      // an override named "@/lib/x/y" also replaces the module when another file imports it as "./y"
      const key = "@/" + path.relative(SRC, file).split(path.sep).join("/").replace(/\.(ts|tsx)$/, "").replace(/\/index$/, "");
      if (key in overrides) return typeof overrides[key] === "function" ? overrides[key]() : overrides[key];
      return load(file);
    }
    return require(id);
  };
  return { load: (rel) => load(path.join(SRC, rel)), loadAbs: load, resolveFile, require: makeRequire(SRC) };
}

/** An in-memory stand-in for the Supabase client: select / eq / in / maybeSingle / update, over plain arrays. Rows may embed related objects (profiles) directly. */
export function makeDb(seed, hooks = {}) {
  const tables = JSON.parse(JSON.stringify(seed));
  const calls = [];
  const from = (name) => {
    let filters = [], mode = "select", payload = null, one = false, columns = "";
    const q = {
      select(c) { columns = c || ""; return q; },
      eq(c, v) { filters.push((r) => r[c] === v); return q; },
      in(c, vs) { filters.push((r) => vs.includes(r[c])); return q; },
      // ILIKE with PostgreSQL's rules: a backslash escapes the next character, % = any run, _ = any single character (so an unescaped _ or % in a pattern WOULD match other values)
      ilike(c, pattern) {
        const literal = (x) => x.split("").map((k) => (".*+?^${}()|[]" + "\\").includes(k) ? "\\" + k : k).join("");
        let re = "";
        for (let i = 0; i < pattern.length; i++) {
          const ch = pattern[i];
          if (ch === "\\") { i++; re += literal(pattern[i] ?? ""); }
          else if (ch === "%") re += ".*";
          else if (ch === "_") re += ".";
          else re += literal(ch);
        }
        const rx = new RegExp("^" + re + "$", "i");
        filters.push((r) => typeof r[c] === "string" && rx.test(r[c]));
        return q;
      },
      limit() { return q; },
      update(p) { mode = "update"; payload = p; return q; },
      maybeSingle() { one = true; return q; },
      then(res, rej) {
        try {
          calls.push({ table: name, mode, columns });
          const forced = hooks.fail?.({ table: name, mode, columns });
          if (forced) return res({ data: null, error: forced });
          const rows = (tables[name] || []).filter((r) => filters.every((f) => f(r)));
          if (mode === "update") { rows.forEach((r) => Object.assign(r, payload)); return res({ data: rows, error: null }); }
          const out = rows.map((r) => (columns.includes("supporter_name") || !("supporter_name" in r) ? r : Object.fromEntries(Object.entries(r).filter(([k]) => k !== "supporter_name"))));
          res({ data: one ? out[0] ?? null : out, error: null });
        } catch (e) { rej?.(e); }
      },
    };
    return q;
  };
  return { tables, calls, client: { from } };
}

/** The code points a TTF actually has glyphs for (cmap formats 4 and 12). */
export function ttfCodePoints(buf) {
  const n = buf.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < n; i++) if (buf.toString("latin1", 12 + 16 * i, 16 + 16 * i) === "cmap") cmap = buf.readUInt32BE(12 + 16 * i + 8);
  if (cmap < 0) throw new Error("no cmap table");
  const subs = buf.readUInt16BE(cmap + 2);
  const out = new Set();
  for (let i = 0; i < subs; i++) {
    const sub = cmap + buf.readUInt32BE(cmap + 4 + 8 * i + 4);
    const fmt = buf.readUInt16BE(sub);
    if (fmt === 4) {
      const segX2 = buf.readUInt16BE(sub + 6), segs = segX2 / 2;
      const end = sub + 14, start = end + segX2 + 2, delta = start + segX2, range = delta + segX2;
      for (let s = 0; s < segs; s++) {
        const e = buf.readUInt16BE(end + 2 * s), b = buf.readUInt16BE(start + 2 * s), d = buf.readInt16BE(delta + 2 * s), ro = buf.readUInt16BE(range + 2 * s);
        for (let c = b; c <= e && c < 0xffff; c++) {
          let gid;
          if (ro === 0) gid = (c + d) & 0xffff;
          else { const g = buf.readUInt16BE(range + 2 * s + ro + 2 * (c - b)); gid = g === 0 ? 0 : (g + d) & 0xffff; }
          if (gid !== 0) out.add(c);
        }
      }
    } else if (fmt === 12) {
      const groups = buf.readUInt32BE(sub + 12);
      for (let g = 0; g < groups; g++) {
        const b = buf.readUInt32BE(sub + 16 + 12 * g), e = buf.readUInt32BE(sub + 20 + 12 * g), gid = buf.readUInt32BE(sub + 24 + 12 * g);
        for (let c = b; c <= e; c++) if (gid + (c - b) !== 0) out.add(c);
      }
    }
  }
  return out;
}

export { pathToFileURL };
