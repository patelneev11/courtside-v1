import { Platform } from "react-native";
import { apiBase } from "../api/client";
import { startGoogleMobile } from "../api/google";
import { sha256Base64Url } from "./sha256";

export type GoogleCredential =
  | { platform: "android"; mode: "id_token"; idToken: string; nonce: string }
  | { platform: "ios"; mode: "pkce"; code: string; codeVerifier: string; redirectUri: string; nonce: string };

type NativeGoogleAuth = {
  /** Android Credential Manager. */
  getIdToken: (serverClientId: string, nonce: string) => Promise<string | null>;
  /** iOS ASWebAuthenticationSession. */
  authorize: (url: string, callbackScheme: string) => Promise<string | null>;
  /** Closes whichever sheet is open. */
  cancel?: () => Promise<void>;
};
const nativeAuth = () =>
  (globalThis as { expo?: { modules?: { CourtsideGoogleAuth?: NativeGoogleAuth } } }).expo?.modules?.CourtsideGoogleAuth;

// Android asks for a token addressed to the Web client; its own OAuth client is matched by package and signature.
const clientId = () => (Platform.OS === "ios" ? process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID
  : process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID)?.trim();

/** Whether this native build can offer Google sign-in. */
export const nativeGoogleReady = () => !!clientId() && !!nativeAuth();

/** Unguessable value from the platform's secure generator: WebCrypto on web, Expo's native UUIDs on device. */
function random() {
  const uuid = (globalThis as { expo?: { uuidv4?: () => string } }).expo?.uuidv4;
  const next = globalThis.crypto?.randomUUID?.bind(globalThis.crypto) ?? uuid;
  if (!next) throw new Error("No secure random source");
  return next() + next();
}

export const cancelNativeGoogle = () => void nativeAuth()?.cancel?.().catch(() => undefined);

/** Signs in with Google on a device. Resolves null when the person backs out or the screen is gone. */
export async function nativeGoogleCredential(wanted: () => boolean): Promise<GoogleCredential | null> {
  const id = clientId(), native = nativeAuth();
  if (!id || !native) return null;
  if (Platform.OS === "android") {
    const { nonce } = await startGoogleMobile("android", "id_token");
    if (!wanted()) return null;
    const idToken = await native.getIdToken(id, nonce);
    return idToken ? { platform: "android", mode: "id_token", idToken, nonce } : null;
  }
  const { nonce } = await startGoogleMobile("ios", "pkce");
  const scheme = `com.googleusercontent.apps.${id.replace(/\.apps\.googleusercontent\.com$/, "")}`;
  const redirectUri = `${scheme}:/oauthredirect`;
  const state = random(), codeVerifier = random();
  const query = new URLSearchParams({ client_id: id, redirect_uri: redirectUri, response_type: "code",
    scope: "openid email profile", state, nonce, code_challenge: sha256Base64Url(codeVerifier), code_challenge_method: "S256" });
  if (!wanted()) return null;
  const callback = await native.authorize(`https://accounts.google.com/o/oauth2/v2/auth?${query}`, scheme);
  if (!callback) return null;
  const [target, search = ""] = callback.split("#")[0].split(/\?(.*)/s);
  const reply = new URLSearchParams(search);
  const states = reply.getAll("state"), codes = reply.getAll("code"), errors = reply.getAll("error");
  if (target !== redirectUri || states.length !== 1 || states[0] !== state || codes.length + errors.length !== 1) {
    throw new Error("Google sign-in reply did not match");
  }
  if (errors[0] === "access_denied") return null;
  const code = codes[0];
  if (!code) throw new Error("Google sign-in reply did not match");
  return { platform: "ios", mode: "pkce", code, codeVerifier, redirectUri, nonce };
}

/** Web: the API runs the whole OAuth exchange and returns here with a session cookie. */
export async function startWebGoogle(wanted: () => boolean) {
  const url = `${apiBase()}/api/v1/auth/google/start?returnTo=%2F`;
  // A navigation would show a server without Google as raw JSON, so ask first.
  const probe = await fetch(url, { redirect: "manual", credentials: "include" });
  if (probe.type !== "opaqueredirect" && !probe.ok) return false;
  if (wanted()) window.location.assign(url);
  return true;
}

/** Where the API's Google callback sent the browser, if it has something to tell the sign-in screen. */
export function webGoogleReturn() {
  if (Platform.OS !== "web") return undefined;
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  const path = pathname.replace(/(.)\/+$/, "$1");
  // `public/` forwards both callback paths to the root on static hosts without a fallback route.
  const forwarded = path === "/" ? params.get("google_auth") : null;
  const error = path === "/sign-in" || forwarded === "sign-in" ? params.get("error") : null;
  const registration = path === "/auth/google/complete" || forwarded === "complete";
  if (!error && !registration) return undefined;
  window.history.replaceState(null, "", "/");
  return { error, registration };
}
