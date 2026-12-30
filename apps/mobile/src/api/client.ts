import { Platform } from "react-native";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    readonly requestId?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ErrorBody = {
  error?: { code?: string; message?: string; details?: Record<string, unknown>; requestId?: string };
};
const requestTimeoutMs = 10_000;

/** Stands in for the access token when the browser holds the session in an HttpOnly cookie (web Google sign-in). */
export const cookieSession = "cookie-session";
let csrfToken: string | undefined;
export const setCsrfToken = (token: string | undefined) => { csrfToken = token; };

export function apiBase() {
  return apiBaseUrl(process.env.EXPO_PUBLIC_API_URL || (Platform.OS === "web" ? window.location.origin
    : `http://${Platform.OS === "android" ? "10.0.2.2" : "localhost"}:3001`));
}

function apiBaseUrl(value: string) {
  const baseUrl = value.trim().replace(/\/+$/, "");
  const https = /^https:\/\/[^\s/\\?#]+(?:\/|$)/i;
  // React Native's URL.hostname does not handle IPv6 literals.
  const localHttp = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|10\.0\.2\.2)(?::\d{1,5})?(?:\/|$)/i;
  if (!https.test(baseUrl) && !(__DEV__ && localHttp.test(baseUrl))) {
    throw new ApiError(0, "INVALID_API_URL", "Set EXPO_PUBLIC_API_URL to an HTTPS URL. HTTP is only allowed for local development hosts.");
  }
  return baseUrl;
}

export async function apiRequest<T = unknown>(
  path: string,
  { method = "GET", body, token, idempotencyKey, csrf, noStore }: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: object;
    token?: string;
    idempotencyKey?: string;
    csrf?: string;
    noStore?: boolean;
  } = {},
): Promise<{ status: number; data: T; location: string | null }> {
  const baseUrl = apiBase();
  const cookie = token === cookieSession;
  const sentCsrf = csrf ?? (cookie && method !== "GET" ? csrfToken : undefined);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError(0, "REQUEST_TIMEOUT", "The request took too long. Try again."));
      controller.abort();
    }, requestTimeoutMs);
  });

  async function send() {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      signal: controller.signal,
      method,
      ...(cookie ? { credentials: "include" as const } : {}),
      ...(noStore ? { cache: "no-store" as const } : {}),
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token && !cookie ? { Authorization: `Bearer ${token}` } : {}),
        ...(sentCsrf ? { "X-CSRF-Token": sentCsrf } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data: unknown = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const error = (data as ErrorBody | null)?.error;
      const retryAfter = response.headers.get("Retry-After");
      throw new ApiError(
        response.status, error?.code ?? "REQUEST_FAILED",
        error?.message ?? "Courtside couldn't complete your request. Try again.", error?.details, error?.requestId,
        retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
      );
    }
    return { status: response.status, data: data as T, location: response.headers.get("Location") };
  }

  try {
    return await Promise.race([send(), timeout]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, "NETWORK_ERROR", "Couldn't reach Courtside. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
}
