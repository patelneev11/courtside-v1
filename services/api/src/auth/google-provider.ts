import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../schemas/auth.js";

export type GoogleCodeExchange = { code: string; codeVerifier: string; redirectUri: string; platform?: "ios" };
type WebConfig = { clientId: string; clientSecret: string; redirectUri: string };
type MobileConfig = { clientId: string; redirectUris: string[] };
type GoogleConfig = {
  web?: WebConfig;
  mobile: { ios?: MobileConfig; idTokenAudiences: Partial<Record<"ios" | "android", string>> };
};
export type GoogleOAuth = {
  config: GoogleConfig;
  exchangeCode(input: GoogleCodeExchange): Promise<string>;
  verifyIdToken(token: string): Promise<unknown>;
};

const jwks = z.object({ keys: z.array(z.object({
  kid: z.string(), kty: z.literal("RSA"), alg: z.literal("RS256"), use: z.literal("sig"),
  n: z.string().min(1), e: z.string().min(1),
})) });
const jwtHeader = z.object({ kid: z.string().min(1), alg: z.literal("RS256") });
const tokenResponse = z.object({ id_token: z.string().min(1).max(8192) });
const jwtParts = /^([\w-]+)\.([\w-]+)\.([\w-]+)$/;
const splitList = (value: string | undefined) => value?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];

export function createGoogleOAuth(
  origin: string, env = process.env, fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): GoogleOAuth | undefined {
  const clientId = env.GOOGLE_CLIENT_ID?.trim() || undefined;
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const iosClientId = env.GOOGLE_IOS_CLIENT_ID?.trim() || undefined;
  const iosAudience = env.GOOGLE_IOS_ID_TOKEN_AUDIENCE?.trim() || iosClientId || clientId;
  if (iosAudience && iosAudience !== iosClientId && iosAudience !== clientId) {
    throw new Error("GOOGLE_IOS_ID_TOKEN_AUDIENCE must match GOOGLE_IOS_CLIENT_ID or GOOGLE_CLIENT_ID.");
  }
  const config: GoogleConfig = {
    web: clientId && clientSecret ? {
      clientId, clientSecret,
      redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI?.trim() || new URL("/api/v1/auth/google/callback", origin).href,
    } : undefined,
    mobile: {
      ios: iosClientId ? { clientId: iosClientId, redirectUris: splitList(env.GOOGLE_IOS_REDIRECT_URIS) } : undefined,
      idTokenAudiences: { ios: iosAudience, android: clientId },
    },
  };
  if (!iosClientId && !clientId) return;
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  let loading: Promise<void> | undefined;

  async function fetchJson(url: string, init?: RequestInit) {
    try {
      const response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!response.ok && init?.method === "POST" && response.status >= 400 && response.status < 500
        && response.status !== 429) throw new ApiError("OAUTH_CODE_EXCHANGE_FAILED");
      if (!response.ok) throw new ApiError("GOOGLE_OAUTH_UNAVAILABLE");
      return await response.json() as unknown;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("GOOGLE_OAUTH_UNAVAILABLE");
    }
  }

  async function refreshKeys() {
    try {
      const parsed = jwks.parse(await fetchJson("https://www.googleapis.com/oauth2/v3/certs"));
      keys = new Map(parsed.keys.map(({ kid, kty, n, e }) => [kid, createPublicKey({ key: { kty, n, e }, format: "jwk" })]));
      if (!keys.size) throw new ApiError("GOOGLE_OAUTH_UNAVAILABLE");
      fetchedAt = Date.now();
    } catch {
      throw new ApiError("GOOGLE_OAUTH_UNAVAILABLE");
    }
  }

  return {
    config,
    async exchangeCode({ code, codeVerifier, redirectUri, platform }) {
      const client = platform ? config.mobile[platform] : config.web;
      if (!client) throw new ApiError("GOOGLE_OAUTH_NOT_CONFIGURED");
      const body = new URLSearchParams({
        grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: redirectUri,
        client_id: client.clientId,
      });
      if (!platform && config.web) body.set("client_secret", config.web.clientSecret);
      const result = tokenResponse.safeParse(await fetchJson("https://oauth2.googleapis.com/token", { method: "POST", body }));
      if (!result.success) throw new ApiError("OAUTH_CODE_EXCHANGE_FAILED");
      return result.data.id_token;
    },
    async verifyIdToken(token) {
      const segments = token.length <= 8192 ? jwtParts.exec(token) : null;
      if (!segments) throw new ApiError("GOOGLE_TOKEN_INVALID");
      const [, header, payload, signature] = segments;
      let kid: string;
      try {
        ({ kid } = jwtHeader.parse(JSON.parse(Buffer.from(header, "base64url").toString("utf8"))));
      } catch {
        throw new ApiError("GOOGLE_TOKEN_INVALID");
      }
      const age = Date.now() - fetchedAt;
      if (!keys.size || age >= 300_000 || (!keys.has(kid) && age >= 30_000)) {
        loading ??= refreshKeys().finally(() => { loading = undefined; });
        await loading;
      }
      const key = keys.get(kid);
      if (!key || !verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, "base64url"))) {
        throw new ApiError("GOOGLE_TOKEN_INVALID");
      }
      try {
        return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
      } catch {
        throw new ApiError("GOOGLE_TOKEN_INVALID");
      }
    },
  };
}
