import { Platform, type TextStyle, type ViewStyle } from "react-native";
import type { ThemeMode } from "@courtside/ui/tokens";

/** Colors from the founder's marketing page and player app, which go beyond the shared tokens. */
export function brandColors(mode: ThemeMode) {
  return mode === "light" ? {
    bg: "#F9F9F7", surface: "#EFECE6", clay: "#C85A32", pine: "#1B4332", ink: "#1A1A1A", sub: "#4B5563", border: "#66736A",
    onClay: "#000000", onPine: "#F9F9F7", punch: "#A13D1A", line: "#D9D7D0", wash: "#FBF6EB", studio: "#142C24", studioLine: "#8B9F8D",
  } : {
    bg: "#111315", surface: "#1A1F1E", clay: "#E06D44", pine: "#245943", ink: "#F4F4F2", sub: "#9CA3AF", border: "#79877E",
    onClay: "#111315", onPine: "#F4F4F2", punch: "#E78563", line: "#3F4945", wash: "#231D1A", studio: "#13241E", studioLine: "#859D91",
  };
}

export const fixed = { chalk: "#F9F9F7", cream: "#DFE9DF", lime: "#DFEDB2", night: "#172C22", deepLime: "#1B3627" } as const;

export const hudColors = {
  bg: "#0A1512", panel: "#0D1D18", text: "#E6F5E0", muted: "#8FB59E", line: "#1F3B31", lime: "#DFEDB2", accent: "#FF9B6D",
} as const;

const families = { 400: "Inter", 600: "Inter_600SemiBold", 700: "Inter_700Bold", 800: "Inter_800ExtraBold" } as const;

export function inter(weight: keyof typeof families = 400): TextStyle {
  return { fontFamily: families[weight] };
}

export const mono: TextStyle = { fontFamily: "JetBrains Mono", fontVariant: ["tabular-nums"] };
export const serif: TextStyle = { fontFamily: Platform.select({ android: "serif", ios: "Georgia", default: "Georgia, 'Times New Roman', serif" }), fontWeight: "700" };

const background = (css: string) => (Platform.OS === "web" ? { backgroundImage: css } : { experimental_backgroundImage: css }) as ViewStyle;

/** RGB triplets of the founder page's pine and clay, for translucent washes. */
export const tints = { light: { pine: "27, 67, 50", clay: "200, 90, 50" }, dark: { pine: "36, 89, 67", clay: "224, 109, 68" } } as const;
const rgba = (rgb: string, alpha: number) => `rgba(${rgb}, ${alpha})`;

export function heroWash(mode: ThemeMode) {
  const { pine, clay } = tints[mode];
  const [top, low, stop] = mode === "light" ? [0.14, 0.12, "58%"] : [0.31, 0.15, "62%"];
  return background(`radial-gradient(ellipse at 86% 12%, ${rgba(pine, top as number)}, ${rgba(pine, 0)} ${stop}), `
    + `radial-gradient(ellipse at 19% 72%, ${rgba(clay, low as number)}, ${rgba(clay, 0)} 57%)`);
}

export function clayWash(mode: ThemeMode) {
  const { clay } = tints[mode];
  return background(`radial-gradient(ellipse at 85% 0%, ${rgba(clay, 0.15)}, ${rgba(clay, 0)} 66%)`);
}

export function cardWash(mode: ThemeMode) {
  const { pine, clay } = tints[mode];
  return background(`linear-gradient(133deg, ${rgba(pine, 0.07)}, ${rgba(pine, 0)} 53%), `
    + `linear-gradient(310deg, ${rgba(clay, 0.08)}, ${rgba(clay, 0)} 48%)`);
}

/** The signed-in app's pine-to-clay wash behind its glass. */
export function appWash(mode: ThemeMode) {
  const { pine, clay } = tints[mode];
  const [top, bottom] = mode === "light" ? [0.12, 0.09] : [0.38, 0.16];
  return background(`linear-gradient(165deg, ${rgba(pine, top)} 0%, ${rgba(pine, 0)} 42%, ${rgba(clay, 0)} 62%, ${rgba(clay, bottom)} 100%)`);
}
