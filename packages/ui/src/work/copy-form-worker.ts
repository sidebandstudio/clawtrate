// The worker a Markdown file's clean form is built in for the head's Copy (#1370, F-641), off the
// page's thread: one text, one answer (its form, or none), then the page ends it, or ends it at
// its deadline. It has no access to the page, the bridge or the gateway.

// First, before the parser loads: the element it decodes character references through.
import "./copy-form-document.ts";
import { htmlOfMarkdown } from "../rich-copy.ts";

const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<Uint8Array>) => void): void;
  postMessage(message: unknown): void;
};

scope.addEventListener("message", (event) => {
  try {
    scope.postMessage({ ok: true, doc: htmlOfMarkdown(new TextDecoder().decode(event.data)) });
  } catch {
    scope.postMessage({ ok: false });
  }
});
