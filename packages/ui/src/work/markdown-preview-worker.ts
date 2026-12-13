// The worker a Markdown file's Preview is parsed in (#1632), off the page's thread: one text, one
// answer (its tree, or none), then the page ends it, or ends it at its deadline. It has no access
// to the page, the bridge or the gateway.

// First, before the parser loads: the element it decodes character references through.
import "./copy-form-document.ts";
import { parseMarkdownTree } from "./markdown-tree.ts";

const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<Uint8Array>) => void): void;
  postMessage(message: unknown): void;
};

scope.addEventListener("message", (event) => {
  try {
    scope.postMessage({ ok: true, doc: parseMarkdownTree(new TextDecoder().decode(event.data)) });
  } catch {
    scope.postMessage({ ok: false });
  }
});
