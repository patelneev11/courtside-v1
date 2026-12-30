// From the pending @courtside/ui `hud` and `glass` tokens. Night glass follows the newer Aesthetics Direction.
export const hud = {
  day: { trackingPrimary: "#C85A32", trackingAccent: "#1B4332", swingArc: "#F5BC79", calloutBg: "#172C22",
    calloutText: "#F9F9F7", calloutBorder: "#A5BDAB", scrubberTrack: "#EFECE6", scrubberFill: "#C85A32" },
  night: { trackingPrimary: "#E06D44", trackingAccent: "#81C69A", swingArc: "#F5BC79", calloutBg: "#111315",
    calloutText: "#F4F4F2", calloutBorder: "#79877E", scrubberTrack: "#1A1F1E", scrubberFill: "#E06D44" },
} as const;

export const glass = {
  day: { surface: "rgba(249, 249, 247, 0.92)", opaqueSurface: "#F9F9F7", border: "rgba(27, 67, 50, 0.19)",
    highlight: "rgba(255, 255, 255, 0.55)", backdropBlur: 8 },
  night: { surface: "rgba(26, 31, 30, 0.72)", opaqueSurface: "#1A1F1E", border: "rgba(244, 244, 242, 0.08)",
    highlight: "rgba(244, 244, 242, 0.26)", backdropBlur: 16 },
} as const;
