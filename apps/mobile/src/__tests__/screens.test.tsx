import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";

vi.mock("@expo-google-fonts/inter", () => ({
  Inter_400Regular: 1,
  Inter_600SemiBold: 2,
  Inter_700Bold: 3,
  useFonts: () => [true, null],
}));
vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: PropsWithChildren) => children,
  SafeAreaView: ({ children }: PropsWithChildren) => <div style={{ flex: 1 }}>{children}</div>,
}));

const fetchMock = vi.fn<typeof fetch>();
const user = { id: "user-1", name: "Casey Lee", email: "casey@example.com", role: "coach" };
const session = { user, token: "test-session" };
const button = (name: string) => screen.getByRole("button", { name });
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(`${label}, required`), { target: { value } });
const goToSignIn = () => fireEvent.click(button("Already have an account? Sign in"));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("light"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(),
  })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("mobile authentication", () => {
  it("validates an empty sign-up and mismatched passwords without calling the API", () => {
    render(<App />);
    fireEvent.click(button("Create account"));
    expect(screen.getByText("Enter your full name.")).toBeTruthy();
    expect(screen.getByText("Enter your email address.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(screen.getByText("Confirm your password.")).toBeTruthy();
    fill("Full name", user.name);
    fill("Email", user.email);
    fill("Password", "tennis-password");
    fill("Confirm password", "wrong-password");
    fireEvent.click(button("Create account"));
    expect(screen.getByText("Passwords must match.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("submits the selected role and renders pending and server validation states", async () => {
    const response = Promise.withResolvers<Response>();
    fetchMock.mockReturnValue(response.promise);
    render(<App />);
    fill("Full name", ` ${user.name} `);
    fill("Email", user.email);
    fill("Password", "tennis-password");
    fill("Confirm password", "tennis-password");
    fireEvent.click(screen.getByRole("radio", { name: "Coach" }));
    expect(screen.getByRole("radio", { name: "Coach" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(button("Create account"));
    expect(button("Creating account…").getAttribute("aria-disabled")).toBe("true");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/sign-up$/), expect.objectContaining({
      body: JSON.stringify({ name: user.name, email: user.email, password: "tennis-password", role: "coach" }),
    }));
    response.resolve(Response.json({
      code: "EMAIL_TAKEN", message: "Could not create your account.", fieldErrors: { email: ["Already registered."] },
    }, { status: 409 }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not create your account.");
    expect(screen.getByText("Already registered.")).toBeTruthy();
    expect(button("Create account").getAttribute("aria-disabled")).not.toBe("true");

    fill("Email", "new@example.com");
    expect(screen.queryByText("Already registered.")).toBeNull();
    fetchMock.mockResolvedValue(Response.json(session, { status: 201 }));
    fireEvent.click(button("Create account"));
    expect(await screen.findByText("Welcome to Courtside")).toBeTruthy();
  });

  it("switches between the two screens", () => {
    render(<App />);
    goToSignIn();
    expect(screen.getByText("Welcome back")).toBeTruthy();
    fireEvent.click(button("New to Courtside? Sign up"));
    expect(screen.getByText("Create your account")).toBeTruthy();
  });

  it("validates sign-in, shows a failed request, then signs in and out", async () => {
    render(<App />);
    goToSignIn();
    fill("Email", "invalid");
    fireEvent.click(button("Sign in"));
    expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    fill("Email", user.email);
    fill("Password", "tennis-password");
    fetchMock.mockResolvedValueOnce(Response.json({
      code: "INVALID_CREDENTIALS", message: "Email or password is incorrect.",
    }, { status: 401 }));
    fireEvent.click(button("Sign in"));
    expect((await screen.findByRole("alert")).textContent).toBe("Email or password is incorrect.");

    fetchMock.mockResolvedValueOnce(Response.json(session));
    fireEvent.click(button("Sign in"));
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/sign-in$/), expect.objectContaining({
      body: JSON.stringify({ email: user.email, password: "tennis-password" }),
    }));
    expect(await screen.findByText(user.name)).toBeTruthy();
    expect(screen.getByText(user.email)).toBeTruthy();
    expect(screen.getByText("Coach")).toBeTruthy();

    fetchMock.mockResolvedValueOnce(Response.json({ message: "Could not sign out." }, { status: 503 }));
    fireEvent.click(button("Sign out"));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not sign out.");
    expect(screen.getByText(user.name)).toBeTruthy();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fireEvent.click(button("Sign out"));
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/sign-out$/), expect.objectContaining({
      headers: { Accept: "application/json", Authorization: "Bearer test-session" },
    }));
    await waitFor(() => expect(screen.getByText("Welcome back")).toBeTruthy());
  });

  it("switches between Day and Night Session colors", () => {
    render(<App />);
    const input = screen.getByLabelText("Email, required");
    expect(getComputedStyle(input).backgroundColor).toBe("rgb(249, 249, 247)");
    fireEvent.click(button("Night Session"));
    expect(getComputedStyle(input).backgroundColor).toBe("rgb(17, 19, 21)");
    fireEvent.click(button("Day Session"));
    expect(getComputedStyle(input).backgroundColor).toBe("rgb(249, 249, 247)");
  });
});
