"use client";

import { Button } from "@courtside/ui/web";
import Script from "next/script";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Feedback } from "./Phase2";

type PaymentElement = {
  mount: (node: HTMLElement) => void;
  on: (event: "ready" | "loaderror", handler: () => void) => void;
  destroy: () => void;
};
type Elements = { create: (type: "payment") => PaymentElement };
type Stripe = {
  elements: (options: { clientSecret: string; appearance: { variables: Record<string, string> } }) => Elements;
  confirmPayment: (options: { elements: Elements; confirmParams: { return_url: string }; redirect: "if_required" }) => Promise<{ error?: { type?: string } }>;
};
type StripeWindow = Window & { Stripe?: (key: string) => Stripe };

export function StripeCheckout({ clientSecret, bookingId, returnTo, total, disabled, onStart, onValidationError, onSettled }: {
  clientSecret: string; total: string; disabled: boolean;
  onStart: () => boolean; onValidationError: () => void; onSettled: (uncertain: boolean) => void;
} & ({ bookingId: string; returnTo?: never } | { returnTo: string; bookingId?: never })) {
  const key = process.env.NEXT_PUBLIC_STRIPE_TEST_PUBLISHABLE_KEY;
  const host = useRef<HTMLDivElement>(null);
  const connected = useRef<{ stripe: Stripe; elements: Elements } | null>(null);
  const [scriptReady, setScriptReady] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const factory = (window as StripeWindow).Stripe;
    if (!scriptReady || !factory || !key?.startsWith("pk_test_") || !host.current) return;
    const root = getComputedStyle(document.documentElement);
    const stripe = factory(key);
    const elements = stripe.elements({
      clientSecret,
      appearance: { variables: {
        colorPrimary: root.getPropertyValue("--cs-color-primary").trim(),
        colorBackground: root.getPropertyValue("--cs-color-background").trim(),
        colorText: root.getPropertyValue("--cs-color-text").trim(),
        colorDanger: root.getPropertyValue("--cs-color-error").trim(),
        fontFamily: root.getPropertyValue("--cs-font-sans").trim(),
        borderRadius: root.getPropertyValue("--cs-radius-control").trim(),
      } },
    });
    connected.current = { stripe, elements };
    const element = elements.create("payment");
    element.on("ready", () => setReady(true));
    element.on("loaderror", () => setError("Stripe couldn’t load the payment form. Reload to try again."));
    element.mount(host.current);
    return () => { connected.current = null; element.destroy(); };
  }, [clientSecret, key, scriptReady]);

  async function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const connection = connected.current;
    if (!connection || busy || disabled || !ready || !onStart()) return;
    setBusy(true);
    setError("");
    try {
      const url = new URL(returnTo ?? "/bookings", location.origin);
      if (bookingId) url.searchParams.set("booking", bookingId);
      const result = await connection.stripe.confirmPayment({
        elements: connection.elements, confirmParams: { return_url: url.href }, redirect: "if_required",
      });
      if (result.error?.type === "validation_error") {
        onValidationError();
        setError("Check your payment details and try again.");
      } else {
        onSettled(!!result.error);
      }
    } catch {
      onSettled(true);
    } finally {
      setBusy(false);
    }
  }

  if (!key?.startsWith("pk_test_")) return <Feedback error="Sandbox Stripe checkout isn’t configured. No payment was taken." />;
  return <form className="cs-stack" aria-label="Stripe test checkout" onSubmit={pay}>
    <Script src="https://js.stripe.com/clover/stripe.js" onReady={() => setScriptReady(true)} onError={() => setError("We couldn’t load Stripe. Reload to try again.")} />
    <div ref={host} />
    <Feedback loading={busy ? "Processing payment" : !ready && !error ? "Loading secure payment form…" : undefined} error={error} />
    <div className="cs-cta"><Button type="submit" disabled={disabled || !ready} loading={busy}>Pay {total}</Button></div>
  </form>;
}
