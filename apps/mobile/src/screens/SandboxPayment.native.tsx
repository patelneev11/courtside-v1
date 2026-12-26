import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { StripeProvider, useStripe } from "@stripe/stripe-react-native";
import { Alert, Button, Text, useTheme } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import type { SandboxPaymentProps } from "./SandboxPayment";
import { stripeFailure } from "./stripe-result";

function PaymentSheet({ clientSecret, total, onComplete, onInterrupted }: SandboxPaymentProps) {
  const { initPaymentSheet, presentPaymentSheet, handleURLCallback } = useStripe();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    const subscription = Linking.addEventListener("url", ({ url }) => { void handleURLCallback(url); });
    return () => subscription.remove();
  }, [handleURLCallback]);

  async function pay() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const initialized = await initPaymentSheet({
        merchantDisplayName: "Courtside (sandbox)",
        paymentIntentClientSecret: clientSecret,
        returnURL: "courtside://stripe-redirect",
        appearance: {
          colors: {
            primary: theme.primary, background: theme.background, componentBackground: theme.surface,
            componentBorder: theme.border, componentText: theme.text, primaryText: theme.text,
            secondaryText: theme.textSecondary, error: theme.error,
          },
          primaryButton: { colors: { background: theme.primary, text: theme.onPrimary } },
        },
      });
      if (initialized.error) {
        setError("We couldn't open Stripe. Try again.");
        return;
      }
      const result = await presentPaymentSheet();
      if (result.error) {
        if (onInterrupted) { await onInterrupted(); return; }
        if (result.error.code !== "Canceled") {
          setError(stripeFailure(result.error.stripeErrorCode));
        }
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
      {error && <Alert variant="error">{error}</Alert>}
      <Button size="lg" loading={busy} onPress={() => { void pay(); }}>{busy ? "Processing payment" : `Pay ${total}`}</Button>
    </View>
  );
}

export function SandboxPayment(props: SandboxPaymentProps) {
  const key = process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  if (!key?.startsWith("pk_test_")) return <Alert variant="error">Stripe sandbox is not configured.</Alert>;
  return <StripeProvider publishableKey={key} urlScheme="courtside"><PaymentSheet {...props} /></StripeProvider>;
}
