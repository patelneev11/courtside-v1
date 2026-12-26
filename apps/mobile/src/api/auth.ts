import { Platform } from "react-native";

export type SignUpRole = "player" | "coach";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: SignUpRole | "admin";
};

export type AuthSession = { user: AuthUser; token: string };
export type SignInInput = { email: string; password: string };
export type SignUpInput = SignInInput & { name: string; role: SignUpRole };
export type FieldErrors = Record<string, string | string[] | undefined>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fieldErrors: FieldErrors = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ErrorBody = { code?: string; message?: string; fieldErrors?: FieldErrors };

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
  route: string,
  method: "GET" | "POST",
  { body, token }: { body?: SignUpInput | SignInInput; token?: string } = {},
) {
  const defaultHost = Platform.OS === "android" ? "10.0.2.2" : "localhost";
  const baseUrl = authBaseUrl(process.env.EXPO_PUBLIC_API_URL || `http://${defaultHost}:4000`);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/v1/auth/${route}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "Couldn't reach Courtside. Check your connection and try again.");
  }
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as ErrorBody | null;
    throw new ApiError(
      response.status,
      error?.code ?? "REQUEST_FAILED",
      error?.message ?? "Courtside couldn't complete your request. Try again.",
      error?.fieldErrors,
    );
  }
  return response;
}

async function readSession(response: Response, currentToken?: string): Promise<AuthSession> {
  const session = (await response.json().catch(() => null)) as Partial<AuthSession> | null;
  const user = session?.user;
  const token = session?.token ?? currentToken;
  if (
    typeof token !== "string" || !token ||
    typeof user?.id !== "string" || typeof user.name !== "string" || typeof user.email !== "string" ||
    (user.role !== "player" && user.role !== "coach" && user.role !== "admin")
  ) {
    throw new ApiError(response.status, "INVALID_SESSION", "Courtside returned an invalid session. Try again.");
  }
  return { token, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
}

export async function signUp(input: SignUpInput) {
  return readSession(await request("sign-up", "POST", { body: input }));
}

export async function signIn(input: SignInInput) {
  return readSession(await request("sign-in", "POST", { body: input }));
}

export async function getSession(token: string) {
  return readSession(await request("session", "GET", { token }), token);
}

export async function signOut(token: string) {
  await request("sign-out", "POST", { token });
}
