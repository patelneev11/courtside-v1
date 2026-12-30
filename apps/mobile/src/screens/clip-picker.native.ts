// expo-file-system ships with the expo package.
import { File } from "expo-file-system";
import type { PickedClip } from "./clip-picker";

export type { PickedClip };

const extensions: Record<string, string> = { mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm" };

/** Opens the system document picker. Resolves undefined when the user cancels. */
export async function pickClip(contentTypes: string[]): Promise<PickedClip | undefined> {
  let file;
  try {
    const picked = await File.pickFileAsync(undefined, contentTypes.length === 1 ? contentTypes[0] : "video/*");
    const first = Array.isArray(picked) ? picked[0] : picked;
    file = first && new File(first.uri);
  } catch (cause) {
    if (cause instanceof Error && /cancel/i.test(cause.message)) return undefined;
    throw cause;
  }
  if (!file) return undefined;
  const name = decodeURIComponent(file.name);
  return {
    name, size: file.size ?? 0,
    type: file.type || extensions[name.split(".").pop()?.toLowerCase() ?? ""] || "",
    body: { uri: file.uri },
    read: async (offset, length) => {
      const handle = file.open();
      try {
        handle.offset = offset;
        return handle.readBytes(length);
      } finally {
        handle.close();
      }
    },
  };
}
