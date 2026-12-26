import type { EnrollmentPayment, SandboxEnrollmentPayments } from "./domain.js";

export function createSandboxEnrollmentPayments(): SandboxEnrollmentPayments {
  const settled = async (): Promise<EnrollmentPayment> => ({
    paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false,
  });
  return { start: settled, state: settled };
}
