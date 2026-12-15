// The colour themes of the Promo Studio. A theme only recolours the flyer: every category keeps its own reference composition whatever theme is chosen. Pure data.
//   bg / ink / sub    page background, headline text, secondary text
//   plate / plateInk  the solid bars and banners (and the text on them)
//   accent            small details (the "Available Now" tab, rings, dividers)
//   device            the phone / disc / record body
//   stageFrom / stageTo / glow   the dark cinematic stage used by Now Playing (every theme has a deep version of its own hue)
export type PromoTheme =
  | "ringo_indigo" | "midnight_black" | "royal_purple" | "electric_blue" | "emerald_green" | "sunset_orange"
  | "burgundy" | "rose_pink" | "champagne_gold" | "silver" | "warm_cream" | "monochrome";

export type ThemeLook = { bg: string; ink: string; sub: string; plate: string; plateInk: string; accent: string; device: string; stageFrom: string; stageTo: string; glow: string };

export const PROMO_THEMES: readonly PromoTheme[] = [
  "ringo_indigo", "midnight_black", "royal_purple", "electric_blue", "emerald_green", "sunset_orange",
  "burgundy", "rose_pink", "champagne_gold", "silver", "warm_cream", "monochrome",
];

export const THEME_LOOKS: Record<PromoTheme, ThemeLook> = {
  ringo_indigo: { bg: "#4338CA", ink: "#FFFFFF", sub: "#DCDAFF", plate: "#FFFFFF", plateInk: "#2B2790", accent: "#A5A0FF", device: "#14122E", stageFrom: "#2A2590", stageTo: "#0B0A24", glow: "#6C63FF" },
  midnight_black: { bg: "#0E0E12", ink: "#FFFFFF", sub: "#C4C4CE", plate: "#FFFFFF", plateInk: "#0E0E12", accent: "#E5C06A", device: "#2A2A33", stageFrom: "#1C1C24", stageTo: "#050507", glow: "#8A8AA0" },
  royal_purple: { bg: "#5B21B6", ink: "#FFFFFF", sub: "#E6D9FF", plate: "#FFFFFF", plateInk: "#3B0F82", accent: "#F0ABFC", device: "#1E0B3F", stageFrom: "#3B1486", stageTo: "#12062C", glow: "#A855F7" },
  electric_blue: { bg: "#0847C9", ink: "#FFFFFF", sub: "#DCE8FF", plate: "#FFFFFF", plateInk: "#063FA8", accent: "#7DD3FC", device: "#06143A", stageFrom: "#0A2F8F", stageTo: "#030E2B", glow: "#38BDF8" },
  emerald_green: { bg: "#036346", ink: "#FFFFFF", sub: "#D5F7EA", plate: "#FFFFFF", plateInk: "#064E3B", accent: "#6EE7B7", device: "#052E22", stageFrom: "#066B4D", stageTo: "#021F17", glow: "#34D399" },
  sunset_orange: { bg: "#F97316", ink: "#0A0502", sub: "#2E1A0A", plate: "#0A0502", plateInk: "#FFE9D5", accent: "#7C2D12", device: "#1C1008", stageFrom: "#8A3410", stageTo: "#1F0A02", glow: "#FB923C" },
  burgundy: { bg: "#7F1D3A", ink: "#FFFFFF", sub: "#F8DCE3", plate: "#FFFFFF", plateInk: "#5A0F26", accent: "#F4A6B8", device: "#2A0813", stageFrom: "#6A1630", stageTo: "#1D0510", glow: "#E11D48" },
  rose_pink: { bg: "#F7B7C8", ink: "#4A1527", sub: "#6E2540", plate: "#4A1527", plateInk: "#FFE4EC", accent: "#BE185D", device: "#2A0D18", stageFrom: "#9D174D", stageTo: "#2E0618", glow: "#F472B6" },
  champagne_gold: { bg: "#FCD27E", ink: "#1F1B2E", sub: "#4F3F14", plate: "#1F1B2E", plateInk: "#FCE9B8", accent: "#8A5A00", device: "#1F1B2E", stageFrom: "#7A5A12", stageTo: "#1C1406", glow: "#F5B83D" },
  silver: { bg: "#D5D8DE", ink: "#14161C", sub: "#434856", plate: "#14161C", plateInk: "#F1F2F5", accent: "#5B6475", device: "#1A1D24", stageFrom: "#4B505C", stageTo: "#101217", glow: "#C9CED8" },
  warm_cream: { bg: "#F6F2EA", ink: "#17151F", sub: "#53515F", plate: "#17151F", plateInk: "#F6F2EA", accent: "#4F46E5", device: "#17151F", stageFrom: "#3A3550", stageTo: "#12101C", glow: "#E9D9B0" },
  monochrome: { bg: "#FFFFFF", ink: "#000000", sub: "#454545", plate: "#000000", plateInk: "#FFFFFF", accent: "#000000", device: "#111111", stageFrom: "#2A2A2A", stageTo: "#000000", glow: "#FFFFFF" },
};

/** The previous two styles keep working in links already shared. */
const LEGACY: Record<string, PromoTheme> = { paper: "warm_cream", indigo: "ringo_indigo" };

export const normalizeTheme = (v: unknown, fallback: PromoTheme = "warm_cream"): PromoTheme => {
  const s = String(v ?? "");
  if ((PROMO_THEMES as readonly string[]).includes(s)) return s as PromoTheme;
  return LEGACY[s] ?? fallback;
};

const luminance = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
/** WCAG contrast ratio between two #RRGGBB colours. */
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
