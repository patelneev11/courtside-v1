export type PickedClip = { name: string; size: number; type: string; body: unknown };

/** Opens the browser's file picker. Resolves undefined when the user cancels. */
export function pickClip(contentTypes: string[]): Promise<PickedClip | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = contentTypes.join(",");
    input.style.display = "none";
    const finish = () => {
      const file = input.files?.[0];
      input.remove();
      resolve(file ? { name: file.name, size: file.size, type: file.type, body: file } : undefined);
    };
    input.addEventListener("change", finish);
    input.addEventListener("cancel", finish);
    document.body.appendChild(input);
    input.click();
  });
}
