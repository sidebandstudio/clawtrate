// The worker a picture larger than the host hands a viewer whole is reduced in, off the page's
// thread (`reduced-picture.ts`): one picture's bytes, its type and the size to draw it at; one
// answer, the reduced copy as a `data:` address, or none. The browser decodes the picture straight
// to that size (`createImageBitmap`), it is drawn once on a canvas of its own (`OffscreenCanvas`)
// and written as WebP, or PNG where the browser can't write WebP. The worker has no access to the
// page, the bridge or the gateway; the page ends it once it answers.

type Asked = { bytes: ArrayBuffer; type: string; width: number; height: number };

const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<Asked>) => void): void;
  postMessage(message: unknown): void;
};

/** A blob as a `data:` address, read in this worker. */
const dataUrl = (blob: Blob): string =>
  new (
    globalThis as unknown as { FileReaderSync: new () => { readAsDataURL(b: Blob): string } }
  ).FileReaderSync().readAsDataURL(blob);

scope.addEventListener("message", (event) => {
  const { bytes, type, width, height } = event.data;
  void (async () => {
    const bitmap = await createImageBitmap(new Blob([bytes], { type }), {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: "high",
    });
    try {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(bitmap, 0, 0);
      return dataUrl(await canvas.convertToBlob({ type: "image/webp", quality: 0.9 }));
    } finally {
      bitmap.close();
    }
  })().then(
    (doc) => scope.postMessage({ ok: true, doc }),
    () => scope.postMessage({ ok: false }),
  );
});
