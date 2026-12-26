import { describe, expect, it } from "vitest";
import { fonts, getTheme, maxWidth, minTouchTarget, toCssVariables } from "../tokens/index.js";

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

  it.each(["light", "dark"] as const)("%s component color pairs meet WCAG AA", (mode) => {
    const theme = getTheme(mode);
    for (const background of [theme.background, theme.surface]) {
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
});
