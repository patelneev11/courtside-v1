import type { ClipReader } from "./clip-inspect";

export type PickedClip = { name: string; size: number; type: string; body: unknown; read: ClipReader; discard?: () => Promise<void> };

/** FileReader rather than `Blob.arrayBuffer`, which not every DOM implements. */
const slice = (file: Blob): ClipReader => (offset, length) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(file.slice(offset, offset + length));
});

/** Opens the browser's file picker. Resolves undefined when the user cancels. Nothing is copied, so the limit is unused. */
export function pickClip(...[contentTypes]: [contentTypes: string[], maxBytes: number]): Promise<PickedClip | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = contentTypes.join(",");
    input.style.display = "none";
    const finish = () => {
      const file = input.files?.[0];
      input.remove();
      resolve(file ? { name: file.name, size: file.size, type: file.type, body: file, read: slice(file) } : undefined);
    };
    input.addEventListener("change", finish);
    input.addEventListener("cancel", finish);
    document.body.appendChild(input);
    input.click();
  });
}
