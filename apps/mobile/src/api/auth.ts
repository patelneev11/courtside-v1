import { Platform } from "react-native";

export type SignUpRole = "player" | "coach";

export type Role = SignUpRole | "admin";
export type Account = {
  id: string;
  name: string | null;
  email: string;
  emailVerified: string | null;
  roles: Role[];
  image: string | null;
  isMinor: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Session = { account: Account; expiresAt: string };
export type BearerLogin = { transport: "bearer"; session: Session; accessToken: string };
export type SignInInput = { email: string; password: string };
export type SignUpInput = SignInInput & { name?: string; role: SignUpRole; dateOfBirth: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ErrorBody = {
  error?: { code?: string; message?: string; details?: Record<string, unknown>; requestId?: string };
};
const requestTimeoutMs = 10_000;

function authBaseUrl(value: string) {
  const baseUrl = value.trim().replace(/\/+$/, "");
  const https = /^https:\/\/[^\s/\\?#]+(?:\/|$)/i;
  // React Native's URL.hostname does not handle IPv6 literals.
  const localHttp = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|10\.0\.2\.2)(?::\d{1,5})?(?:\/|$)/i;
  if (!https.test(baseUrl) && !localHttp.test(baseUrl)) {
    throw new ApiError(0, "INVALID_API_URL", "Set EXPO_PUBLIC_API_URL to an HTTPS URL. HTTP is only allowed for local development hosts.");
  }
  return baseUrl;
}

async function request(
  route: "signup" | "login" | "session" | "logout",
  method: "GET" | "POST",
  { body, token }: { body?: SignUpInput | (SignInInput & { transport: "bearer" }); token?: string } = {},
) {
  const defaultHost = Platform.OS === "android" ? "10.0.2.2" : "localhost";
  const baseUrl = authBaseUrl(process.env.EXPO_PUBLIC_API_URL || `http://${defaultHost}:4000`);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError(0, "REQUEST_TIMEOUT", "The request took too long. Try again."));
      controller.abort();
    }, requestTimeoutMs);
  });

  async function send() {
    const response = await fetch(`${baseUrl}/api/v1/auth/${route}`, {
      signal: controller.signal,
      method,
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data: unknown = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const error = (data as ErrorBody | null)?.error;
      throw new ApiError(
        response.status, error?.code ?? "REQUEST_FAILED",
        error?.message ?? "Courtside couldn't complete your request. Try again.", error?.details, error?.requestId,
      );
    }
    return { status: response.status, data };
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

function isAccount(account: Account | null | undefined): account is Account {
  return typeof account?.id === "string" && typeof account.email === "string" &&
    (typeof account.name === "string" || account.name === null) && Array.isArray(account.roles) &&
    account.roles.every((role) => role === "player" || role === "coach" || role === "admin");
}

function isSession(session: Session | null | undefined): session is Session {
  return isAccount(session?.account) && typeof session?.expiresAt === "string";
}

export async function signUp(input: SignUpInput): Promise<Account> {
  const response = await request("signup", "POST", { body: input });
  const account = response.data as Account | null;
  if (!isAccount(account)) throw new ApiError(response.status, "INVALID_ACCOUNT", "Invalid account response.");
  return account;
}

export async function signIn(input: SignInInput): Promise<BearerLogin> {
  const response = await request("login", "POST", { body: { ...input, transport: "bearer" } });
  const result = response.data as BearerLogin | null;
  if (result?.transport !== "bearer" || typeof result.accessToken !== "string" || !result.accessToken || !isSession(result.session)) {
    throw new ApiError(response.status, "INVALID_SESSION", "Invalid bearer session response.");
  }
  return result;
}

export async function getSession(token: string): Promise<Session> {
  const response = await request("session", "GET", { token });
  const session = response.data as Session | null;
  if (!isSession(session)) throw new ApiError(response.status, "INVALID_SESSION", "Invalid session response.");
  return session;
}

export async function signOut(token: string) {
  const { status } = await request("logout", "POST", { token });
  if (status !== 204) throw new ApiError(status, "INVALID_LOGOUT", "Invalid logout response.");
}
