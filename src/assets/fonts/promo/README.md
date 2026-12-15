# Promo Studio font (Music promotional artwork)

One static **TTF** used only by the Promo Studio renderer (`src/lib/music/promo`). The renderer (satori, bundled in Next) reads TTF/OTF, not woff2 and not variable fonts.

The font is also embedded as base64 in `src/lib/music/promo/fontData.ts` (serverless functions do not reliably ship loose files); `scripts/tests/musicPromo.test.mjs` proves the embedded string decodes to exactly the file here.

## Source

| Family | Source | Licence |
|---|---|---|
| Montserrat ExtraBold | `fonts/ttf/Montserrat-ExtraBold.ttf` from the official Montserrat repository, https://github.com/JulietaUla/Montserrat (static instance, used unmodified) | SIL Open Font License 1.1, Copyright 2024 The Montserrat.Git Project Authors |

Licence text: `OFL-Montserrat.txt` (unchanged copy, downloaded from the same repository).

| File | Bytes | SHA-256 |
|---|---|---|
| `Montserrat-ExtraBold.ttf` | 455468 | `d3ac6a843d3ba6d5cafd44cf39e437055c8aed7e261010f595f57d3c7b3e2c1b` |

The OFL permits embedding and redistribution with the font; the licence and copyright notice stay with the file. The font is not modified, subset or renamed. Body text on the flyers uses Inter (already embedded for the certificate, also OFL).
