import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthForm } from "@/components/AuthForm";

const origin = "http://localhost:3000";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const csrf = () => json({ csrfToken: "token" });
const signedIn = () => json({ url: `${origin}/sign-in` });

function mockFetch(...responses: Array<Response | Promise<Response> | Error>) {
  const mock = vi.fn<typeof fetch>();
  for (const response of responses) {
    if (response instanceof Error) mock.mockRejectedValueOnce(response);
    else mock.mockImplementationOnce(async () => response);
  }
  vi.stubGlobal("fetch", mock);
  return mock;
}

async function submit(button: string, email = "player@example.test", password = "correct horse") {
  const user = userEvent.setup();
  if (email) await user.type(screen.getByLabelText(/email/i), email);
  if (password) await user.type(screen.getByLabelText(/password/i), password);
  await user.click(screen.getByRole("button", { name: new RegExp(button) }));
}

const input = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  ["sign-up", "Create account", "Sign in", "/sign-in"],
  ["sign-in", "Sign in", "Create an account", "/sign-up"],
] as const)("%s", (mode, button, linkLabel, href) => {
  it("starts empty and links to the other screen", () => {
    render(<AuthForm mode={mode} />);
    expect(input(/email/i).value).toBe("");
    expect(input(/password/i).value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("link", { name: linkLabel }).getAttribute("href")).toBe(href);
  });

  it("validates empty fields without calling the API", async () => {
    const fetchMock = mockFetch();
    render(<AuthForm mode={mode} />);
    await submit(button, "", "");
    expect(screen.getByText("Enter your email.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(document.activeElement).toBe(input(/email/i));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed email", async () => {
    const fetchMock = mockFetch();
    render(<AuthForm mode={mode} />);
    await submit(button, "not-an-email");
    expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("disables the form while loading", async () => {
    const fetchMock = mockFetch(new Promise<Response>(() => {}));
    render(<AuthForm mode={mode} />);
    await submit(button);
    const busy = screen.getByRole("button") as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(input(/email/i).disabled).toBe(true);
    expect(input(/password/i).disabled).toBe(true);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the input and allows retry after a network failure", async () => {
    mockFetch(new TypeError("offline"));
    render(<AuthForm mode={mode} />);
    await submit(button);
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong. Please try again.");
    expect(input(/email/i).value).toBe("player@example.test");
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("sign-in results", () => {
  it("sends the Auth.js credentials request and shows success", async () => {
    const fetchMock = mockFetch(csrf(), signedIn());
    render(<AuthForm mode="sign-in" />);
    await submit("Sign in", " player@example.test ");
    expect((await screen.findByRole("status")).textContent).toBe("You’re signed in.");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/v1/auth/csrf", "/api/v1/auth/callback/credentials"]);
    const body = fetchMock.mock.calls[1][1]?.body as URLSearchParams;
    expect(Object.fromEntries(body)).toMatchObject({ csrfToken: "token", email: "player@example.test", password: "correct horse" });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    [json({ url: `${origin}/api/v1/auth/signin?error=CredentialsSignin&code=credentials` }), "Email or password is incorrect."],
    [json({ url: `${origin}/api/v1/auth/signin?error=MissingCSRF` }), "Something went wrong. Please try again."],
    [json({}, 429), "Too many attempts. Wait a few minutes, then try again."],
    [new Response("Internal Server Error", { status: 500 }), "Something went wrong. Please try again."],
  ])("shows an error for a failed callback %#", async (response, message) => {
    mockFetch(csrf(), response);
    render(<AuthForm mode="sign-in" />);
    await submit("Sign in");
    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });
});

describe("sign-up results", () => {
  it("creates the account, signs in and shows success", async () => {
    const fetchMock = mockFetch(json({}, 201), csrf(), signedIn());
    render(<AuthForm mode="sign-up" />);
    await submit("Create account");
    expect((await screen.findByRole("status")).textContent).toBe("Your account is ready and you’re signed in.");
    expect(screen.queryByRole("link")).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/accounts");
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({ email: "player@example.test", password: "correct horse" });
  });

  it("asks the user to sign in when the account exists but automatic sign-in fails", async () => {
    mockFetch(json({}, 201), new TypeError("offline"));
    render(<AuthForm mode="sign-up" />);
    await submit("Create account");
    expect((await screen.findByRole("status")).textContent).toBe("Your account was created. Sign in to continue.");
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
  });

  it.each([
    ["email_taken", 409, "An account with this email already exists. Sign in instead."],
    ["validation_error", 400, "Check your email and password, then try again."],
    ["rate_limited", 429, "Too many attempts. Wait a few minutes, then try again."],
  ])("explains %s", async (code, status, message) => {
    mockFetch(json({ error: { code } }, status));
    render(<AuthForm mode="sign-up" />);
    await submit("Create account");
    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });
});
