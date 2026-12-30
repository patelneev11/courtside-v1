import { Platform } from "react-native";
import { ApiError, apiRequest, cookieSession, setCsrfToken } from "./client";
import { logoutPending, setLogoutPending } from "./pending-logout";

export { ApiError } from "./client";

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
  /** Server-derived: screened and adult. Absent means not eligible. */
  adultEligible?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Session = { account: Account; expiresAt: string };
export type BearerLogin = { transport: "bearer"; session: Session; accessToken: string };
export type SignInInput = { email: string; password: string };
export type SignUpInput = SignInInput & { name?: string; role: SignUpRole; dateOfBirth: string };

function isAccount(account: Account | null | undefined): account is Account {
  return typeof account?.id === "string" && typeof account.email === "string" &&
    (typeof account.name === "string" || account.name === null) && Array.isArray(account.roles) &&
    account.roles.every((role) => role === "player" || role === "coach" || role === "admin");
}

function isSession(session: Session | null | undefined): session is Session {
  return isAccount(session?.account) && typeof session?.expiresAt === "string";
}

export async function signUp(input: SignUpInput): Promise<Account> {
  const response = await apiRequest("/auth/signup", { method: "POST", body: input });
  const account = response.data as Account | null;
  if (!isAccount(account)) throw new ApiError(response.status, "INVALID_ACCOUNT", "Invalid account response.");
  return account;
}

export function bearerLogin(response: { status: number; data: unknown }): BearerLogin {
  const result = response.data as BearerLogin | null;
  if (result?.transport !== "bearer" || typeof result.accessToken !== "string" || !result.accessToken || !isSession(result.session)) {
    throw new ApiError(response.status, "INVALID_SESSION", "Invalid bearer session response.");
  }
  return result;
}

/**
 * Web sessions live in an HttpOnly cookie, so no token ever reaches page scripts or storage. The rest of the app
 * still receives a `BearerLogin`, holding the `cookieSession` marker in place of a token.
 */
export async function cookieRequest(path: string, body: object): Promise<BearerLogin> {
  const { data: bootstrap } = await apiRequest<{ csrfToken?: string }>("/auth/csrf", { token: cookieSession });
  const { status, data } = await apiRequest<{ transport?: string; session?: Session & { csrfToken?: string } }>(
    path, { method: "POST", token: cookieSession, csrf: bootstrap?.csrfToken, body: { ...body, transport: "cookie" } });
  const session = data?.session;
  if (data?.transport !== "cookie" || !isSession(session)) throw new ApiError(status, "INVALID_SESSION", "Invalid session response.");
  setCsrfToken(session.csrfToken);
  // The new cookie replaces whatever an unfinished sign-out left behind.
  setLogoutPending(false);
  return { transport: "bearer", accessToken: cookieSession, session };
}

export async function signIn(input: SignInInput): Promise<BearerLogin> {
  if (Platform.OS === "web") {
    try {
      return await cookieRequest("/auth/login", input);
    } catch (error) {
      // An API on another site never gets its SameSite=Strict CSRF cookie back. The token is then held in memory only.
      if (!(error instanceof ApiError && error.code === "CSRF_INVALID")) throw error;
    }
  }
  return bearerLogin(await apiRequest("/auth/login", { method: "POST", body: { ...input, transport: "bearer" } }));
}

export async function getSession(token: string): Promise<Session> {
  const response = await apiRequest("/auth/session", { token });
  const session = response.data as (Session & { csrfToken?: string }) | null;
  if (!isSession(session)) throw new ApiError(response.status, "INVALID_SESSION", "Invalid session response.");
  if (token === cookieSession) setCsrfToken(session.csrfToken);
  return session;
}

export async function signOut(token: string) {
  const { status } = await apiRequest("/auth/logout", { method: "POST", token });
  if (status !== 204) throw new ApiError(status, "INVALID_LOGOUT", "Invalid logout response.");
}

/** Retries a web sign-out the server never confirmed. False while the cookie may still be live. */
export async function finishPendingLogout() {
  if (!logoutPending()) return true;
  try {
    // Also recovers the session's CSRF token, which a reload forgets.
    await getSession(cookieSession);
    // Another tab may have signed in meanwhile; that new session isn't the one to end.
    if (!logoutPending()) return true;
    await signOut(cookieSession);
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "UNAUTHENTICATED")) return false;
  }
  setLogoutPending(false);
  return true;
}
