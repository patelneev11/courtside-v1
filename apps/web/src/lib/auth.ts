// Stand-in for the generated API client until services/api publishes one (ADR 0002).
const API = "/api/v1";

export class AuthError extends Error {
  constructor(public code: string, public status?: number, public retryAfter?: string, public details?: unknown) {
    super(code);
  }
}

export type Role = "player" | "coach";
export type SignUpInput = { name: string; email: string; password: string; role: Role; dateOfBirth: string };
type GoogleCompleteInput = { role: Role; dateOfBirth: string; acceptedTerms: true; termsVersion: string; name?: string };
type GoogleCompleteResult = { transport: "cookie"; session: { account: { isMinor: boolean } } };
const googleReturnKey = "courtside:google:returnTo";
const productPath = /^\/(?:home|book|play|challenge|public-courts|ai-coach|analytics|profile|coach)(?:\/|$)/;

export function safeGoogleReturnTo(value: unknown) {
  const unsafe = (path: string) => !path.startsWith("/") || path.startsWith("//") || /[\\\p{Cc}]/u.test(path);
  if (typeof value !== "string" || value.length > 2048 || unsafe(value)) return;
  try {
    const origin = "https://courtside.invalid";
    const rawPath = value.split(/[?#]/, 1)[0];
    if (/%(?:2f|5c|3f|23)/i.test(rawPath) || /[\\\p{Cc}]/u.test(decodeURIComponent(value))) return;
    const path = decodeURIComponent(rawPath);
    const url = new URL(value, origin);
    const normalizedPath = new URL(path, origin).pathname;
    if (unsafe(path) || unsafe(url.pathname) || unsafe(normalizedPath) || path.includes("%")
      || url.origin !== origin || !productPath.test(normalizedPath)) return;
    return normalizedPath + value.slice(rawPath.length);
  } catch {
    return;
  }
}

export function startGoogleSignIn(requestedReturnTo?: string | string[]) {
  const returnTo = safeGoogleReturnTo(requestedReturnTo) ?? "/home";
  try {
    window.sessionStorage.setItem(googleReturnKey, returnTo);
  } catch {
    // The API can still sign in when browser storage is unavailable.
  }
  const start = new URL("/api/v1/auth/google/start", window.location.origin);
  start.searchParams.set("returnTo", returnTo);
  window.location.assign(start.href);
}

export function takeGoogleReturnTo(requestedReturnTo?: string | string[]) {
  let saved: string | null = null;
  try {
    saved = window.sessionStorage.getItem(googleReturnKey);
    window.sessionStorage.removeItem(googleReturnKey);
  } catch {
    // Use the default if browser storage is unavailable.
  }
  return safeGoogleReturnTo(requestedReturnTo) ?? safeGoogleReturnTo(saved) ?? "/home";
}

export async function request(path: string, init?: RequestInit) {
  const response = await fetch(`${API}${path}`, init);
  if (response.ok) return response;
  const payload = await response.json().catch(() => null);
  throw new AuthError(payload?.error?.code ?? (response.status === 429 ? "RATE_LIMITED" : "UNKNOWN"),
    response.status, response.headers.get("Retry-After") ?? undefined, payload?.error?.details);
}

function post(path: string, body: object, headers?: Record<string, string>, credentials?: RequestCredentials) {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    ...(credentials && { credentials }),
  });
}

export async function signUp(input: SignUpInput) {
  await post("/auth/signup", input);
}

export async function signIn(email: string, password: string) {
  await post("/auth/login", { email, password, transport: "cookie" }, await loginCsrfHeaders());
}

export async function startGoogleLink(requestedReturnTo: unknown) {
  const credentials = "include";
  const { csrfToken } = await (await request("/auth/session", { credentials, cache: "no-store" })).json();
  if (typeof csrfToken !== "string" || !csrfToken) throw new AuthError("CSRF_INVALID");
  const returnTo = safeGoogleReturnTo(requestedReturnTo) ?? "/home";
  const { authorizationUrl } = await (await post("/auth/google/link/start", { returnTo }, { "X-CSRF-Token": csrfToken }, credentials)).json();
  if (typeof authorizationUrl !== "string") throw new AuthError("GOOGLE_LINK_FAILED");
  let url: URL;
  try { url = new URL(authorizationUrl); } catch { throw new AuthError("GOOGLE_LINK_FAILED"); }
  if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth" || url.username || url.password) {
    throw new AuthError("GOOGLE_LINK_FAILED");
  }
  window.location.assign(url.href);
}

export async function completeGoogleSignUp(input: GoogleCompleteInput): Promise<GoogleCompleteResult> {
  const headers = await loginCsrfHeaders("include");
  return (await post("/auth/google/complete", { ...input, transport: "cookie" }, headers, "include")).json();
}

async function loginCsrfHeaders(credentials?: RequestCredentials): Promise<Record<string, string>> {
  const { csrfToken } = await (await request("/auth/csrf", credentials ? { credentials } : undefined)).json();
  return { "X-CSRF-Token": csrfToken };
}

export async function hasSession() {
  try {
    await request("/auth/session");
    return true;
  } catch (error) {
    if (error instanceof AuthError && error.code === "UNAUTHENTICATED") return false;
    throw error;
  }
}
