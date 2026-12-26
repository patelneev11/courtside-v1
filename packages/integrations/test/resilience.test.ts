import { afterEach, describe, expect, it, vi } from "vitest";
import { assertTestModeKey, IntegrationError, withRetryAndTimeout } from "../src/index.js";

afterEach(() => vi.useRealTimers());

describe("integration resilience", () => {
  it("backs off exponentially before retrying retryable failures", async () => {
    vi.useFakeTimers();
    const error = new IntegrationError({
      code: "busy", provider: "fake", userMessage: "Try again later.", retryable: true,
    });
    const fn = vi.fn<() => number>().mockImplementationOnce(() => { throw error; })
      .mockImplementationOnce(() => { throw error; }).mockReturnValue(7);
    const result = withRetryAndTimeout(fn, { provider: "fake", initialBackoffMs: 10 });

    await vi.advanceTimersByTimeAsync(9);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(7);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("aborts a timed-out call without retrying uncertain writes by default", async () => {
    vi.useFakeTimers();
    const fn = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
    const result = withRetryAndTimeout(fn, { provider: "fake", timeoutMs: 20 });
    const assertion = expect(result).rejects.toMatchObject({ code: "timeout", retryable: false });

    await vi.advanceTimersByTimeAsync(20);
    await assertion;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0]?.[0].aborted).toBe(true);
  });

  it("wraps unexpected errors and does not retry them", async () => {
    const cause = new Error("Fixture failure");
    const fn = vi.fn(() => { throw cause; });
    await expect(withRetryAndTimeout(fn, { provider: "fake" })).rejects.toMatchObject({
      code: "provider_error", provider: "fake", retryable: false, cause,
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it.each(["sk_live_", "pk_live_", "rk_live_", "sk_test_", ""])("rejects invalid test keys (%s)", (prefix) => {
    const key = prefix.endsWith("_live_") ? prefix + "fixture" : prefix;
    expect(() => assertTestModeKey(key, "sk_test_", "stripe")).toThrow(IntegrationError);
  });

  it("accepts a fixture key only for the matching test prefix", () => {
    expect(() => assertTestModeKey("pk_test_fixture", "pk_test_", "stripe")).not.toThrow();
    expect(() => assertTestModeKey("pk_test_fixture", "sk_test_", "stripe")).toThrow(IntegrationError);
  });
});
