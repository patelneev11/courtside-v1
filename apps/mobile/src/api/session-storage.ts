import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const key = "courtside.session";

export async function readAccessToken() {
  return Platform.OS === "web" ? sessionStorage.getItem(key) : SecureStore.getItemAsync(key);
}

export async function storeAccessToken(token: string) {
  if (Platform.OS === "web") sessionStorage.setItem(key, token);
  else await SecureStore.setItemAsync(key, token);
}

export async function clearAccessToken() {
  if (Platform.OS === "web") sessionStorage.removeItem(key);
  else await SecureStore.deleteItemAsync(key);
}
