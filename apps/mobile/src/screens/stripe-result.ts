export function stripeFailure(code?: string) {
  if (code === "card_declined") return "Your card was declined. Try another card.";
  if (code === "expired_card") return "Your card expired. Try another card.";
  if (code === "payment_intent_authentication_failure") return "We couldn't verify your card. Try again.";
  return "We couldn't complete your payment. Check your booking status before retrying.";
}
