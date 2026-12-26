"use client";

import { Badge, Button, Card, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { api, type Page } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { ErrorAlert } from "./Screen";

export function useResource<T>(load: () => Promise<T>, key: string | null) {
  const [revision, setRevision] = useState(0);
  const [value, setValue] = useState<{ key: string; revision: number; data: T | undefined; error: unknown }>();
  const fetchLatest = useEffectEvent(load);
  useEffect(() => {
    if (key === null) return;
    let active = true;
    fetchLatest().then(
      (data) => { if (active) setValue({ key, revision, data, error: undefined }); },
      (error: unknown) => { if (active) setValue({ key, revision, data: undefined, error }); },
    );
    return () => { active = false; };
  }, [key, revision]);
  const current = value?.key === key && value.revision === revision ? value : undefined;
  return { data: current?.data, error: current?.error, loading: key !== null && !current, retry: () => setRevision((n) => n + 1) };
}

export async function collect<T>(fetchPage: (cursor?: string) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await fetchPage(cursor);
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("Repeated cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return items;
}

export function optionalProfile<T>(load: () => Promise<T>): Promise<T | null> {
  return load().catch((error: unknown) => {
    if (error instanceof AuthError && error.code === "PROFILE_NOT_FOUND") return null;
    throw error;
  });
}

export function Feedback({ loading, error, status }: { loading?: string; error?: string; status?: string }) {
  return <><div role="status" className="cs-status">{loading ?? status}</div><ErrorAlert message={error} /></>;
}

export function StepTitle({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [children]);
  return <h2 className="cs-step-title" tabIndex={-1} ref={heading}>{children}</h2>;
}

export function ResourceNotice({ resource, loading, error, status }: {
  resource: { loading: boolean; error: unknown; retry: () => void }; loading: string; error: string; status?: string;
}) {
  return <>
    <Feedback loading={resource.loading ? loading : undefined} error={resource.error ? error : undefined} status={status} />
    {!!resource.error && <div><Button variant="secondary" onPress={resource.retry}>Retry</Button></div>}
  </>;
}

export function Panel({ children }: { children: ReactNode }) {
  return <Card><div className="cs-stack">{children}</div></Card>;
}

export function SelectField({ label, name, value, defaultValue, onChange, options, error }: {
  label: string; name?: string; value?: string; defaultValue?: string; onChange?: (value: string) => void;
  options: readonly (string | readonly [string, string])[]; error?: string;
}) {
  const id = useId();
  return <div className="cs-field"><label htmlFor={id}>{label}</label><select id={id} name={name} value={value} defaultValue={defaultValue}
    aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} onChange={(event) => onChange?.(event.target.value)}>
    {options.map((option) => {
      const [key, text] = typeof option === "string" ? [option, option] : option;
      return <option key={key} value={key}>{text}</option>;
    })}
  </select>{error && <span id={`${id}-error`} className="cs-field-error">{error}</span>}</div>;
}

export function Confirm({ title, children, confirm, busy, locked, onConfirm, onClose, busyLabel = "Cancelling" }: {
  title: string; children: ReactNode; confirm: string; busy?: boolean; locked?: boolean; onConfirm: () => void; onClose: () => void; busyLabel?: string;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    node.showModal();
    node.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { node.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    if (!busy && !dialog.current?.contains(document.activeElement)) dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [busy]);
  return <dialog ref={dialog} aria-labelledby={id} className="cs-dialog" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="cs-stack">
      <h2 id={id}>{title}</h2>
      {children}
      <div className="cs-row cs-cta">
        <Button variant="secondary" disabled={busy || locked} onPress={onClose}>{title === "Cancel this booking?" ? "Keep booking" : "Go back"}</Button>
        <Button loading={busy} disabled={locked} onPress={onConfirm}>{busy ? busyLabel : confirm}</Button>
      </div>
    </div>
  </dialog>;
}

export function Locked({ name, plan = "Grand Slam", message = "Grand Slam members can book this now." }: {
  name: string; plan?: string | null; message?: string;
}) {
  return <div role="group" aria-label={`${name}, locked${plan ? `, ${plan} priority` : ""}`} className="cs-stack">
    {plan && <div><Badge variant="accent">{plan}</Badge></div>}
    <Text>{message}</Text>
    <div className="cs-cta"><Link className="cs-link cs-action" href="/profile#membership">View current plan</Link></div>
  </div>;
}

export function money(amountMinor: number, currency = "USD") {
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
  const { maximumFractionDigits = 2 } = formatter.resolvedOptions();
  return formatter.format(amountMinor / 10 ** maximumFractionDigits);
}
export const day = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone }).format(new Date(iso));
export const time = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone }).format(new Date(iso));
export const localDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
export function futureWindow(days = 14) {
  const start = new Date();
  const end = new Date(start);
  end.setDate(end.getDate() + days);
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}
export const planName = (tier: string) => ({ qualis: "Qualis", masters: "Masters", grand_slam: "Grand Slam", starter_coach: "Starter Coach", tour_pro_coach: "Tour Pro Coach" }[tier] ?? tier);
export const readTier = () => api.entitlements().then((result) => result.playerMembership?.tier);
