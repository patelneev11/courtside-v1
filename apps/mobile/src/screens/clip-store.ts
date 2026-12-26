import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

/** IDs and submission keys needed to recover an upload or job. Never URLs. */
export type OwnedClip = { uploadId: string; jobId?: string };
export type ClipRecord = { uploadId?: string; jobKey?: string; jobId?: string; retryAt?: number; refusal?: string; history?: OwnedClip[]; names?: Record<string, string> };

const storeKey = (userId: string) => `courtside.clip.${userId.replace(/[^\w.-]/g, "_")}`;

export async function readClipRecord(userId: string): Promise<ClipRecord> {
  try {
    const stored = Platform.OS === "web" ? sessionStorage.getItem(storeKey(userId)) : await SecureStore.getItemAsync(storeKey(userId));
    return JSON.parse(stored ?? "{}") as ClipRecord;
  } catch {
    return {};
  }
}

export async function writeClipRecord(userId: string, record: ClipRecord) {
  try {
    if (Platform.OS === "web") sessionStorage.setItem(storeKey(userId), JSON.stringify(record));
    else await SecureStore.setItemAsync(storeKey(userId), JSON.stringify(record));
  } catch {
    // Recovery across restarts is unavailable; the current screen keeps the record.
  }
}
