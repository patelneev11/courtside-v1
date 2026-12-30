// expo-file-system ships with the expo package.
import { File } from "expo-file-system";
import { cacheDirectory, copyAsync, deleteAsync } from "expo-file-system/legacy";
import type { PickedClip } from "./clip-picker";

export type { PickedClip };

const extensions: Record<string, string> = { mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm" };

/**
 * Android's picker hands back `content://` URIs, which can't be opened for random access and whose last segment
 * isn't the file name. Those within the limit are copied to one cache file per type, replacing the previous pick.
 */
async function localCopy(uri: string, type: string) {
  const extension = Object.keys(extensions).find((key) => extensions[key] === type);
  if (!extension || !cacheDirectory) return undefined;
  await Promise.all(Object.keys(extensions).map((key) => deleteAsync(`${cacheDirectory}clip.${key}`, { idempotent: true })));
  const target = `${cacheDirectory}clip.${extension}`;
  const discard = () => deleteAsync(target, { idempotent: true }).catch(() => undefined);
  try {
    await copyAsync({ from: uri, to: target });
  } catch (error) {
    await discard();
    throw error;
  }
  return { file: new File(target), discard };
}

/** Opens the system document picker. Resolves undefined when the user cancels. */
export async function pickClip(contentTypes: string[], maxBytes: number): Promise<PickedClip | undefined> {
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
  // A type or size we don't accept isn't copied; the policy check refuses the original.
  const copy = file.uri.startsWith("content:") && !((file.size ?? 0) > maxBytes) ? await localCopy(file.uri, pickedType) : undefined;
  const local = copy?.file ?? file;
  const name = decodeURIComponent(local.name);
  return {
    name, size: local.size ?? 0,
    type: pickedType || extensions[name.split(".").pop()?.toLowerCase() ?? ""] || "",
    body: { uri: local.uri },
    discard: copy?.discard,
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
