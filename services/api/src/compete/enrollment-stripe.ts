import { assertTestModeKey, createStripeTestStub } from "@courtside/integrations";
import type { EnrollmentPayment, SandboxEnrollmentPayments } from "./domain.js";

type StripeIntent = {
  id: string; status: string; client_secret?: string | null; livemode: boolean;
  last_payment_error?: { code?: string; type?: string } | null;
};

function paymentState(intent: StripeIntent): EnrollmentPayment {
  const empty = { paymentAction: null, failureReason: null, retryable: false };
  switch (intent.status) {
    case "succeeded": return { ...empty, paymentState: "succeeded" };
    case "processing": return { ...empty, paymentState: "processing" };
    case "canceled": return { ...empty, paymentState: "canceled" };
    case "requires_payment_method":
    case "requires_confirmation":
    case "requires_action":
      if (typeof intent.client_secret === "string" && intent.client_secret.startsWith(`${intent.id}_secret_`)) {
        const error = intent.status === "requires_payment_method" ? intent.last_payment_error : null;
        const failureReason = !error ? null : error.code === "expired_card" ? "card_expired"
          : error.type === "card_error" ? "payment_declined" : "provider_rejected";
        return { paymentState: "requires_action", paymentAction: { clientSecret: intent.client_secret },
          failureReason, retryable: failureReason !== null };
      }
  }
  throw new Error("Unexpected Stripe enrollment payment state.");
}

export function createStripeEnrollmentPayments(testKey: string, request = fetch): SandboxEnrollmentPayments {
  assertTestModeKey(testKey, "sk_test_", "stripe");
  async function intent(id?: string, update?: { enrollmentId: string; amount: number; currency: string }) {
    if (id !== undefined && !/^pi_[A-Za-z0-9]+$/.test(id)) throw new Error("Invalid Stripe payment ID.");
    const headers: Record<string, string> = { Authorization: `Bearer ${testKey}` };
    if (update) headers["Idempotency-Key"] = `courtside-enrollment:${update.enrollmentId}`;
    const response = await request(`https://api.stripe.com/v1/payment_intents${id ? `/${id}` : ""}`, {
      method: update ? "POST" : "GET", headers, redirect: "error", signal: AbortSignal.timeout(3000),
      body: update && new URLSearchParams({
        amount: String(update.amount), currency: update.currency.toLowerCase(), "payment_method_types[]": "card",
        "metadata[enrollment_id]": update.enrollmentId,
      }),
    });
    if (!response.ok) throw new Error("Stripe enrollment payment request failed.");
    const value = await response.json() as StripeIntent;
    if (value?.livemode !== false || !/^pi_[A-Za-z0-9]+$/.test(value.id) || (id && id !== value.id)) {
      throw new Error("Invalid Stripe enrollment payment response.");
    }
    return value;
  }
  return {
    async start(enrollmentId, currency, amount) {
      const value = await intent(undefined, { enrollmentId, amount, currency });
      return { ...paymentState(value), paymentIntentId: value.id };
    },
    async state(paymentIntentId) { return paymentState(await intent(paymentIntentId)); },
  };
}

function sandboxPaymentState(status: string, clientSecret?: string): EnrollmentPayment {
  const empty = { paymentAction: null, failureReason: null, retryable: false };
  switch (status) {
    case "succeeded": return { ...empty, paymentState: "succeeded" };
    case "canceled": return { ...empty, paymentState: "canceled" };
    case "requires_payment_method":
    case "requires_confirmation":
    case "requires_action":
      if (clientSecret) {
        return { paymentState: "requires_action", paymentAction: { clientSecret }, failureReason: null, retryable: false };
      }
  }
  throw new Error("Unexpected sandbox Stripe enrollment payment state.");
}

/** In-process test-mode Stripe stub for local sandbox paid league enrollments (zero live keys). */
export function createSandboxEnrollmentPayments(
  testKey = "sk_test_courtside_enrollment_sandbox",
): SandboxEnrollmentPayments {
  const stripe = createStripeTestStub(testKey);
  const intents = new Map<string, EnrollmentPayment>();
  return {
    async start(enrollmentId, currency, amount) {
      const intent = await stripe.createBookingPaymentIntent(
        {
          amountMinor: amount,
          currency,
          bookingId: enrollmentId,
          customerId: `cus_sandbox_${enrollmentId.replaceAll("-", "")}`,
          paymentMethodId: "pm_fixture",
        },
        `courtside-enrollment:${enrollmentId}`,
      );
      const settled = intent.status === "requires_capture"
        ? await stripe.capturePaymentIntent(intent.id, `courtside-enrollment-capture:${enrollmentId}`)
        : intent;
      const state = sandboxPaymentState(settled.status, settled.client_secret ?? undefined);
      intents.set(settled.id, state);
      return { ...state, paymentIntentId: settled.id };
    },
    async state(paymentIntentId) {
      const current = intents.get(paymentIntentId);
      if (!current) throw new Error("Unknown sandbox Stripe enrollment payment ID.");
      return current;
    },
  };
}
