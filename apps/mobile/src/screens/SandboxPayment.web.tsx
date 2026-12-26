import { useMemo, useState } from "react";
import { View } from "react-native";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js/pure";
import { Alert, Button, Text, useTheme } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import type { SandboxPaymentProps } from "./SandboxPayment";
import { stripeFailure } from "./stripe-result";

const key = process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY;
const stripePromise = key?.startsWith("pk_test_") ? loadStripe(key) : null;

function StripeForm({ total, onComplete, onInterrupted }: SandboxPaymentProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  async function pay() {
    if (!stripe || !elements || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: new URL(location.pathname, location.origin).href },
        redirect: "if_required",
      });
      if (result.error) {
        if (result.error.type === "validation_error" || (result.error.type === "card_error" && !result.error.payment_intent)) {
          setError(result.error.message ?? "Check your card details and try again.");
          return;
        }
        if (onInterrupted) { await onInterrupted(); return; }
        setError(stripeFailure(result.error.code));
        return;
      }
      await onComplete();
    } catch {
      if (onInterrupted) await onInterrupted();
      else setError("We couldn't complete your payment. Check your booking status before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: spacing.sm }}>
      <Text>Stripe sandbox · Use a test card. This card won’t be saved.</Text>
      <PaymentElement onReady={() => setReady(true)} onLoadError={() => setError("We couldn't open Stripe. Try again.")}
        options={{ wallets: { applePay: "never", googlePay: "never" } }} />
      {error && <Alert variant="error">{error}</Alert>}
      <Button size="lg" disabled={!stripe || !elements || !ready} loading={busy} onPress={() => { void pay(); }}>
        {busy ? "Processing payment" : `Pay ${total}`}
      </Button>
    </View>
  );
}

export function SandboxPayment(props: SandboxPaymentProps) {
  const theme = useTheme();
  const options = useMemo(() => ({
    clientSecret: props.clientSecret,
    appearance: { variables: {
      colorPrimary: theme.primary, colorBackground: theme.background, colorText: theme.text,
      colorDanger: theme.error, fontFamily: "Inter, sans-serif",
    } },
  }), [theme, props.clientSecret]);
  if (!stripePromise) return <Alert variant="error">Stripe sandbox is not configured.</Alert>;
  return <Elements stripe={stripePromise} options={options}><StripeForm {...props} /></Elements>;
}
