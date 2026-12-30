import { Platform } from "react-native";
import type { GoogleCredential } from "../auth/google-oauth";
import { apiRequest } from "./client";
import { ApiError, bearerLogin, cookieRequest, type BearerLogin, type SignUpRole } from "./auth";

export type PendingGoogle = {
  status: "pending_registration"; pendingToken: string; expiresAt: string;
  prefill: { email: string; name: string | null; image: string | null };
};

export async function startGoogleMobile(platform: "ios" | "android", mode: "id_token" | "pkce") {
  const { status, data } = await apiRequest<{ nonce?: string }>("/auth/google/mobile/start", { method: "POST", body: { platform, mode } });
  if (typeof data?.nonce !== "string" || !data.nonce) throw new ApiError(status, "INVALID_SESSION", "Invalid Google sign-in start.");
  return { nonce: data.nonce };
}

export async function exchangeGoogle(credential: GoogleCredential): Promise<BearerLogin | PendingGoogle> {
  const response = await apiRequest("/auth/google/mobile", { method: "POST", body: credential });
  if (response.status !== 202) return bearerLogin(response);
  const pending = response.data as PendingGoogle | null;
  if (pending?.status !== "pending_registration" || typeof pending.pendingToken !== "string" || typeof pending.prefill?.email !== "string") {
    throw new ApiError(response.status, "INVALID_SESSION", "Invalid pending registration response.");
  }
  // Without a readable expiry the pending credential is only kept briefly.
  return Number.isFinite(Date.parse(pending.expiresAt)) ? pending
    : { ...pending, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() };
}

/** Without a `pendingToken` this is the web flow, where the pending registration lives in a cookie. */
export async function completeGoogle(input: { pendingToken?: string; role: SignUpRole; dateOfBirth: string; name?: string }) {
  const termsVersion = process.env.EXPO_PUBLIC_TERMS_VERSION?.trim();
  if (!termsVersion) throw new ApiError(503, "GOOGLE_OAUTH_NOT_CONFIGURED", "The published Terms version isn't set.");
  const body = { ...input, acceptedTerms: true, termsVersion };
  if (Platform.OS === "web") return cookieRequest("/auth/google/complete", body);
  return bearerLogin(await apiRequest("/auth/google/complete", { method: "POST", body: { ...body, transport: "bearer" } }));
}
