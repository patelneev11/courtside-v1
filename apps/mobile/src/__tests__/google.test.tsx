import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@courtside/ui/native";
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cookieSession } from "../api/client";
import { sha256Base64Url } from "../auth/sha256";
import { SignInScreen } from "../screens/SignInScreen";
import { setLogoutPending } from "../api/pending-logout";

vi.mock("react-native", async (original) => ({ ...await original<typeof import("react-native")>(), findNodeHandle: () => null }));
vi.mock("expo-secure-store", () => ({ setItemAsync: vi.fn(), getItemAsync: vi.fn(), deleteItemAsync: vi.fn(async () => undefined) }));

const fetchMock = vi.fn();
const getIdToken = vi.fn(), authorize = vi.fn(), cancel = vi.fn(async () => undefined);
const account = { id: "u", name: "Sam", email: "sam@example.com", emailVerified: null, roles: ["player"], image: null,
  isMinor: false, createdAt: "2030-01-01T00:00:00Z", updatedAt: "2030-01-01T00:00:00Z" };
const session = { account, expiresAt: "2030-01-01T00:00:00Z" };
const login = { transport: "bearer", accessToken: "t", session };
const pending = { status: "pending_registration", pendingToken: "p", expiresAt: "2030-01-01T00:00:00Z",
  prefill: { email: "sam@example.com", name: "Sam", image: null } };
const failure = (code: string, status: number) => Response.json({ error: { code, message: code, details: {} } }, { status });
const started = () => Response.json({ nonce: "server-nonce", expiresAt: "2030-01-01T00:00:00Z" });
const url = (call: number) => String(fetchMock.mock.calls[call]![0]);
const sent = (call: number) => JSON.parse(fetchMock.mock.calls[call]![1].body);
const original = Platform.OS;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("expo", { uuidv4: () => "uuid", modules: { CourtsideGoogleAuth: { getIdToken, authorize, cancel } } });
  vi.stubEnv("EXPO_PUBLIC_API_URL", "https://sandbox.example.com");
  vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "web.apps.googleusercontent.com");
  vi.stubEnv("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID", "123-abc.apps.googleusercontent.com");
  vi.stubEnv("EXPO_PUBLIC_TERMS_VERSION", "2026-12-v1");
});
afterEach(() => {
  cleanup();
  Platform.OS = original;
  vi.clearAllMocks();
  fetchMock.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function view(isAgeBlocked = false) {
  const authenticated = vi.fn(async () => undefined), ageBlocked = vi.fn();
  const { unmount } = render(<ThemeProvider mode="light"><SignInScreen initialEmail="" accountCreated={false} onAuthenticated={authenticated}
    onAgeBlocked={ageBlocked} ageBlocked={isAgeBlocked} onSwitch={vi.fn()} /></ThemeProvider>);
  return { authenticated, ageBlocked, unmount };
}
const press = () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

/** Android sign-in up to the server's answer to the ID token. */
function onAndroid(response: Response) {
  Platform.OS = "android";
  getIdToken.mockResolvedValue("idt");
  vi.mocked(SecureStore.getItemAsync).mockResolvedValue("p");
  fetchMock.mockResolvedValueOnce(started()).mockResolvedValueOnce(response);
  const mounted = view();
  press();
  return mounted;
}

async function fillRegistration(dateOfBirth: string) {
  expect(await screen.findByText("Finish creating your account")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Date of birth (YYYY-MM-DD)", { exact: false }), { target: { value: dateOfBirth } });
  fireEvent.click(screen.getByRole("checkbox"));
}
const create = () => fireEvent.click(screen.getByRole("button", { name: "Create account" }));

// Expected value from `openssl dgst -sha256`.
it("computes the PKCE S256 challenge", () => {
  expect(sha256Base64Url("dBjftJeZ4CVP-mB92K27uhbUJU1gwzMTrSDw1YDBKjk")).toBe("GaNY_2CLuv0tOAhWRuy-k6NFJjHGaK4rqaMpyaV1umY");
});

it("uses a server nonce and a Credential Manager ID token for the Web client on Android", async () => {
  const { authenticated } = onAndroid(Response.json(login));
  await waitFor(() => expect(authenticated).toHaveBeenCalledWith(login));
  expect(url(0)).toContain("/api/v1/auth/google/mobile/start");
  expect(sent(0)).toEqual({ platform: "android", mode: "id_token" });
  expect(getIdToken).toHaveBeenCalledWith("web.apps.googleusercontent.com", "server-nonce");
  expect(sent(1)).toEqual({ platform: "android", mode: "id_token", idToken: "idt", nonce: "server-nonce" });
  expect(authorize).not.toHaveBeenCalled();
});

const redirect = "com.googleusercontent.apps.123-abc:/oauthredirect";
const reply = (change: (state: string) => string) => async (request: string) => change(new URL(request).searchParams.get("state")!);

it("posts the iOS code and verifier to Courtside, never to Google", async () => {
  Platform.OS = "ios";
  authorize.mockImplementation(reply((state) => `${redirect}?code=c&state=${state}`));
  fetchMock.mockResolvedValueOnce(started()).mockResolvedValueOnce(Response.json(login));
  const { authenticated } = view();
  press();
  await waitFor(() => expect(authenticated).toHaveBeenCalledWith(login));
  const request = new URL(authorize.mock.calls[0]![0]).searchParams;
  expect(request.get("nonce")).toBe("server-nonce");
  const body = sent(1);
  expect(body).toEqual({ platform: "ios", mode: "pkce", code: "c", codeVerifier: body.codeVerifier, redirectUri: redirect, nonce: "server-nonce" });
  expect(request.get("code_challenge")).toBe(sha256Base64Url(body.codeVerifier));
  expect(fetchMock.mock.calls.every(([target]) => String(target).startsWith("https://sandbox.example.com/"))).toBe(true);
});

it.each([
  ["a longer path", (state: string) => `${redirect}evil?code=c&state=${state}`],
  ["a wrong state", () => `${redirect}?code=c&state=other`],
  ["a repeated state", (state: string) => `${redirect}?code=c&state=${state}&state=${state}`],
  ["both a code and an error", (state: string) => `${redirect}?code=c&error=x&state=${state}`],
])("refuses an iOS callback with %s", async (_, change) => {
  Platform.OS = "ios";
  authorize.mockImplementation(reply(change));
  fetchMock.mockResolvedValueOnce(started());
  view();
  press();
  expect(await screen.findByText("Google sign-in didn't finish. Try again.")).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("asks the API whether web sign-in is available before leaving the page", async () => {
  fetchMock.mockResolvedValueOnce(failure("GOOGLE_OAUTH_NOT_CONFIGURED", 503));
  view();
  press();
  expect(await screen.findByText(/Google sign-in isn't available yet/)).toBeTruthy();
  expect(url(0)).toBe("https://sandbox.example.com/api/v1/auth/google/start?returnTo=%2F");
});

it("won't restart web Google sign-in while an unfinished sign-out can't be completed", async () => {
  setLogoutPending(true);
  fetchMock.mockRejectedValueOnce(new TypeError("offline"));
  view();
  press();
  expect(await screen.findByText(/couldn't finish signing you out/)).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(url(0)).toBe("https://sandbox.example.com/api/v1/auth/session");
  expect(localStorage.getItem("courtside.cookie-session")).toBeNull();
  expect(localStorage.getItem("courtside.logout-pending")).toBe("1");
  setLogoutPending(false);
});

it("says Google sign-in is unavailable on a device build without a client ID", async () => {
  Platform.OS = "android";
  vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "");
  view();
  press();
  expect(await screen.findByText(/Google sign-in isn't available yet/)).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps the pending token in secure storage and sends the active terms version", async () => {
  const { authenticated } = onAndroid(Response.json(pending, { status: 202 }));
  expect(await screen.findByText("Terms of Service and Privacy Policy, version 2026-12-v1.")).toBeTruthy();
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith("courtside.google.pending", "p");
  const player = screen.getByRole("radio", { name: "I'm a player" }), coach = screen.getByRole("radio", { name: "I'm a coach" });
  expect([player.getAttribute("aria-checked"), coach.getAttribute("aria-checked")]).toEqual(["true", "false"]);
  fireEvent.click(coach);
  expect(coach.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(player);
  vi.mocked(SecureStore.getItemAsync).mockResolvedValue("p");
  create();
  expect(screen.getByText("Enter your date of birth.")).toBeTruthy();
  await fillRegistration("2000-01-02");
  fetchMock.mockResolvedValueOnce(Response.json(login, { status: 201 }));
  vi.mocked(SecureStore.deleteItemAsync).mockClear();
  create();
  await waitFor(() => expect(authenticated).toHaveBeenCalledWith(login));
  expect(sent(2)).toEqual({ pendingToken: "p", role: "player", dateOfBirth: "2000-01-02", name: "Sam", transport: "bearer",
    acceptedTerms: true, termsVersion: "2026-12-v1" });
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith("courtside.google.pending");
});

it.each(["AGE_INELIGIBLE", "ROLE_INELIGIBLE", "CSRF_INVALID"])("discards the registration after %s", async (code) => {
  const { ageBlocked } = onAndroid(Response.json(pending, { status: 202 }));
  await fillRegistration("2000-01-02");
  fetchMock.mockResolvedValueOnce(failure(code, 403));
  vi.mocked(SecureStore.deleteItemAsync).mockClear();
  create();
  await waitFor(() => expect(screen.queryByText("Finish creating your account")).toBeNull());
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith("courtside.google.pending");
  expect(ageBlocked).toHaveBeenCalledTimes(code === "AGE_INELIGIBLE" ? 1 : 0);
});

it("blocks an under-13 birth date before sending it", async () => {
  const { ageBlocked } = onAndroid(Response.json(pending, { status: 202 }));
  await fillRegistration(`${new Date().getUTCFullYear() - 5}-01-01`);
  create();
  await waitFor(() => expect(ageBlocked).toHaveBeenCalled());
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Finish creating your account")).toBeNull();
});

it.each([
  ["ACCOUNT_LINK_REQUIRED", 409, /then link Google from your account settings/],
  ["GOOGLE_OAUTH_NOT_CONFIGURED", 503, /isn't available yet/],
])("explains %s", async (code, status, text) => {
  const { authenticated } = onAndroid(failure(code, status));
  expect(await screen.findByText(text)).toBeTruthy();
  expect(authenticated).not.toHaveBeenCalled();
});

it("finishes a web registration with the cookie and CSRF token only", async () => {
  window.history.replaceState(null, "", "/auth/google/complete");
  const { authenticated } = view();
  await fillRegistration("2000-01-02");
  fetchMock.mockResolvedValueOnce(Response.json({ csrfToken: "boot" }))
    .mockResolvedValueOnce(Response.json({ transport: "cookie", session: { ...session, csrfToken: "c" } }, { status: 201 }));
  create();
  await waitFor(() => expect(authenticated).toHaveBeenCalledWith({ transport: "bearer", accessToken: cookieSession, session: { ...session, csrfToken: "c" } }));
  const [, init] = fetchMock.mock.calls[1]!;
  expect(init.credentials).toBe("include");
  expect(init.headers["X-CSRF-Token"]).toBe("boot");
  expect(init.headers.Authorization).toBeUndefined();
  expect(sent(1)).toEqual({ role: "player", dateOfBirth: "2000-01-02", transport: "cookie", acceptedTerms: true, termsVersion: "2026-12-v1" });
});

it.each([
  ["?google_auth=sign-in&error=ACCOUNT_LINK_REQUIRED", /then link Google from your account settings/],
  ["?google_auth=complete", "Date of birth (YYYY-MM-DD)"],
])("handles the Google return a static host forwards as /%s", async (query, shown) => {
  window.history.replaceState(null, "", `/${query}`);
  view();
  if (typeof shown === "string") expect(await screen.findByLabelText(shown, { exact: false })).toBeTruthy();
  else expect(await screen.findByText(shown)).toBeTruthy();
  expect(window.location.search).toBe("");
});

it("explains an error the web callback returns with", async () => {
  window.history.replaceState(null, "", "/sign-in?error=ACCOUNT_LINK_REQUIRED");
  view();
  expect(await screen.findByText(/then link Google from your account settings/)).toBeTruthy();
  expect(window.location.pathname).toBe("/");
});

it.each([false, true])("ignores a Google answer that arrives after sign-in is left (pending: %s)", async (isPending) => {
  Platform.OS = "android";
  getIdToken.mockResolvedValue("idt");
  const exchange = Promise.withResolvers<Response>();
  fetchMock.mockResolvedValueOnce(started()).mockReturnValueOnce(exchange.promise);
  const { authenticated, unmount } = view();
  press();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  unmount();
  expect(cancel).toHaveBeenCalled();
  await act(async () => exchange.resolve(isPending ? Response.json(pending, { status: 202 }) : Response.json(login)));
  expect(authenticated).not.toHaveBeenCalled();
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

it.each([undefined, "soon", "2020-01-01T00:00:00Z"])("refuses a pending registration whose expiry is %s", async (expiresAt) => {
  onAndroid(Response.json({ ...pending, expiresAt }, { status: 202 }));
  expect(await screen.findByText("Something went wrong. Try again.")).toBeTruthy();
  expect(screen.queryByText("Finish creating your account")).toBeNull();
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

it.each([
  ["its expiry has passed before the timer fires", () => { vi.setSystemTime("2031-01-01T00:00:00Z"); }],
  ["its stored token is gone", () => { vi.mocked(SecureStore.getItemAsync).mockResolvedValue(null); }],
])("does not submit a registration when %s", async (_, lapse) => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
  try {
    onAndroid(Response.json(pending, { status: 202 }));
    await fillRegistration("2000-01-02");
    lapse();
    create();
    expect(await screen.findByText(/That Google sign-in expired/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("ends the session instead of signing in when completion answers after sign-in is left", async () => {
  const completion = Promise.withResolvers<Response>();
  const { authenticated, unmount } = onAndroid(Response.json(pending, { status: 202 }));
  await fillRegistration("2000-01-02");
  fetchMock.mockReturnValueOnce(completion.promise).mockResolvedValueOnce(new Response(null, { status: 204 }));
  create();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  unmount();
  await act(async () => completion.resolve(Response.json(login, { status: 201 })));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  expect(url(3)).toContain("/api/v1/auth/logout");
  expect(authenticated).not.toHaveBeenCalled();
});

it("refuses a web age denial without sending the birth date", async () => {
  window.history.replaceState(null, "", "/auth/google/complete");
  const { authenticated, ageBlocked } = view();
  await fillRegistration(`${new Date().getUTCFullYear() - 5}-01-01`);
  create();
  await waitFor(() => expect(ageBlocked).toHaveBeenCalled());
  expect(fetchMock).not.toHaveBeenCalled();
  expect(authenticated).not.toHaveBeenCalled();
  expect(screen.queryByText("Finish creating your account")).toBeNull();
  expect(localStorage.getItem("courtside.google.discarded")).toBe("1");
});

/** Presses Continue with Google on a browser that discarded a registration, then leaves the page. */
async function restartWebGoogle(probe: () => Promise<Response>) {
  localStorage.setItem("courtside.google.discarded", "1");
  const real = window.location, assign = vi.fn();
  vi.stubGlobal("location", { ...real, pathname: "/", search: "", assign });
  fetchMock.mockImplementationOnce(probe);
  const { unmount } = view();
  press();
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await act(async () => undefined);
  unmount();
  vi.stubGlobal("location", real);
  return assign;
}
const available = () => Promise.resolve(new Response(null, { status: 200 }));
function returnTo(path: string) {
  window.history.replaceState(null, "", path);
  view();
}

it("keeps the discard marker on starting, and clears it when that start's registration returns", async () => {
  expect(await restartWebGoogle(available)).toHaveBeenCalled();
  expect(localStorage.getItem("courtside.google.discarded")).toBe("1");
  returnTo("/auth/google/complete");
  expect(await screen.findByText("Finish creating your account")).toBeTruthy();
  expect(localStorage.getItem("courtside.google.discarded")).toBeNull();
});

it.each([
  ["the start failed", () => Promise.reject(new TypeError("offline")), () => undefined],
  ["Google sign-in returned an error first", available, () => { returnTo("/sign-in?error=OAUTH_CANCELLED"); cleanup(); }],
  ["the start is too old", available, () => { sessionStorage.setItem("courtside.google.started", String(Date.now() - 11 * 60 * 1000)); }],
])("keeps a discarded web registration refused when %s", async (_, probe, meanwhile) => {
  await restartWebGoogle(probe);
  meanwhile();
  returnTo("/auth/google/complete");
  expect(screen.queryByText("Finish creating your account")).toBeNull();
  expect(localStorage.getItem("courtside.google.discarded")).toBe("1");
});

it("does not reopen a cancelled web registration", async () => {
  window.history.replaceState(null, "", "/auth/google/complete");
  const first = view();
  expect(await screen.findByText("Finish creating your account")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  first.unmount();
  window.history.replaceState(null, "", "/auth/google/complete");
  view();
  expect(screen.queryByText("Finish creating your account")).toBeNull();
});

it("hides Google sign-in and any pending registration while age-blocked", () => {
  window.history.replaceState(null, "", "/auth/google/complete");
  view(true);
  expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
  expect(screen.queryByText("Finish creating your account")).toBeNull();
});
