import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createGoogleOAuth } from "../../src/auth/google-provider.js";

const origin = "https://api.example.test";
const secret = randomBytes(32).toString("base64url");
const env = { GOOGLE_CLIENT_ID: "test-web", GOOGLE_CLIENT_SECRET: secret };
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = "test-key";
const keys = { keys: [{ ...publicKey.export({ format: "jwk" }), kid, kty: "RSA", alg: "RS256", use: "sig" }] };
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const payload = { sub: "subject", email: "player@example.test" };

function signedToken(header = { alg: "RS256", kid }, claims = payload) {
  const message = `${encode(header)}.${encode(claims)}`;
  return `${message}.${sign("RSA-SHA256", Buffer.from(message), privateKey).toString("base64url")}`;
}

describe("Google provider", () => {
  it("requires both web credentials but only the web client ID for Android ID tokens", () => {
    expect(createGoogleOAuth(origin, {})).toBeUndefined();
    expect(createGoogleOAuth(origin, { ...env, GOOGLE_CLIENT_SECRET: "  " })?.config).toMatchObject({
      web: undefined, mobile: { idTokenAudiences: { ios: env.GOOGLE_CLIENT_ID, android: env.GOOGLE_CLIENT_ID } },
    });
    expect(createGoogleOAuth(origin, { ...env, GOOGLE_CLIENT_ID: "" })).toBeUndefined();
    expect(createGoogleOAuth(origin, env)?.config).toMatchObject({
      web: { clientId: env.GOOGLE_CLIENT_ID, redirectUri: `${origin}/api/v1/auth/google/callback` },
    });
    expect(createGoogleOAuth(origin, { ...env,
      GOOGLE_OAUTH_REDIRECT_URI: "https://web.example.test/api/v1/auth/google/callback",
      GOOGLE_IOS_CLIENT_ID: " native-ios ",
      GOOGLE_IOS_REDIRECT_URIS: " com.example.ios:/oauth, com.example.ios:/oauth2 ",
      GOOGLE_ANDROID_CLIENT_ID: "native-android",
      GOOGLE_ANDROID_REDIRECT_URIS: "com.example.android:/oauth",
    })?.config).toMatchObject({
      web: { redirectUri: "https://web.example.test/api/v1/auth/google/callback" },
      mobile: {
        ios: { clientId: "native-ios", redirectUris: ["com.example.ios:/oauth", "com.example.ios:/oauth2"] },
        idTokenAudiences: { ios: "native-ios", android: env.GOOGLE_CLIENT_ID },
      },
    });
    expect(createGoogleOAuth(origin, { ...env, GOOGLE_IOS_CLIENT_ID: "native-ios",
      GOOGLE_IOS_ID_TOKEN_AUDIENCE: env.GOOGLE_CLIENT_ID })?.config.mobile).toMatchObject({
      ios: { clientId: "native-ios" }, idTokenAudiences: { ios: env.GOOGLE_CLIENT_ID, android: env.GOOGLE_CLIENT_ID },
    });
    expect(() => createGoogleOAuth(origin, { ...env, GOOGLE_IOS_ID_TOKEN_AUDIENCE: "unrelated-client" }))
      .toThrow("GOOGLE_IOS_ID_TOKEN_AUDIENCE");
  });

  it("only returns claims signed by a known Google RSA key and caches fetched keys", async () => {
    const fetcher = vi.fn(async () => Response.json(keys));
    const provider = createGoogleOAuth(origin, env, fetcher)!;
    const valid = signedToken();
    expect(await provider.verifyIdToken(valid)).toEqual(payload);
    expect(await provider.verifyIdToken(valid)).toEqual(payload);
    const [header, , signature] = valid.split(".");
    await expect(provider.verifyIdToken(`${header}.${encode({ ...payload, sub: "different" })}.${signature}`))
      .rejects.toMatchObject({ code: "GOOGLE_TOKEN_INVALID" });
    await expect(provider.verifyIdToken(signedToken({ alg: "HS256", kid }))).rejects.toMatchObject({ code: "GOOGLE_TOKEN_INVALID" });
    await expect(provider.verifyIdToken(signedToken({ alg: "RS256", kid: "unknown" })))
      .rejects.toMatchObject({ code: "GOOGLE_TOKEN_INVALID" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("https://www.googleapis.com/oauth2/v3/certs",
      expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }));
  });

  it("only sends the client secret with the web client's exchange and maps provider failures", async () => {
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => Response.json({ id_token: "id-token" }),
    );
    const provider = createGoogleOAuth(origin, { ...env, GOOGLE_IOS_CLIENT_ID: "native-app" }, fetcher)!;
    const input = { code: "code", codeVerifier: "verifier", redirectUri: provider.config.web!.redirectUri };
    expect(await provider.exchangeCode(input)).toBe("id-token");
    expect(await provider.exchangeCode({ ...input, platform: "ios" })).toBe("id-token");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("https://oauth2.googleapis.com/token"));
    expect(Object.fromEntries(fetcher.mock.calls[0][1]?.body as URLSearchParams)).toEqual({
      code: input.code, code_verifier: input.codeVerifier, redirect_uri: input.redirectUri,
      grant_type: "authorization_code", client_id: env.GOOGLE_CLIENT_ID, client_secret: secret,
    });
    const native = fetcher.mock.calls[1][1]?.body as URLSearchParams;
    expect(native.get("client_id")).toBe("native-app");
    expect(native.has("client_secret")).toBe(false);
    fetcher.mockResolvedValueOnce(new Response(null, { status: 400 }));
    await expect(provider.exchangeCode(input)).rejects.toMatchObject({ code: "OAUTH_CODE_EXCHANGE_FAILED" });
    fetcher.mockRejectedValueOnce(new Error("network down"));
    await expect(provider.exchangeCode(input)).rejects.toMatchObject({ code: "GOOGLE_OAUTH_UNAVAILABLE" });
  });
});
