// The worker a Word document is read in (F-650), off the page's thread: one document, one answer,
// then the page ends it. It has no access to the page, the bridge or the gateway.

import { readDocx } from "./docx.ts";

const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<Uint8Array>) => void): void;
  postMessage(message: unknown): void;
};

scope.addEventListener("message", (event) => {
  readDocx(event.data).then(
    (doc) => scope.postMessage({ ok: true, doc }),
    () => scope.postMessage({ ok: false }),
  );
});
