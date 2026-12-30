import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { cookieSession } from "./client";

const key = "courtside.session";
// Only records that a cookie session may exist; the credential itself stays in the HttpOnly cookie.
const cookieKey = "courtside.cookie-session";

export function expectCookieSession() {
  try { window.localStorage.setItem(cookieKey, "1"); } catch { /* storage blocked: the session lasts until reload */ }
}

const hasCookieSession = () => {
  try { return !!window.localStorage.getItem(cookieKey); } catch { return false; }
};

function withTabStorage<T>(action: (storage: Storage) => T) {
  try {
    return action(window.sessionStorage);
  } catch {
    return undefined;
  }
}

export async function readAccessToken() {
  return Platform.OS === "web" ? (hasCookieSession() ? cookieSession : null) : SecureStore.getItemAsync(key);
}

export async function storeAccessToken(token: string) {
  // Web never stores a credential: the HttpOnly cookie is the session.
  if (Platform.OS === "web") expectCookieSession();
  else await SecureStore.setItemAsync(key, token);
}

export async function clearAccessToken() {
  if (Platform.OS === "web") {
    withTabStorage((storage) => storage.removeItem(key));
    try { window.localStorage.removeItem(cookieKey); } catch { /* nothing was stored */ }
  } else await SecureStore.deleteItemAsync(key);
}
