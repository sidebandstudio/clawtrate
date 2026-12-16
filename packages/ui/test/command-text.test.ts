// A copyable command wraps only between words (docs/design/standard.md, rule 25): each word is drawn
// whole, the spaces between them stay plain text. That Copy copies the command exactly is in
// copied.test.ts, with its check.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandText } from "../src/CommandText.tsx";

const COMMAND = "sudo loginctl enable-linger sam";

describe("a copyable command", () => {
  it("draws each word whole, with plain spaces between, so it reads exactly", () => {
    const markup = renderToStaticMarkup(
      createElement("code", null, createElement(CommandText, { command: COMMAND })),
    );
    expect(markup).toBe(
      '<code><span class="command-word">sudo</span> <span class="command-word">loginctl</span> ' +
        '<span class="command-word">enable-linger</span> <span class="command-word">sam</span></code>',
    );
    expect(markup.replace(/<[^>]+>/g, "")).toBe(COMMAND);
  });

  it("keeps leading and repeated spaces as plain text without empty spans", () => {
    const indented = "  curl  --header\tAccept";
    const markup = renderToStaticMarkup(
      createElement("code", null, createElement(CommandText, { command: indented })),
    );
    expect(markup).toBe(
      '<code>  <span class="command-word">curl</span>  ' +
        '<span class="command-word">--header</span>\t<span class="command-word">Accept</span></code>',
    );
    expect(markup.replace(/<[^>]+>/g, "")).toBe(indented);
  });
});
