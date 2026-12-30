import { describe, expect, it } from "vitest";
import { fonts, getTheme, glass, hud, iconNames, maxWidth, minTouchTarget, motion, toCssVariables, typeScale } from "../tokens/index.js";

function luminance(hex: string): number {
  const linear = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground: string, background: string) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("design tokens", () => {
  it("keeps the exact Roland-Garros palette", () => {
    expect(getTheme("light")).toMatchObject({
      background: "#F9F9F7", surface: "#EFECE6", primary: "#C85A32", accent: "#1B4332", text: "#1A1A1A",
    });
    expect(getTheme("dark")).toMatchObject({
      background: "#111315", surface: "#1A1F1E", primary: "#E06D44", accent: "#245943",
      text: "#F4F4F2", textSecondary: "#9CA3AF",
    });
  });

  it("exposes the font stacks and CSS variables", () => {
    expect(fonts.sans).toEqual(["Inter", "Plus Jakarta Sans", "-apple-system", "BlinkMacSystemFont", "SF Pro", "sans-serif"]);
    expect(fonts.mono).toEqual(["JetBrains Mono", "ui-monospace", "monospace"]);
    expect(minTouchTarget).toBe(44);
    expect(toCssVariables("light")).toMatchObject({
      "--cs-color-background": "#F9F9F7",
      "--cs-color-on-primary": "#000000",
      "--cs-font-mono": '"JetBrains Mono", ui-monospace, monospace',
      "--cs-touch-target": "44px",
    });
    expect(toCssVariables("dark")["--cs-color-text-secondary"]).toBe("#9CA3AF");
  });

  it("defines the bold display scale and a dedicated serif stack", () => {
    expect(typeScale).toMatchObject({
      hero: { fontSize: 56, lineHeight: 60, fontWeight: "800", letterSpacing: -1.68 },
      display: { fontSize: 40, lineHeight: 44, fontWeight: "800", letterSpacing: -1 },
      heading: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.56 },
      kicker: { fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 1.2 },
    });
    expect(fonts.serif).toEqual(["Georgia", "Iowan Old Style", "Times New Roman", "serif"]);
    expect(toCssVariables("light")["--cs-font-serif"]).toBe('Georgia, "Iowan Old Style", "Times New Roman", serif');
  });

  it("exposes all icon names", () => {
    expect(iconNames).toEqual([
      "calendar", "clock", "mapPin", "search", "user", "users", "trophy", "court", "racquet", "tennisBall",
      "video", "sparkles", "check", "chevronRight", "chevronDown", "plus", "close", "bell", "settings", "arrowRight",
      "play", "pause", "flame", "upload", "heart", "barChart",
    ]);
  });

  it("defines durations, easing, springs and reduced motion", () => {
    expect(motion.duration).toEqual({ instant: 80, fast: 150, normal: 240, slow: 380, expressive: 520 });
    expect(motion.easing).toEqual({
      standard: "cubic-bezier(0.2, 0, 0, 1)", emphasize: "cubic-bezier(0.16, 1, 0.3, 1)",
      exit: "cubic-bezier(0.4, 0, 1, 1)", spring: "cubic-bezier(0.34, 1.56, 0.64, 1)",
    });
    expect(motion.spring).toEqual({ snappy: { stiffness: 420, damping: 32, mass: 1 }, gentle: { stiffness: 260, damping: 26, mass: 1 } });
    expect(motion.reducedMotion).toEqual({ duration: 0, easing: "linear" });
    for (const mode of ["light", "dark"] as const) {
      const vars = toCssVariables(mode);
      for (const [name, duration] of Object.entries(motion.duration)) expect(vars[`--cs-duration-${name}`]).toBe(`${duration}ms`);
      for (const [name, easing] of Object.entries(motion.easing)) expect(vars[`--cs-easing-${name}`]).toBe(easing);
    }
  });

  it.each(["light", "dark"] as const)("%s component color pairs meet WCAG AA", (mode) => {
    const theme = getTheme(mode);
    for (const background of [theme.background, theme.surface]) {
      expect(contrast(mode === "light" ? theme.accent : theme.text, background)).toBeGreaterThanOrEqual(4.5);
      for (const foreground of [theme.text, theme.textSecondary, theme.error]) {
        expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
      }
      for (const foreground of [theme.primary, theme.border]) {
        expect(contrast(foreground, background)).toBeGreaterThanOrEqual(3);
      }
    }
    expect(contrast(theme.onPrimary, theme.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.onAccent, theme.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["light", "dark"] as const)("%s exposes the responsive content width", (mode) => {
    expect(maxWidth.content).toBe(480);
    expect(toCssVariables(mode)["--cs-max-width-content"]).toBe("480px");
  });

  it.each(["light", "dark"] as const)("%s exposes accessible HUD colors in the theme and CSS", (mode) => {
    const colors = getTheme(mode).hud;
    expect(colors).toBe(mode === "light" ? hud.day : hud.night);
    expect(toCssVariables(mode)).toMatchObject({
      "--cs-hud-tracking-primary": colors.trackingPrimary,
      "--cs-hud-tracking-accent": colors.trackingAccent,
      "--cs-hud-swing-arc": colors.swingArc,
      "--cs-hud-callout-bg": colors.calloutBg,
      "--cs-hud-callout-text": colors.calloutText,
      "--cs-hud-callout-border": colors.calloutBorder,
      "--cs-hud-scrubber-track": colors.scrubberTrack,
      "--cs-hud-scrubber-fill": colors.scrubberFill,
    });
    expect(contrast(colors.calloutText, colors.calloutBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.calloutBorder, colors.calloutBg)).toBeGreaterThanOrEqual(3);
    expect(contrast(colors.scrubberFill, colors.scrubberTrack)).toBeGreaterThanOrEqual(3);
  });

  it("exposes the exact dark-mode glass tokens and CSS variables", () => {
    expect(glass.night).toEqual({
      surface: "rgba(26, 31, 30, 0.72)",
      opaqueSurface: "#1A1F1E",
      border: "rgba(244, 244, 242, 0.08)",
      highlight: "rgba(244, 244, 242, 0.26)",
      backdropBlur: 16,
    });
    expect(toCssVariables("dark")).toMatchObject({
      "--cs-glass-surface": "rgba(26, 31, 30, 0.72)",
      "--cs-glass-border": "rgba(244, 244, 242, 0.08)",
      "--cs-glass-backdrop-blur": "16px",
    });
  });

  it.each(["light", "dark"] as const)("%s glass preserves text and focus contrast over supported backdrops", (mode) => {
    const theme = getTheme(mode);
    const surface = theme.glass;
    expect(surface).toBe(mode === "light" ? glass.day : glass.night);
    expect(toCssVariables(mode)).toMatchObject({
      "--cs-glass-surface": surface.surface,
      "--cs-glass-opaque-surface": surface.opaqueSurface,
      "--cs-glass-border": surface.border,
      "--cs-glass-highlight": surface.highlight,
      "--cs-glass-backdrop-blur": `${surface.backdropBlur}px`,
    });
    const [red, green, blue, opacity] = surface.surface.slice(5, -1).split(", ").map(Number);
    const composite = (backdrop: number[]) => "#" + [red, green, blue].map((channel, index) =>
      Math.round(channel * opacity + backdrop[index] * (1 - opacity)).toString(16).padStart(2, "0"),
    ).join("");
    const brightestBackdrop = mode === "light" ? [255, 255, 255] : [1, 3, 5].map((offset) =>
      parseInt(theme.surface.slice(offset, offset + 2), 16),
    );
    for (const background of [composite([0, 0, 0]), composite(brightestBackdrop), surface.opaqueSurface]) {
      expect(contrast(theme.text, background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme.textSecondary, background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme.border, background)).toBeGreaterThanOrEqual(3);
    }
  });
});
