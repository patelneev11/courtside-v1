import type { ClipUpload } from "../api/ai-coach";
import type { PickedClip } from "./clip-picker";

/** Direct PUT to the private upload URL. No Courtside credentials and no logging. */
export function putClip(upload: ClipUpload, clip: PickedClip, onProgress: (fraction: number) => void) {
  const request = new XMLHttpRequest();
  const done = new Promise<void>((resolve, reject) => {
    if (!upload.uploadUrl.startsWith("https://")) {
      reject(new Error("unsafe upload URL"));
      return;
    }
    request.open("PUT", upload.uploadUrl);
    request.withCredentials = false;
    request.setRequestHeader("Content-Type", upload.contentType);
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    request.onload = () => request.status >= 200 && request.status < 300 ? resolve() : reject(new Error("upload failed"));
    request.onerror = () => reject(new Error("upload failed"));
    request.onabort = () => reject(new Error("upload canceled"));
    request.send(clip.body as XMLHttpRequestBodyInit);
  });
  return { done, cancel: () => request.abort() };
}
