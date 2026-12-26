import { expect, it } from "vitest";
import { createSandboxEnrollmentPayments } from "../../src/compete/enrollment-fixture.js";

it("settles development enrollments without an external provider or client secret", async () => {
  const payments = createSandboxEnrollmentPayments();
  const enrollment = await payments.start("enrollment", "actor", "usd", 1000);
  expect(enrollment).toEqual({ paymentState: "succeeded", paymentAction: null, failureReason: null, retryable: false });
  expect(await payments.state("enrollment")).toEqual(enrollment);
});
