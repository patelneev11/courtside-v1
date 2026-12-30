import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@courtside/ui/native";
import { Linking, Platform } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startGoogleSignIn } from "../auth/google-oauth";
import { sha256Base64Url } from "../auth/sha256";
import { SignInScreen } from "../screens/SignInScreen";

const fetchMock = vi.fn();
const account = { id: "u", name: "Sam", email: "sam@example.com", emailVerified: null, roles: ["player"], image: null,
  isMinor: false, createdAt: "2030-01-01T00:00:00Z", updatedAt: "2030-01-01T00:00:00Z" };
const login = { transport: "bearer", accessToken: "t", session: { account, expiresAt: "2030-01-01T00:00:00Z" } };
const pending = { status: "pending_registration", pendingToken: "p", expiresAt: "2030-01-01T00:00:00Z",
  prefill: { email: "sam@example.com", name: "Sam", image: null } };
const failure = (code: string, status: number) => Response.json({ error: { code, message: code, details: {} } }, { status });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EXPO_PUBLIC_API_URL", "https://sandbox.example.com");
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

function returnFromGoogle(response: Response) {
  fetchMock.mockResolvedValueOnce(response);
  window.sessionStorage.setItem("courtside.google", JSON.stringify({ state: "s", nonce: "n" }));
  window.location.hash = "#id_token=idt&state=s";
  const authenticated = vi.fn(async () => undefined);
  render(<ThemeProvider mode="light"><SignInScreen initialEmail="" accountCreated={false} onAuthenticated={authenticated} onSwitch={vi.fn()} /></ThemeProvider>);
  return authenticated;
}
const sent = (call: number) => JSON.parse(fetchMock.mock.calls[call]![1].body);

// Expected value from `openssl dgst -sha256`.
it("computes the PKCE S256 challenge", () => {
  expect(sha256Base64Url("dBjftJeZ4CVP-mB92K27uhbUJU1gwzMTrSDw1YDBKjk")).toBe("GaNY_2CLuv0tOAhWRuy-k6NFJjHGaK4rqaMpyaV1umY");
});

it("sends web sign-in back to the root page", () => {
  vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "web.apps.googleusercontent.com");
  const assign = vi.fn();
  vi.stubGlobal("window", { location: { origin: "https://app.example", assign }, sessionStorage: { setItem: vi.fn() } });
  expect(startGoogleSignIn(vi.fn(), vi.fn())).toBe(true);
  expect(new URL(assign.mock.calls[0]![0]).searchParams.get("redirect_uri")).toBe("https://app.example/");
});

it("uses the reversed client ID redirect on Android", async () => {
  vi.stubEnv("EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID", "123-abc.apps.googleusercontent.com");
  const redirect = "com.googleusercontent.apps.123-abc:/oauthredirect";
  const platform = Platform.OS;
  Platform.OS = "android";
  const open = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  let reply: (event: { url: string }) => void = () => {};
  const listen = vi.spyOn(Linking, "addEventListener").mockImplementation((_, listener) => {
    reply = listener as typeof reply;
    return { remove: vi.fn() } as unknown as ReturnType<typeof Linking.addEventListener>;
  });
  try {
    fetchMock.mockResolvedValueOnce(Response.json({ id_token: "idt" }));
    const credential = vi.fn();
    expect(startGoogleSignIn(credential, vi.fn())).toBe(true);
    const request = new URL(open.mock.calls[0]![0]).searchParams;
    expect(request.get("redirect_uri")).toBe(redirect);
    reply({ url: `${redirect}?code=c&state=${request.get("state")}` });
    await waitFor(() => expect(credential).toHaveBeenCalledWith({ idToken: "idt", nonce: request.get("nonce") }));
    expect(new URLSearchParams(fetchMock.mock.calls[0]![1].body).get("redirect_uri")).toBe(redirect);
  } finally {
    Platform.OS = platform;
    open.mockRestore();
    listen.mockRestore();
  }
});

it("says Google sign-in is unavailable without a client ID", () => {
  render(<ThemeProvider mode="light"><SignInScreen initialEmail="" accountCreated={false} onAuthenticated={vi.fn()} onSwitch={vi.fn()} /></ThemeProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(screen.getByText(/Google sign-in isn't available yet/)).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("signs an existing account in with the returned ID token", async () => {
  const authenticated = returnFromGoogle(Response.json(login));
  await waitFor(() => expect(authenticated).toHaveBeenCalledWith(login));
  expect(String(fetchMock.mock.calls[0]![0])).toContain("/api/v1/auth/google/mobile");
  expect(sent(0)).toEqual({ mode: "id_token", idToken: "idt", nonce: "n" });
});

it("collects age, role and terms before creating a new Google account", async () => {
  const authenticated = returnFromGoogle(Response.json(pending, { status: 202 }));
  expect(await screen.findByText("Finish creating your account")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(screen.getByText("Enter your date of birth.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Date of birth (YYYY-MM-DD)", { exact: false }), { target: { value: "2000-01-02" } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(screen.getByText("Accept the Terms and Privacy Policy to continue.")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox"));
  fetchMock.mockResolvedValueOnce(failure("ROLE_INELIGIBLE", 403));
  fireEvent.click(screen.getByRole("button", { name: "I'm a coach" }));
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByText("You must be at least 18 to create a coach account.")).toBeTruthy();
  fetchMock.mockResolvedValueOnce(Response.json(login, { status: 201 }));
  fireEvent.click(screen.getByRole("button", { name: "I'm a player" }));
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  await waitFor(() => expect(authenticated).toHaveBeenCalledWith(login));
  expect(sent(2)).toEqual({ pendingToken: "p", role: "player", dateOfBirth: "2000-01-02", name: "Sam", transport: "bearer", acceptedTerms: true });
});

it.each([
  ["ACCOUNT_LINK_REQUIRED", 409, /Sign in with your password instead/],
  ["GOOGLE_OAUTH_NOT_CONFIGURED", 503, /isn't available yet/],
])("explains %s", async (code, status, text) => {
  const authenticated = returnFromGoogle(failure(code, status));
  expect(await screen.findByText(text)).toBeTruthy();
  expect(authenticated).not.toHaveBeenCalled();
});
