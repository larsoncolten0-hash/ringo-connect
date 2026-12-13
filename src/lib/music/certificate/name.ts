// The name on the certificate is the buyer's own name from the normal song checkout (music_orders.customer_name). There is no separate certificate-name field, endpoint or column.
// Pure. Whatever is stored is cleaned here before it is drawn, and limited to the characters the certificate fonts contain, so a stored value can never render as empty boxes or carry
// control / bidi characters.

// The code points the certificate can actually DRAW: the union of what the embedded fonts contain (Cormorant Garamond SemiBold, with Inter as the glyph fallback the renderer is given), measured from the
// fonts themselves (src/assets/fonts/certificate/README.md; scripts/tests/musicCertificate.test.mjs re-reads the font files and fails if a range here is not really covered). It deliberately
// leaves out the soft hyphen and the few rare letters neither font has (for example U+01C4 and U+1E9C). Combining marks are left out too (they are not positioned reliably); precomposed letters are kept.
export const CERTIFICATE_GLYPH_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x20, 0x7e], [0xa0, 0xac], [0xae, 0x1c3], [0x1c5, 0x254], [0x256, 0x27b], [0x27e, 0x284], [0x286, 0x290], [0x292, 0x2a4], [0x2a6, 0x2af], [0x2bb, 0x2bc], [0x2c6, 0x2c6], [0x2da, 0x2da], [0x2dc, 0x2dc], [0x1e00, 0x1e9b], [0x1e9d, 0x1eff], [0x2010, 0x2015], [0x2018, 0x201e], [0x2022, 0x2022], [0x2026, 0x2026], [0x2032, 0x2033], [0x20ac, 0x20ac], [0x2116, 0x2116],
];

export const hasGlyph = (cp: number): boolean => CERTIFICATE_GLYPH_RANGES.some(([a, b]) => cp >= a && cp <= b);

// Soft hyphen and no-break space render oddly or invisibly; angle brackets are never part of a name.
const DROP = new Set<number>([0xad, 0x3c, 0x3e]);
const isSpace = (cp: number) => cp === 0x20 || cp === 0xa0 || cp === 0x2009;

/**
 * Any text the certificate draws (artist, song title, buyer name): only characters the fonts contain survive, so the renderer is never asked for a glyph it would have to look up elsewhere
 * (it would try to download an emoji or a fallback font from the network, which a certificate must never do). Whitespace is collapsed; an unusable string becomes "".
 */
export function drawableText(input: unknown): string {
  if (typeof input !== "string") return "";
  let out = "";
  for (const ch of input.normalize("NFC")) {
    const cp = ch.codePointAt(0)!;
    if (isSpace(cp)) out += " ";
    else if (cp < 0x20 || DROP.has(cp) || !hasGlyph(cp)) continue;
    else out += ch;
  }
  return out.replace(/ +/g, " ").trim();
}

/** The longest checkout name drawn in full; a longer one is shortened at a word boundary by the renderer. */
export const RECIPIENT_NAME_MAX = 60;

/**
 * The buyer's name as typed in the normal song checkout (music_orders.customer_name), made safe to draw: only characters the fonts contain survive. A value that is not really a name
 * (an email address, a phone number, or nothing readable) is never drawn: it gives null, i.e. the anonymous certificate. Pure; the value comes from the stored order, never from a request.
 */
export function displayCheckoutName(stored: unknown): string | null {
  const text = drawableText(stored);
  if (!text || text.includes("@")) return null;
  const letters = [...text].filter((c) => /\p{L}/u.test(c)).length;
  const digits = [...text].filter((c) => /\d/.test(c)).length;
  if (letters < 2 || digits >= letters) return null;
  return text;
}
