// The worker a presentation is read in (F-652), off the page's thread: one deck, one answer,
// then the page ends it. It has no access to the page, the bridge or the gateway.

import { readPptx } from "./pptx.ts";

const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<Uint8Array>) => void): void;
  postMessage(message: unknown): void;
};

scope.addEventListener("message", (event) => {
  readPptx(event.data).then(
    (doc) => scope.postMessage({ ok: true, doc }),
    () => scope.postMessage({ ok: false }),
  );
});
