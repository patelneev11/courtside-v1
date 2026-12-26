// Generated from docs/api/openapi.yaml. Do not edit.
export type Health = { "status": "ok" };
export type SignupInput = { "email": string; "password": string; "role": "player" | "coach"; "name"?: string; "dateOfBirth": string };
export type Account = { "id": string; "email": string; "emailVerified": string | null; "roles": Array<Role>; "name": string | null; "image": string | null; "isMinor": boolean; "createdAt": string; "updatedAt": string };
export type LoginInput = { "email": string; "password": string; "transport": "cookie" | "bearer" };
export type LoginResult = CookieLogin | BearerLogin;
export type Session = { "account": Account; "expiresAt": string };
export type ErrorResponse = { "error": { "code": string; "message": string; "details": Record<string, unknown>; "requestId": string } };
export type Role = "player" | "coach" | "admin";
export type CookieLogin = { "transport": "cookie"; "session": Session };
export type BearerLogin = { "transport": "bearer"; "session": Session; "accessToken": string };

export type SessionOptions = { token?: string };

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: ErrorResponse["error"]["details"],
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export function createClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  async function request<T>(path: string, method: string, body?: unknown, options?: SessionOptions): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options?.token) headers.set("Authorization", "Bearer " + options.token);
    const bearer = options?.token || (body && typeof body === "object" && "transport" in body && body.transport === "bearer");
    const response = await fetcher(baseUrl.replace(/\/$/, "") + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: bearer ? "omit" : "same-origin",
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => null)) as ErrorResponse | null;
      throw new ApiClientError(response.status, error?.error?.code ?? "HTTP_ERROR",
        error?.error?.message ?? response.statusText, error?.error?.details, error?.error?.requestId);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
    getHealth: () => request<Health>("/health", "GET"),
    signUp: (body: SignupInput) => request<Account>("/auth/signup", "POST", body),
    logIn: (body: LoginInput) => request<LoginResult>("/auth/login", "POST", body),
    logOut: (options?: SessionOptions) => request<void>("/auth/logout", "POST", undefined, options),
    getSession: (options?: SessionOptions) => request<Session>("/auth/session", "GET", undefined, options),
    getMe: (options?: SessionOptions) => request<Account>("/me", "GET", undefined, options),
  };
}
