import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

export type Racket = {
  name: string;
  string: string;
  tension: number | null;
  unit: "lb" | "kg";
};

export async function readBag(accountId: string): Promise<Racket[]> {
  const key = `courtside.bag.${accountId}`;
  const value = Platform.OS === "web" ? localStorage.getItem(key) : await SecureStore.getItemAsync(key);
  return value ? JSON.parse(value) as Racket[] : [];
}

export async function writeBag(accountId: string, rackets: Racket[]) {
  const key = `courtside.bag.${accountId}`;
  const value = JSON.stringify(rackets);
  if (Platform.OS === "web") localStorage.setItem(key, value);
  else await SecureStore.setItemAsync(key, value);
}
