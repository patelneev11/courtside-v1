// Stand-in for the generated API client until services/api publishes one (ADR 0002).
const API = "/api/v1";

export class AuthError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

function statusCode(status: number) {
  return status === 429 ? "rate_limited" : "unknown";
}

export async function createAccount(email: string, password: string) {
  const response = await fetch(`${API}/accounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new AuthError(body?.error?.code ?? statusCode(response.status));
}

export async function signIn(email: string, password: string) {
  const csrf = await fetch(`${API}/auth/csrf`);
  if (!csrf.ok) throw new AuthError(statusCode(csrf.status));
  const { csrfToken } = await csrf.json();

  const response = await fetch(`${API}/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Auth-Return-Redirect": "1" },
    body: new URLSearchParams({ csrfToken, email, password, callbackUrl: window.location.href }),
  });
  if (response.status === 429) throw new AuthError("rate_limited");
  const { url } = await response.json();
  const error = new URL(url).searchParams.get("error");
  if (error || !response.ok) throw new AuthError(error ?? "unknown");
}
