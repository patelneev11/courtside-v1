interface IntegrationErrorOptions {
  code: string;
  provider: string;
  userMessage: string;
  retryable?: boolean;
  cause?: unknown;
}

export class IntegrationError extends Error {
  readonly code: string;
  readonly provider: string;
  readonly userMessage: string;
  readonly retryable: boolean;

  constructor({ code, provider, userMessage, retryable = false, cause }: IntegrationErrorOptions) {
    super(userMessage, { cause });
    this.name = "IntegrationError";
    this.code = code;
    this.provider = provider;
    this.userMessage = userMessage;
    this.retryable = retryable;
  }
}

export interface RetryOptions {
  provider: string;
  timeoutMs?: number;
  maxAttempts?: number;
  initialBackoffMs?: number;
  retryOnTimeout?: boolean;
}

export async function withRetryAndTimeout<T>(
  fn: (signal: AbortSignal) => T | Promise<T>,
  {
    provider,
    timeoutMs = 5_000,
    maxAttempts = 3,
    initialBackoffMs = 100,
    retryOnTimeout = false,
  }: RetryOptions,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new IntegrationError({
            code: "timeout",
            provider,
            userMessage: "The service did not respond in time.",
            retryable: retryOnTimeout,
          });
          reject(error);
          controller.abort(error);
        }, timeoutMs);
      });
      return await Promise.race([timeout, Promise.resolve().then(() => fn(controller.signal))]);
    } catch (error) {
      if (!(error instanceof IntegrationError)) {
        throw new IntegrationError({
          code: "provider_error",
          provider,
          userMessage: "The service could not complete the request.",
          cause: error,
        });
      }
      if (!error.retryable || attempt >= maxAttempts) throw error;
    } finally {
      clearTimeout(timer);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, initialBackoffMs * 2 ** (attempt - 1)));
  }
}

export function assertTestModeKey(
  key: string,
  expectedPrefix: "sk_test_" | "pk_test_" | "rk_test_",
  provider: string,
): void {
  if (!/^(sk|pk|rk)_test_[A-Za-z0-9_]+$/.test(key) || !key.startsWith(expectedPrefix)) {
    throw new IntegrationError({
      code: "test_key_required",
      provider,
      userMessage: "A test-mode API key is required.",
    });
  }
}
