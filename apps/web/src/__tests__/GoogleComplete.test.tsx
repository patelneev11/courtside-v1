import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Page from "@/app/auth/google/complete/page";
import { GoogleComplete } from "@/components/GoogleComplete";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

function mockFetch(response: Response | Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ csrfToken: "token" }))
    .mockImplementationOnce(async () => response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const success = (isMinor: boolean) => Response.json({ transport: "cookie", session: { account: { isMinor } } }, { status: 201 });
const submit = () => screen.getByRole<HTMLButtonElement>("button", { name: "Create account" });
const policyUrl = "https://legal.example.test/courtside";
beforeEach(() => vi.stubEnv("NEXT_PUBLIC_TERMS_PRIVACY_URL", policyUrl));

async function fill(user: ReturnType<typeof userEvent.setup>, role = "Player", date = "2000-02-03") {
  await user.click(screen.getByRole("radio", { name: role }));
  fireEvent.change(screen.getByLabelText(/date of birth/i), { target: { value: date } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.setSystemTime(vi.getRealSystemTime());
  router.replace.mockClear();
  sessionStorage.clear();
});

it("requires a role, date of birth and explicit consent before sending", async () => {
  const fetch = mockFetch(success(false));
  render(<GoogleComplete termsVersion="v1" />);
  const user = userEvent.setup();
  expect(submit().form?.checkValidity()).toBe(false);
  await fill(user);
  expect(submit().form?.checkValidity()).toBe(false);
  await user.click(submit());
  expect(fetch).not.toHaveBeenCalled();
});

it("submits a 13–17 player with the configured policy and a safe saved return path", async () => {
  vi.stubEnv("NEXT_PUBLIC_TERMS_VERSION", "published-v2");
  const fetch = mockFetch(success(true));
  sessionStorage.setItem("courtside:google:returnTo", "/book?tab=coaches");
  render(await Page({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: /policy \(version published-v2\)/i }).getAttribute("href")).toBe(policyUrl);
  const user = userEvent.setup();
  const teenDob = `${new Date().getUTCFullYear() - 16}-01-02`;
  await fill(user, "Player", teenDob);
  await user.type(screen.getByRole("textbox", { name: /display name/i }), " Sam ");
  await user.click(screen.getByRole("checkbox", { name: /accept the terms and privacy policy/i }));
  await user.click(submit());
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/book?tab=coaches"));
  expect(JSON.parse(fetch.mock.calls[1][1]?.body as string)).toEqual({
    transport: "cookie", role: "player", dateOfBirth: teenDob, acceptedTerms: true, termsVersion: "published-v2", name: "Sam",
  });
  expect(sessionStorage.length).toBe(0);
});

it.each([undefined, "  "])("blocks completion when the active policy version is unavailable (%s)", async (version) => {
  vi.stubEnv("NEXT_PUBLIC_TERMS_VERSION", version);
  const fetch = mockFetch(success(false));
  render(await Page({ searchParams: Promise.resolve({ returnTo: "//other.example" }) }));
  expect(screen.getByRole("alert").textContent).toContain("Policy are unavailable");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([["Player", 13, "at least 13"], ["Coach", 18, "18 or older"]])(
  "rejects a %s one day before the UTC age threshold without a request", async (role, minimum, message) => {
    vi.setSystemTime(new Date("2026-07-04T23:59:59Z"));
    const fetch = mockFetch(success(false));
    render(<GoogleComplete termsVersion="published-v2" />);
    const user = userEvent.setup();
    await fill(user, role, `${2026 - minimum}-07-05`);
    await user.click(screen.getByRole("checkbox"));
    await user.click(submit());
    expect(screen.getByText(new RegExp(`^You must be ${message}`))).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("allows a coach on their UTC eighteenth birthday and defaults to /home", async () => {
  vi.setSystemTime(new Date("2026-07-04T00:00:00Z"));
  const fetch = mockFetch(success(false));
  render(<GoogleComplete termsVersion="published-v2" returnTo="//other.example" />);
  const user = userEvent.setup();
  await fill(user, "Coach", "2008-07-04");
  await user.click(screen.getByRole("checkbox"));
  await user.click(submit());
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/home"));
  expect(JSON.parse(fetch.mock.calls[1][1]?.body as string)).toEqual({
    transport: "cookie", role: "coach", dateOfBirth: "2008-07-04", acceptedTerms: true, termsVersion: "published-v2",
  });
});

it("keeps the submit button disabled while creating the account", async () => {
  mockFetch(new Promise<Response>(() => {}));
  render(<GoogleComplete termsVersion="v1" />);
  const user = userEvent.setup();
  await fill(user);
  await user.click(screen.getByRole("checkbox"));
  await user.click(submit());
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /creating account/i }).disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toContain("Creating your account");
});

it.each([
  ["AGE_INELIGIBLE", "at least 13", 403],
  ["ROLE_INELIGIBLE", "18 or older to sign up as a coach", 403],
  ["PENDING_TOKEN_INVALID", "session is no longer valid", 400],
])("explains %s and offers a fresh start", async (code, message, status) => {
  mockFetch(Response.json({ error: { code } }, { status }));
  render(<GoogleComplete termsVersion="v1" />);
  const user = userEvent.setup();
  await fill(user);
  await user.click(screen.getByRole("checkbox"));
  await user.click(submit());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(message));
  expect(screen.getByRole("link", { name: "Back to sign in" }).getAttribute("href")).toBe("/sign-in");
  expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
});

it("leaves the form available after a retryable error", async () => {
  mockFetch(Response.json({ error: { code: "CSRF_INVALID" } }, { status: 403 }));
  render(<GoogleComplete termsVersion="v1" />);
  const user = userEvent.setup();
  await fill(user);
  await user.click(screen.getByRole("checkbox"));
  await user.click(submit());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("cookies enabled"));
  expect(submit().disabled).toBe(false);
});
