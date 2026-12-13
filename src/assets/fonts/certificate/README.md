# Certificate fonts (Artist Appreciation Certificate)

Static, subsetted **TTF** instances used only by the certificate renderer (`src/lib/music/certificate`). The renderer (satori, bundled in Next) reads TTF/OTF, not woff2 and not variable fonts, so these are separate from the site's `next/font/local` files in the sibling folders.

They are also embedded as base64 in `src/lib/music/certificate/fontData.ts` (serverless functions do not reliably ship loose files); `scripts/tests/musicCertificate.test.mjs` proves each embedded string decodes to exactly the file here.

## Source (official, integrity-checked)

Both families come from the official `google/fonts` repository at commit `97b86ff6f36da243cc5de16185f9e82eebec2970`; each source file's git blob SHA-1 was recomputed and matched GitHub's contents API before use.

| Family | Source file | Source SHA-256 | Licence |
|---|---|---|---|
| Cormorant Garamond | `ofl/cormorantgaramond/CormorantGaramond[wght].ttf` | `b20b7d9626dd956b2c5e558692ad328b1f19e3275e2782db4fa07670d83f35e0` | SIL OFL 1.1, Copyright 2015 the Cormorant Project Authors, no Reserved Font Name |
| Inter | `ofl/inter/Inter[opsz,wght].ttf` | `29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031` | SIL OFL 1.1, Copyright 2020 The Inter Project Authors, no Reserved Font Name |

Licence texts: `OFL-CormorantGaramond.txt`, `OFL-Inter.txt` (unchanged copies). With no Reserved Font Name declared, instancing and subsetting are permitted by the OFL; the copyright and licence records stay in the files' name tables.

## Files in this folder

| File | Bytes | SHA-256 | Made from |
|---|---|---|---|
| `CormorantGaramond-SemiBold.ttf` | 134348 | `2e1e8e232b7d573de4764defceefd1ad9dc0a66c65efeaf101b3b8be5eee1d2e` | Cormorant Garamond, `wght` = 600 |
| `Inter-Regular.ttf` | 90696 | `0219bd205cf3e9432971054405b350c03a63683b0e3b7ab1666f40cc10a081ca` | Inter, `opsz` = 14, `wght` = 400 |
| `Inter-SemiBold.ttf` | 91192 | `616cefb134548c5faced9d0be17060d6d520e3f749362fc0ab9c371abdc1bfc0` | Inter, `opsz` = 14, `wght` = 600 |

## What was changed from the sources

- Variable axes pinned to one weight (and Inter's optical size to 14, as on the rest of the site) with fontTools `instancer`.
- Subset to what a certificate can draw: Basic Latin, Latin-1, Latin Extended-A/B, IPA Extensions (the letters used in African orthographies such as ɓ ɔ ɗ ɛ ŋ), a few modifier letters, the Latin Extended Additional block (Vietnamese and others) and common punctuation. Cormorant Garamond has the headline letters; Inter is given to the renderer as the glyph fallback for the rest (for example ɓ ɔ ɗ ɛ), and `src/lib/music/certificate/name.ts` limits every drawn string to the code points the two fonts really contain (measured from these files; a test re-checks it), so nothing can render as empty boxes and the renderer never has to fetch a glyph from the network.
- OpenType features kept: `kern`, `liga`, `locl`, `mark`, `mkmk`, `ccmp`. Hinting removed.

