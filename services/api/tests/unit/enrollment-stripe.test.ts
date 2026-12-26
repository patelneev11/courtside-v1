import { expect, it, vi } from "vitest";
import { createStripeEnrollmentPayments } from "../../src/compete/enrollment-stripe.js";

const testKey = ["sk", "test", "Fixture"].join("_");

it("creates an unconfirmed test-mode Stripe intent and retrieves its current state", async () => {
  const intent = { id: "pi_Fixture", livemode: false };
  const clientSecret = "pi_Fixture_secret_fixture";
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...intent, status: "requires_payment_method", client_secret: clientSecret }))
    .mockResolvedValueOnce(Response.json({ ...intent, status: "succeeded" }));
  const payments = createStripeEnrollmentPayments(testKey, request);
  expect(await payments.start("attempt", "USD", 1000)).toMatchObject({
    paymentIntentId: intent.id, paymentState: "requires_action", paymentAction: { clientSecret }, retryable: false, failureReason: null,
  });
  expect(request).toHaveBeenNthCalledWith(1, "https://api.stripe.com/v1/payment_intents", expect.objectContaining({
    method: "POST",
    headers: { Authorization: `Bearer ${testKey}`, "Idempotency-Key": "courtside-enrollment:attempt" },
    body: new URLSearchParams({ amount: "1000", currency: "usd", "payment_method_types[]": "card", "metadata[enrollment_id]": "attempt" }),
  }));
  expect(await payments.state(intent.id)).toEqual({
    paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false,
  });
  expect(request).toHaveBeenNthCalledWith(2, "https://api.stripe.com/v1/payment_intents/pi_Fixture", expect.objectContaining({ method: "GET" }));
});

it.each([
  [{ type: "card_error", code: "card_declined" }, "payment_declined"],
  [{ type: "card_error", code: "expired_card" }, "card_expired"],
])("keeps an open intent retryable after a card error (%o)", async (last_payment_error, failureReason) => {
  const clientSecret = "pi_Fixture_secret_fixture";
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
    id: "pi_Fixture", livemode: false, status: "requires_payment_method", client_secret: clientSecret, last_payment_error,
  }));
  expect(await createStripeEnrollmentPayments(testKey, request).state("pi_Fixture")).toEqual({
    paymentState: "requires_action", paymentAction: { clientSecret }, failureReason, retryable: true,
  });
});

it("rejects invalid test configuration, Stripe errors, and unverifiable intent state", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ id: "pi_Fixture", livemode: true, status: "succeeded" }))
    .mockResolvedValueOnce(Response.json({ id: "pi_Fixture", livemode: false, status: "requires_payment_method" }));
  expect(() => createStripeEnrollmentPayments("not-a-test-key", request)).toThrow("A test-mode API key is required.");
  const payments = createStripeEnrollmentPayments(testKey, request);
  await expect(payments.state("")).rejects.toThrow("Invalid Stripe payment ID.");
  await expect(payments.start("attempt", "USD", 1000)).rejects.toThrow("Stripe enrollment payment request failed.");
  await expect(payments.state("pi_Fixture")).rejects.toThrow("Invalid Stripe enrollment payment response.");
  await expect(payments.state("pi_Fixture")).rejects.toThrow("Unexpected Stripe enrollment payment state.");
});
