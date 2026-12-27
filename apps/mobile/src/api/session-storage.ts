import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const key = "courtside.session";

function withTabStorage<T>(action: (storage: Storage) => T) {
  try {
    return action(window.sessionStorage);
  } catch {
    return undefined;
  }
}

export async function readAccessToken() {
  return Platform.OS === "web" ? withTabStorage((storage) => storage.getItem(key)) ?? null : SecureStore.getItemAsync(key);
}

export async function storeAccessToken(token: string) {
  if (Platform.OS === "web") withTabStorage((storage) => storage.setItem(key, token));
  else await SecureStore.setItemAsync(key, token);
}

export async function clearAccessToken() {
  if (Platform.OS === "web") withTabStorage((storage) => storage.removeItem(key));
  else await SecureStore.deleteItemAsync(key);
}
