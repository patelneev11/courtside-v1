import type { Account, BearerLogin, Session } from "../api/auth";

export const dateOfBirth = "1996-02-29";

export const account: Account = {
  id: "b2f03a21-e86c-4d3d-9087-f021fd7b00f4",
  name: "Casey Lee",
  email: "casey@example.com",
  roles: ["coach"],
  emailVerified: null,
  image: null,
  isMinor: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
export const session: Session = { account, expiresAt: "2027-01-01T00:00:00Z" };
export const login: BearerLogin = { transport: "bearer", session, accessToken: "test-session" };

export function apiError(code: string, status: number, details = {}) {
  return Response.json({ error: { code, message: "Untrusted server diagnostic", details, requestId: "req-1" } }, { status });
}
