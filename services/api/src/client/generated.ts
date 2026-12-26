// Generated from openapi/openapi.json. Do not edit.
export type SignInInput = { "email": string; "password": string };
export type SignUpInput = { "email": string; "password": string; "name": string; "role": "player" | "coach" };
export type Role = "player" | "coach" | "admin";
export type User = { "id": string; "email": string; "name": string | null; "image": string | null; "emailVerified": string | null };
export type Session = { "expires": string };
export type Identity = { "user": User; "roles": Array<Role> };
export type CurrentSession = { "user": User; "roles": Array<Role>; "session": Session };
export type NewSession = { "user": User; "roles": Array<Role>; "session": Session; "sessionToken": string };
export type RoleCheck = { "allowed": true };
export type Health = { "status": "ok" };
export type CsrfToken = { "csrfToken": string };
export type Providers = Record<string, never>;
export type ErrorCode = "VALIDATION_ERROR" | "EMAIL_ALREADY_EXISTS" | "INVALID_CREDENTIALS" | "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "INTERNAL_ERROR";
export type ErrorResponse = { "error": { "code": ErrorCode; "message": string } };

export type SessionOptions = { token?: string };

export class ApiClientError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function createClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  async function request<T>(path: string, method: string, body?: unknown, options?: SessionOptions): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options?.token) headers.set("Authorization", "Bearer " + options.token);
    const response = await fetcher(baseUrl.replace(/\/$/, "") + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => null)) as ErrorResponse | null;
      throw new ApiClientError(response.status, error?.error?.code ?? "HTTP_ERROR",
        error?.error?.message ?? response.statusText);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
    health: () => request<Health>("/health", "GET"),
    signUp: (body: SignUpInput) => request<NewSession>("/auth/signup", "POST", body),
    signIn: (body: SignInInput) => request<NewSession>("/auth/signin", "POST", body),
    getSession: (options?: SessionOptions) => request<CurrentSession>("/auth/session", "GET", undefined, options),
    signOut: (options?: SessionOptions) => request<void>("/auth/signout", "POST", undefined, options),
    getMe: (options?: SessionOptions) => request<Identity>("/me", "GET", undefined, options),
    checkPlayerRole: (options?: SessionOptions) => request<RoleCheck>("/roles/player", "GET", undefined, options),
    checkCoachRole: (options?: SessionOptions) => request<RoleCheck>("/roles/coach", "GET", undefined, options),
    checkAdminRole: (options?: SessionOptions) => request<RoleCheck>("/roles/admin", "GET", undefined, options),
    getCsrfToken: () => request<CsrfToken>("/auth/csrf", "GET"),
    getAuthProviders: () => request<Providers>("/auth/providers", "GET"),
    getOpenApi: () => request<Record<string, unknown>>("/openapi.json", "GET"),
  };
}
