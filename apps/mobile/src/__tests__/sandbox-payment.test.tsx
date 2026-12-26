import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@courtside/ui/native";
import type { PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vitest";

const { confirmPayment } = vi.hoisted(() => ({ confirmPayment: vi.fn() }));

vi.mock("@stripe/stripe-js/pure", () => ({ loadStripe: () => Promise.resolve(null) }));
vi.mock("@stripe/react-stripe-js", async () => {
  const { useEffect } = await import("react");
  return {
    Elements: ({ children }: PropsWithChildren) => children,
    PaymentElement: ({ onReady }: { onReady: () => void }) => {
      useEffect(onReady, [onReady]);
      return <input aria-label="Test card" />;
    },
    useElements: () => ({}),
    useStripe: () => ({ confirmPayment }),
  };
});

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

async function renderPayment() {
  vi.stubEnv("EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_fixture");
  const { SandboxPayment } = await import("../screens/SandboxPayment.web");
  const onInterrupted = vi.fn();
  const onComplete = vi.fn();
  render(<ThemeProvider mode="light"><SandboxPayment clientSecret="fixture" total="$20"
    onComplete={onComplete} onInterrupted={onInterrupted} /></ThemeProvider>);
  const card = screen.getByRole<HTMLInputElement>("textbox", { name: "Test card" });
  fireEvent.change(card, { target: { value: "4242" } });
  fireEvent.click(screen.getByRole("button", { name: "Pay $20" }));
  return { card, onInterrupted, onComplete };
}

it.each(["validation_error", "card_error"])("keeps the form and card input when Stripe returns an incomplete-card %s", async (type) => {
  confirmPayment.mockResolvedValue({ error: { type, message: "Your card number is incomplete." } });
  const { card, onInterrupted, onComplete } = await renderPayment();
  await screen.findByText("Your card number is incomplete.");
  expect(screen.getByRole("textbox", { name: "Test card" })).toBe(card);
  expect(card.value).toBe("4242");
  expect(onInterrupted).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
});

it("checks enrollment status after Stripe returns a card error with a payment intent", async () => {
  confirmPayment.mockResolvedValue({ error: { type: "card_error", payment_intent: { id: "pi_fixture" } } });
  const { onInterrupted, onComplete } = await renderPayment();
  await waitFor(() => expect(onInterrupted).toHaveBeenCalledOnce());
  expect(onComplete).not.toHaveBeenCalled();
});
