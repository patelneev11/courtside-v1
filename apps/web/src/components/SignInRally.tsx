"use client";

import Image from "next/image";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import styles from "./sign-in.module.css";

const query = "(prefers-reduced-motion: reduce)";
const rally = { video: "/videos/tennis-rally.mp4", poster: "/videos/tennis-rally.webp" };
const subscribe = (change: () => void) => {
  const preference = window.matchMedia?.(query);
  preference?.addEventListener("change", change);
  return () => preference?.removeEventListener("change", change);
};
const reducedMotion = () => window.matchMedia?.(query).matches ?? false;

export function SignInRally({ children }: { children: ReactNode }) {
  const reduced = useSyncExternalStore(subscribe, reducedMotion, () => true);
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);

  return <>
    <div className={styles.hero} aria-hidden="true" data-rally-panel>
      {reduced || paused || failed
        ? <Image className={styles.poster} src={rally.poster} fill unoptimized alt="" />
        : <video src={rally.video} poster={rally.poster} muted autoPlay loop playsInline onError={() => setFailed(true)} />}
    </div>
    <main><div className={styles.panel}>
      {children}
      {!reduced && !failed && <button type="button" className={styles["rally-control"]} onClick={() => setPaused(!paused)}>
        {paused ? "Play rally video" : "Pause rally video"}
      </button>}
    </div></main>
  </>;
}
