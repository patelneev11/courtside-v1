import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../schemas/auth.js";

export type GoogleCodeExchange = { code: string; codeVerifier: string; redirectUri: string; clientId?: string };
type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  mobileClientIds: string[];
  mobileRedirectUris: string[];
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
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return;
  const mobileClientIds = splitList(env.GOOGLE_MOBILE_CLIENT_IDS);
  const config = {
    clientId, clientSecret,
    redirectUri: env.GOOGLE_REDIRECT_URI?.trim() || new URL("/api/v1/auth/google/callback", origin).href,
    mobileClientIds: mobileClientIds.length ? mobileClientIds : [clientId],
    mobileRedirectUris: splitList(env.GOOGLE_MOBILE_REDIRECT_URIS),
  };
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  let loading: Promise<void> | undefined;

  async function fetchJson(url: string, init?: RequestInit) {
    try {
      const response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (response.status === 400 && init?.method === "POST") throw new ApiError("OAUTH_TOKEN_INVALID");
      if (!response.ok) throw new ApiError("OAUTH_PROVIDER_UNAVAILABLE");
      return await response.json() as unknown;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("OAUTH_PROVIDER_UNAVAILABLE");
    }
  }

  async function refreshKeys() {
    try {
      const parsed = jwks.parse(await fetchJson("https://www.googleapis.com/oauth2/v3/certs"));
      keys = new Map(parsed.keys.map(({ kid, kty, n, e }) => [kid, createPublicKey({ key: { kty, n, e }, format: "jwk" })]));
      if (!keys.size) throw new ApiError("OAUTH_PROVIDER_UNAVAILABLE");
      fetchedAt = Date.now();
    } catch {
      throw new ApiError("OAUTH_PROVIDER_UNAVAILABLE");
    }
  }

  return {
    config,
    async exchangeCode({ code, codeVerifier, redirectUri, clientId: exchangeClientId = clientId }) {
      const body = new URLSearchParams({
        grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: redirectUri,
        client_id: exchangeClientId,
      });
      if (exchangeClientId === clientId) body.set("client_secret", clientSecret);
      const result = tokenResponse.safeParse(await fetchJson("https://oauth2.googleapis.com/token", { method: "POST", body }));
      if (!result.success) throw new ApiError("OAUTH_TOKEN_INVALID");
      return result.data.id_token;
    },
    async verifyIdToken(token) {
      const segments = token.length <= 8192 ? jwtParts.exec(token) : null;
      if (!segments) throw new ApiError("OAUTH_TOKEN_INVALID");
      const [, header, payload, signature] = segments;
      let kid: string;
      try {
        ({ kid } = jwtHeader.parse(JSON.parse(Buffer.from(header, "base64url").toString("utf8"))));
      } catch {
        throw new ApiError("OAUTH_TOKEN_INVALID");
      }
      const age = Date.now() - fetchedAt;
      if (!keys.size || age >= 300_000 || (!keys.has(kid) && age >= 30_000)) {
        loading ??= refreshKeys().finally(() => { loading = undefined; });
        await loading;
      }
      const key = keys.get(kid);
      if (!key || !verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, "base64url"))) {
        throw new ApiError("OAUTH_TOKEN_INVALID");
      }
      try {
        return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
      } catch {
        throw new ApiError("OAUTH_TOKEN_INVALID");
      }
    },
  };
}
