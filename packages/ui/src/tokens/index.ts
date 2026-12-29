export { iconNames } from "./icons.js";
export type { IconName } from "./icons.js";

export const hud = {
  day: {
    trackingPrimary: "#C85A32",
    trackingAccent: "#1B4332",
    swingArc: "#F5BC79",
    calloutBg: "#172C22",
    calloutText: "#F9F9F7",
    calloutBorder: "#A5BDAB",
    scrubberTrack: "#EFECE6",
    scrubberFill: "#C85A32",
  },
  night: {
    trackingPrimary: "#E06D44",
    trackingAccent: "#81C69A",
    swingArc: "#F5BC79",
    calloutBg: "#111315",
    calloutText: "#F4F4F2",
    calloutBorder: "#79877E",
    scrubberTrack: "#1A1F1E",
    scrubberFill: "#E06D44",
  },
} as const;

export const glass = {
  day: {
    surface: "rgba(249, 249, 247, 0.92)",
    opaqueSurface: "#F9F9F7",
    border: "rgba(27, 67, 50, 0.19)",
    highlight: "rgba(255, 255, 255, 0.55)",
    backdropBlur: 8,
  },
  night: {
    surface: "rgba(26, 31, 30, 0.91)",
    opaqueSurface: "#1A1F1E",
    border: "rgba(244, 244, 242, 0.16)",
    highlight: "rgba(244, 244, 242, 0.26)",
    backdropBlur: 12,
  },
} as const;

export const palette = {
  day: {
    background: "#F9F9F7",
    surface: "#EFECE6",
    primary: "#C85A32",
    accent: "#1B4332",
    text: "#1A1A1A",
    textSecondary: "#4B5563",
    border: "#66736A",
    error: "#B91C1C",
    onPrimary: "#000000",
    onAccent: "#F9F9F7",
    hud: hud.day,
    glass: glass.day,
  },
  night: {
    background: "#111315",
    surface: "#1A1F1E",
    primary: "#E06D44",
    accent: "#245943",
    text: "#F4F4F2",
    textSecondary: "#9CA3AF",
    border: "#79877E",
    error: "#F87171",
    onPrimary: "#111315",
    onAccent: "#F4F4F2",
    hud: hud.night,
    glass: glass.night,
  },
} as const;

export const fonts = {
  sans: ["Inter", "Plus Jakarta Sans", "-apple-system", "BlinkMacSystemFont", "SF Pro", "sans-serif"],
  mono: ["JetBrains Mono", "ui-monospace", "monospace"],
  serif: ["Georgia", "Iowan Old Style", "Times New Roman", "serif"],
} as const;

export const typeScale = {
  hero: { fontSize: 56, lineHeight: 60, fontWeight: "800", letterSpacing: -1.68 },
  display: { fontSize: 40, lineHeight: 44, fontWeight: "800", letterSpacing: -1.0 },
  heading: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.56 },
  subheading: { fontSize: 20, lineHeight: 28, fontWeight: "600" },
  kicker: { fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 1.2 },
  body: { fontSize: 16, lineHeight: 24, fontWeight: "400" },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
  metric: { fontSize: 20, lineHeight: 28, fontWeight: "600" },
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radii = { control: 8, card: 16, pill: 999 } as const;
export const minTouchTarget = 44;
export const maxWidth = { content: 480 } as const;

export const motion = {
  duration: { instant: 80, fast: 150, normal: 240, slow: 380, expressive: 520 },
  easing: {
    standard: "cubic-bezier(0.2, 0, 0, 1)",
    emphasize: "cubic-bezier(0.16, 1, 0.3, 1)",
    exit: "cubic-bezier(0.4, 0, 1, 1)",
    spring: "cubic-bezier(0.34, 1.56, 0.64, 1)",
  },
  spring: { snappy: { stiffness: 420, damping: 32, mass: 1 }, gentle: { stiffness: 260, damping: 26, mass: 1 } },
  reducedMotion: { duration: 0, easing: "linear" },
} as const;

export type ThemeMode = "light" | "dark";
export type Theme = (typeof palette)[keyof typeof palette];

export function getTheme(mode: ThemeMode): Theme {
  return mode === "light" ? palette.day : palette.night;
}

export function toCssVariables(mode: ThemeMode): Record<`--${string}`, string> {
  const { hud: hudColors, glass: { backdropBlur, ...glassColors }, ...themeColors } = getTheme(mode);
  const colorVariables = (prefix: string, tokens: Record<string, string>) => Object.entries(tokens).map(([name, hex]) => [
    `--cs-${prefix}-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    hex,
  ]);
  const sizes = [
    ...Object.entries(spacing).map(([name, value]) => [`--cs-space-${name}`, `${value}px`]),
    ...Object.entries(radii).map(([name, value]) => [`--cs-radius-${name}`, `${value}px`]),
    ["--cs-touch-target", `${minTouchTarget}px`],
    ["--cs-max-width-content", `${maxWidth.content}px`],
  ];
  const families = Object.entries(fonts).map(([name, family]) => [
    `--cs-font-${name}`,
    family.map((font) => font.includes(" ") ? `"${font}"` : font).join(", "),
  ]);
  const animations = [
    ...Object.entries(motion.duration).map(([name, value]) => [`--cs-duration-${name}`, `${value}ms`]),
    ...Object.entries(motion.easing).map(([name, value]) => [`--cs-easing-${name}`, value]),
  ];
  return Object.fromEntries([
    ...colorVariables("color", themeColors),
    ...colorVariables("hud", hudColors),
    ...colorVariables("glass", glassColors),
    ["--cs-glass-backdrop-blur", `${backdropBlur}px`],
    ...sizes, ...families, ...animations,
  ]);
}
