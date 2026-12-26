// Stand-in for the generated API client until services/api publishes one (ADR 0002).
const API = "/api/v1";

export class AuthError extends Error {
  constructor(public code: string, public status?: number, public retryAfter?: string, public details?: unknown) {
    super(code);
  }
}

export type Role = "player" | "coach";
export type SignUpInput = { name: string; email: string; password: string; role: Role; dateOfBirth: string };

export async function request(path: string, init?: RequestInit) {
  const response = await fetch(`${API}${path}`, init);
  if (response.ok) return response;
  const payload = await response.json().catch(() => null);
  throw new AuthError(payload?.error?.code ?? (response.status === 429 ? "RATE_LIMITED" : "UNKNOWN"),
    response.status, response.headers.get("Retry-After") ?? undefined, payload?.error?.details);
}

function post(path: string, body: object, headers?: Record<string, string>) {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export async function signUp(input: SignUpInput) {
  await post("/auth/signup", input);
}

export async function signIn(email: string, password: string) {
  await post("/auth/login", { email, password, transport: "cookie" }, await loginCsrfHeaders());
}

async function loginCsrfHeaders(): Promise<Record<string, string>> {
  const { csrfToken } = await (await request("/auth/csrf")).json();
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
