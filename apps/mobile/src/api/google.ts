import { apiRequest } from "./client";
import { ApiError, bearerLogin, type BearerLogin, type SignUpRole } from "./auth";

export type PendingGoogle = {
  status: "pending_registration"; pendingToken: string; expiresAt: string;
  prefill: { email: string; name: string | null; image: string | null };
};

export async function exchangeGoogle(idToken: string, nonce: string): Promise<BearerLogin | PendingGoogle> {
  const response = await apiRequest("/auth/google/mobile", { method: "POST", body: { mode: "id_token", idToken, nonce } });
  if (response.status !== 202) return bearerLogin(response);
  const pending = response.data as PendingGoogle | null;
  if (pending?.status !== "pending_registration" || typeof pending.pendingToken !== "string" || typeof pending.prefill?.email !== "string") {
    throw new ApiError(response.status, "INVALID_SESSION", "Invalid pending registration response.");
  }
  return pending;
}

export async function completeGoogle(input: { pendingToken: string; role: SignUpRole; dateOfBirth: string; name?: string }) {
  return bearerLogin(await apiRequest("/auth/google/complete", {
    method: "POST", body: { ...input, transport: "bearer", acceptedTerms: true },
  }));
}
