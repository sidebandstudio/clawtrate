// The worker a spreadsheet is read in (F-651), off the page's thread: one workbook, one answer,
// then the page ends it. It has no access to the page, the bridge or the gateway.

import { readXlsx } from "./xlsx.ts";

const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<Uint8Array>) => void): void;
  postMessage(message: unknown): void;
};

scope.addEventListener("message", (event) => {
  readXlsx(event.data).then(
    (doc) => scope.postMessage({ ok: true, doc }),
    () => scope.postMessage({ ok: false }),
  );
});
