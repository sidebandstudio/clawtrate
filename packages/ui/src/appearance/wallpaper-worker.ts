import { digestWallpaper } from "./wallpaper-digest.ts";

globalThis.addEventListener("message", async (event: MessageEvent<Blob>) => {
  try {
    globalThis.postMessage({ ok: true, doc: await digestWallpaper(event.data) });
  } catch {
    globalThis.postMessage({ ok: false });
  }
});
