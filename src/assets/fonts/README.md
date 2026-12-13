# Self-hosted fonts

These are the exact typefaces the app used to fetch from Google Fonts at build time (`next/font/google`), now served from the repository with `next/font/local`,
so a production build no longer depends on Google Fonts being reachable or answering in a parseable format. (Next.js 14.2.x's Google font loader throws
`Cannot read properties of null (reading '1')` when Google intermittently returns font-file URLs without a file extension.)

Typography is unchanged: same family, same CSS variable names, same declared weights (each declared weight is a face of the same variable file, exactly as Google served it).

## Source and licence

Every font is from the official **google/fonts** repository, pinned to commit `97b86ff6f36da243cc5de16185f9e82eebec2970`. Each downloaded file's git blob SHA-1 was recomputed and matched against the hash GitHub reports for that path at that commit.
All three are licensed under the **SIL Open Font License, Version 1.1** (full text in each folder's `OFL.txt`, copied unmodified from the same commit). None declares a Reserved Font Name, and `OS/2.fsType` is 0 (embedding unrestricted).

| Family | Copyright (from its `OFL.txt`) | Folder |
|---|---|---|
| Space Grotesk | Copyright 2020 The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk) | `space-grotesk/` |
| Bricolage Grotesque | Copyright 2022 The Bricolage Grotesque Project Authors (https://github.com/ateliertriay/bricolage) | `bricolage-grotesque/` |
| Big Shoulders Display | Copyright 2019 The Big Shoulders Project Authors (https://github.com/xotypeco/big_shoulders) | `big-shoulders-display/` |
| Inter | Copyright 2020 The Inter Project Authors (https://github.com/rsms/inter) | `inter/` |

## Files

### Space Grotesk

- Shipped file: `space-grotesk/SpaceGrotesk-wght.woff2` (49320 bytes, SHA-256 `a697d0ae3dabcd1f74053e3d6c0125dd40d7dd05e602732c0fd935c206502da9`)
- Source: `ofl/spacegrotesk/SpaceGrotesk[wght].ttf` at the commit above (136676 bytes, SHA-256 `acad6de1fc93436f5c0f1f4137751ef04f1aea3063e7036535970ffcfbd79f72`)
- Change from source: Lossless TTF to WOFF2 conversion only; the weight axis (300-700) is kept.
- CSS variable `--font-display`; declared weights 500, 700; declared in `src/app/layout.tsx`

### Bricolage Grotesque

- Shipped file: `bricolage-grotesque/BricolageGrotesque-wght-opsz14.woff2` (66444 bytes, SHA-256 `c8c9ad31c910a583e75ef34a85c3e76927e7407547120ce3c49910f711eb66b7`)
- Source: `ofl/bricolagegrotesque/BricolageGrotesque[opsz,wdth,wght].ttf` at the commit above (408496 bytes, SHA-256 `413e7357809ddd12fd80a96a8a396de0e401638d4acd3cb3e37532f0472ac682`)
- Change from source: TTF to WOFF2, with the optical-size axis pinned at 14 and the width axis at 100 so only the weight axis (200-800) stays variable. This is exactly the instance Google Fonts serves (verified), and stops the browser auto-selecting an optical size per font-size.
- CSS variable `--font-hero-display`; declared weights 600, 700; declared in `src/components/landing/heroFont.ts`

### Big Shoulders Display

- Shipped file: `big-shoulders-display/BigShouldersDisplay-wght.woff2` (82452 bytes, SHA-256 `d659d41cecd17834195c88413a5080b4236e93aded26a25cae1306f2f5f14aee`)
- Source: `ofl/bigshouldersdisplay/BigShouldersDisplay[wght].ttf` at the commit above (219532 bytes, SHA-256 `60e208dc276a1c35fc5b62e94f9fb959c40c11783a9eb7548175c14b1fbeb720`)
- Change from source: Lossless TTF to WOFF2 conversion only; the weight axis (100-900) is kept.
- CSS variable `--font-mp-display`; declared weights 800, 900; declared in `src/components/music/profile/musicFont.ts`

### Inter (body font, `--font-body`)

- Source: `ofl/inter/Inter[opsz,wght].ttf` at the commit above (876576 bytes, SHA-256 `29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031`), version 4.001. Licence SIL OFL 1.1, no Reserved Font Name.
- Shipped as **seven WOFF2 slices**, one per Google unicode-range slice, so a page still downloads only the slice(s) its text needs (normally just Latin, ~42 KB):

  - `inter/Inter-latin.woff2` (42488 bytes, SHA-256 `2389ead9ea475813c81361253bced13c34051464a2170f7a3dc946dd41b07046`)
  - `inter/Inter-latin-ext.woff2` (79636 bytes, SHA-256 `a411f54e434efc7636c27d1b811118b6f576dd129a75c304bf12247e238aca12`)
  - `inter/Inter-vietnamese.woff2` (9496 bytes, SHA-256 `75387ee264506daaf11f21bced429678f3f4e94db88228a73a9fe9033b59873c`)
  - `inter/Inter-greek.woff2` (18384 bytes, SHA-256 `66e3434440d4df6a492865424445328e73552887478e8d0c0a610195eeffe12c`)
  - `inter/Inter-greek-ext.woff2` (10676 bytes, SHA-256 `afa650883d8032c8750d0958516bfd5d40742c703764bc1c13471f0537824698`)
  - `inter/Inter-cyrillic.woff2` (18220 bytes, SHA-256 `a57752da223abe49a7f214b7e3670f7582501e5c5a5566abbd0ea0161d1a3b86`)
  - `inter/Inter-cyrillic-ext.woff2` (25328 bytes, SHA-256 `c701c194575f4ad6766f204a8f0070cef10caf2de1a06e59051311b55731f8ca`)

- Change from source: optical-size axis pinned at 14 (exactly what Google served; otherwise browsers would auto-pick an optical size per font-size), weight axis 100-900 kept; cut to each slice's code points as Google ships them and to the same OpenType features Google ships (`tnum`/`pnum`/`calt`/`frac`/`kern`/... — the app uses `tabular-nums` in ~140 places; the font's stylistic sets are not shipped, as before).
- Declared in `src/app/layout.tsx` as seven `localFont` calls (one per slice, each with its `unicode-range`), chained into one font stack set on `<html>` as `--font-body`: Latin first, its metric-adjusted fallback face last. Only the Latin slice is preloaded.
- Verified against the files Google serves: identical usable code points per slice, identical outlines and advances at weights 100/300/400/500/600/700/900 (0.00 deviation over 11,543 glyph comparisons), and identical HarfBuzz text shaping in 520 runs (kerning, tabular/proportional numerals, fractions, contextual alternates).

## How the files were verified before they were added

- Embedded family name, copyright and licence strings read from each font's `name` table; `fvar` axes confirmed.
- Coverage: every code point Google serves to the app today (its latin, latin-ext and vietnamese slices) is present in the shipped files, plus more.
- Shapes: the shipped files were compared glyph-by-glyph (outline points and advance widths) with the files Google serves, at every declared weight, across all three slices. Space Grotesk and Big Shoulders Display are identical; Bricolage Grotesque differs by at most 0.23 units of 1000 (0.02% of the em), which is instancing rounding.

## Regenerating or updating

Use Python `fonttools` + `brotli`. WOFF2 conversion: `TTFont(src)`, set `font.flavor = 'woff2'`, then `save(out)`. Bricolage only: first `fontTools.varLib.instancer.instantiateVariableFont(font, {'opsz': 14, 'wdth': 100})`.
If a face is ever added or its weights change, update the `weight` entries in the declaring file listed above; every declared weight must point at the same variable file.

## Not covered here

- Nothing in the app imports `next/font/google` any more.
- The static pages `public/*-funnel.html` and `src/components/church/site/churchTheme.ts` link Google Fonts at runtime in the browser; they do not affect `next build`.
