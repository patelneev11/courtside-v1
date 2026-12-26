"use client";

import { Button, Tabs } from "@courtside/ui/web";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AuthError } from "@/lib/auth";
import { isAmbiguous } from "@/lib/bookingAttempts";
import { Feedback } from "./Phase2";

export function PlayTabs({ label, tabs, value, onChange, idPrefix }: {
  label: string; tabs: { id: string; label: string; content: ReactNode }[]; value: string; onChange: (id: string) => void; idPrefix?: string;
}) {
  const generatedId = useId();
  const id = idPrefix ?? generatedId;
  const [visited, setVisited] = useState([value]);
  return <>
    <Tabs idPrefix={id} items={tabs} value={value} accessibilityLabel={label} onChange={(next) => {
      setVisited((previous) => previous.includes(next) ? previous : [...previous, next]);
      onChange(next);
    }} />
    {tabs.map((tab) => <section key={tab.id} id={`${id}-panel-${tab.id}`} role="tabpanel"
      aria-labelledby={`${id}-tab-${tab.id}`} tabIndex={0} hidden={tab.id !== value}>
      {(tab.id === value || visited.includes(tab.id)) && <div className="cs-stack">{tab.content}</div>}
    </section>)}
  </>;
}

export function PlayNotice({ resource, loading, error, status }: {
  resource: { loading: boolean; error: unknown; retry: () => void }; loading: string; error: string; status?: string;
}) {
  return <>
    <Feedback loading={resource.loading ? loading : undefined} error={resource.error ? error : undefined} status={status} />
    {!!resource.error && <div className="cs-cta"><Button variant="secondary" onPress={resource.retry}>Try again</Button></div>}
  </>;
}

export function PlayTable({ label, headers, rows }: { label: string; headers: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return <table className="cs-play-table" aria-label={label} role="table">
    <thead role="rowgroup"><tr role="row">{headers.map((heading) => <th key={heading} scope="col" role="columnheader">{heading}</th>)}</tr></thead>
    <tbody role="rowgroup">{rows.map(({ key, cells }) => <tr key={key} role="row">{cells.map((cell, index) =>
      <td key={headers[index]} role="cell"><span className="cs-play-cell-label" aria-hidden="true">{headers[index]}</span>{cell}</td>)}</tr>)}</tbody>
  </table>;
}

// Moves focus to the closest surviving region when an action unmounts or disables the focused control.
export function useKeepFocus<T extends HTMLElement>() {
  const root = useRef<T>(null);
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    let last: HTMLElement | null = null;
    let fallback: HTMLElement | null = null;
    let regions: HTMLElement[] = [];
    const usable = (element: HTMLElement) => element.isConnected && !element.matches(":disabled") && !element.closest("[hidden]");
    function track(event: Event) {
      const target = event.target as HTMLElement;
      if (target === fallback) return;
      fallback = null;
      last = node!.contains(target) ? target : null;
      regions = [];
      for (let parent = last?.parentElement; parent && node!.contains(parent); parent = parent.parentElement) {
        if (parent.hasAttribute("tabindex")) regions.push(parent);
      }
    }
    function release(event: Event) {
      if (!node!.contains(event.target as Node)) last = fallback = null;
    }
    const observer = new MutationObserver(() => {
      const active = document.activeElement;
      if (!last || (active && active !== document.body && active !== last && active !== fallback)) return;
      if (usable(last)) {
        if (active !== last) last.focus();
        fallback = null;
      } else if (!fallback || active !== fallback) {
        fallback = regions.find(usable) ?? node;
        fallback.focus();
      }
    });
    document.addEventListener("focusin", track);
    document.addEventListener("pointerdown", release);
    observer.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", track);
      document.removeEventListener("pointerdown", release);
    };
  }, []);
  return root;
}

export const errorCode = (error: unknown) => error instanceof AuthError ? error.code : "";
export const competitionRefused = (code: string) => code === "AGE_INELIGIBLE" || code === "MINOR_COMPETITION_RESTRICTED";

export function usePlayWrite() {
  const inFlight = useRef(false);
  const keys = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  async function run<T>(target: string, write: (key: () => string) => Promise<T>): Promise<T | undefined> {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    let submitted = false;
    try {
      const next = await write(() => {
        const key = keys.current.get(target) ?? crypto.randomUUID();
        keys.current.set(target, key);
        submitted = true;
        return key;
      });
      keys.current.delete(target);
      return next;
    } catch (error) {
      if (submitted && !isAmbiguous(error)) keys.current.delete(target);
      throw error;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}
