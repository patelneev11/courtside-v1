"use client";

import { ThemeProvider } from "@courtside/ui/web";
import { useSyncExternalStore, type ReactNode } from "react";

const query = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function Providers({ children }: { children: ReactNode }) {
  const mode = useSyncExternalStore(
    subscribe,
    () => (window.matchMedia(query).matches ? "dark" : "light"),
    () => null,
  );
  // Rendering only once the mode is known avoids a light flash and a pre-hydration native submit.
  return mode && <ThemeProvider mode={mode}>{children}</ThemeProvider>;
}
