// A copyable command wraps only between words (docs/design/standard.md, rule 25): each word is drawn
// whole, the spaces between them stay plain text, and Copy copies the command exactly.
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const copied: string[] = [];
vi.mock("../src/clipboard.ts", () => ({
  copyText: (text: string) => {
    copied.push(text);
    return Promise.resolve("copied");
  },
}));

const { CommandText } = await import("../src/CommandText.tsx");
const { Code } = await import("../src/setup/FirstRun.tsx");

const COMMAND = "sudo loginctl enable-linger sam";

/** The first element in `node`'s tree that `pick` takes. */
function find(node: ReactNode, pick: (element: ReactElement) => boolean): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (pick(node)) return node;
  const { children } = node.props as { children?: ReactNode };
  for (const child of [children].flat()) {
    const found = find(child, pick);
    if (found) return found;
  }
  return null;
}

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

  it("is copied as its own string", async () => {
    const chip = Code({ line: COMMAND });
    const copy = find(
      chip,
      (element) => typeof (element.props as { onClick?: unknown }).onClick === "function",
    );
    (copy!.props as { onClick: () => void }).onClick();
    await Promise.resolve();
    expect(copied).toEqual([COMMAND]);
  });
});
