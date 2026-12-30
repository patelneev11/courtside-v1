import { Linking, Platform } from "react-native";
import { sha256Base64Url } from "./sha256";

export type GoogleCredential = { idToken: string; nonce: string };
const authorize = "https://accounts.google.com/o/oauth2/v2/auth";
const scope = "openid email profile";
const storageKey = "courtside.google";

// Android OAuth clients reject this custom-scheme redirect until "Custom URI scheme" is enabled for them
// in Google Cloud Console.
function clientId() {
  return (Platform.OS === "web" ? process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID
    : Platform.OS === "ios" ? process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID
      : process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID)?.trim();
}

/** Unguessable value from the platform's secure generator: WebCrypto on web, Expo's native UUIDs on device. */
function random() {
  const native = (globalThis as { expo?: { uuidv4?: () => string } }).expo?.uuidv4;
  const next = globalThis.crypto?.randomUUID?.bind(globalThis.crypto) ?? native;
  return next ? next() + next() : undefined;
}

/** The redirect carries the reply in the fragment (web) or query (native). */
const params = (url: string) => new URLSearchParams(url.slice(url.search(/[?#]/) + 1));

/** On web, the credential Google sent back to this page, if the person is returning from it. */
export function returnedGoogleCredential(): GoogleCredential | undefined {
  if (Platform.OS !== "web" || !window.location.hash.includes("id_token=")) return;
  const reply = params(window.location.hash);
  const saved = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as { state: string; nonce: string } | null;
  window.sessionStorage.removeItem(storageKey);
  window.history.replaceState(null, "", window.location.pathname);
  const idToken = reply.get("id_token");
  return saved && idToken && reply.get("state") === saved.state ? { idToken, nonce: saved.nonce } : undefined;
}

let stopWaiting: (() => void) | undefined;

/**
 * Starts Google sign-in. Returns false when this build has no Google client ID. Web leaves the page and
 * finishes in `returnedGoogleCredential`; devices use PKCE in the system browser and call `onCredential`.
 */
export function startGoogleSignIn(onCredential: (credential: GoogleCredential) => void, onError: () => void) {
  const id = clientId(), state = random(), nonce = random(), verifier = random();
  if (!id || !state || !nonce || !verifier) return false;
  if (Platform.OS === "web") {
    window.sessionStorage.setItem(storageKey, JSON.stringify({ state, nonce }));
    const query = new URLSearchParams({ client_id: id, redirect_uri: `${window.location.origin}/`,
      response_type: "id_token", scope, state, nonce, prompt: "select_account" });
    window.location.assign(`${authorize}?${query}`);
    return true;
  }
  const redirect = `com.googleusercontent.apps.${id.replace(/\.apps\.googleusercontent\.com$/, "")}:/oauth2redirect`;
  stopWaiting?.();
  const listener = Linking.addEventListener("url", ({ url }) => {
    if (!url.startsWith(redirect)) return;
    const reply = params(url);
    if (reply.get("state") !== state) return;
    listener.remove();
    const code = reply.get("code");
    if (!code) return onError();
    fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: id, code, code_verifier: verifier, redirect_uri: redirect,
        grant_type: "authorization_code" }).toString(),
    }).then(async (response) => {
      const { id_token: idToken } = await response.json() as { id_token?: string };
      if (!idToken) throw new Error("Google returned no ID token");
      onCredential({ idToken, nonce });
    }).catch(onError);
  });
  stopWaiting = () => listener.remove();
  const query = new URLSearchParams({ client_id: id, redirect_uri: redirect, response_type: "code", scope, state, nonce,
    code_challenge: sha256Base64Url(verifier), code_challenge_method: "S256" });
  void Linking.openURL(`${authorize}?${query}`).catch(onError);
  return true;
}
