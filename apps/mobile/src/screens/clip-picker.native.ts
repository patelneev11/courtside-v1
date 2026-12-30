// expo-file-system ships with the expo package.
import { File } from "expo-file-system";
import { cacheDirectory, copyAsync, deleteAsync } from "expo-file-system/legacy";
import type { PickedClip } from "./clip-picker";

export type { PickedClip };

const extensions: Record<string, string> = { mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm" };

/**
 * Android's picker hands back `content://` URIs, which can't be opened for random access and whose last segment
 * isn't the file name. They are copied to one cache file per type, replacing the previous pick.
 */
async function localCopy(uri: string, type: string) {
  const extension = Object.keys(extensions).find((key) => extensions[key] === type);
  if (!extension || !cacheDirectory) return undefined;
  await Promise.all(Object.keys(extensions).map((key) => deleteAsync(`${cacheDirectory}clip.${key}`, { idempotent: true })));
  const target = `${cacheDirectory}clip.${extension}`;
  await copyAsync({ from: uri, to: target });
  return new File(target);
}

/** Opens the system document picker. Resolves undefined when the user cancels. */
export async function pickClip(contentTypes: string[]): Promise<PickedClip | undefined> {
  let file: File | undefined;
  try {
    const picked = await File.pickFileAsync(undefined, contentTypes.length === 1 ? contentTypes[0] : "video/*");
    const first = Array.isArray(picked) ? picked[0] : picked;
    file = first ? new File(first.uri) : undefined;
  } catch (cause) {
    if (cause instanceof Error && /cancel/i.test(cause.message)) return undefined;
    throw cause;
  }
  if (!file) return undefined;
  const pickedType = file.type ?? "";
  // A type we don't accept isn't copied; the policy check refuses it by name.
  if (file.uri.startsWith("content:")) file = await localCopy(file.uri, pickedType) ?? file;
  const local = file;
  const name = decodeURIComponent(local.name);
  return {
    name, size: local.size ?? 0,
    type: pickedType || extensions[name.split(".").pop()?.toLowerCase() ?? ""] || "",
    body: { uri: local.uri },
    read: async (offset, length) => {
      const handle = local.open();
      try {
        handle.offset = offset;
        return handle.readBytes(length);
      } finally {
        handle.close();
      }
    },
  };
}
