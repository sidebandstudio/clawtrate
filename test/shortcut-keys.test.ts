// The interface writes a shortcut as the Mac has it, inside `shortcutKeys()`, which names it for the
// computer in use. A Mac key written outside it is one that shows on Windows too.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { shortcutKeys } from "../packages/ui/src/shortcut-keys.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

/** Where the helper names them. */
const HELPER = "packages/ui/src/shortcut-keys.ts";

/**
 * A Mac key as a person reads one: its sign, "press Return", or a modifier joined to the key it is
 * held with, as in "Command-C". A class name such as `command-line` or `option-1` is neither.
 */
const MAC_KEY = /[⌘⌥⇧⌃↵⏎⌫⌦]|\b(Command|Option|Cmd)[-+][A-Z0-9[\],./\\]|\b[Pp]ress Return\b/;

/** What may write one itself. */
const ALLOWED: Record<string, RegExp> = {
  // The sheet's own list, drawn through `shortcutKeys()`: packages/ui/test/shortcut-keys.test.ts.
  "packages/ui/src/Shortcuts.tsx": /./,
  // It stands for a line break in quoted words, not for a key.
  "packages/ui/src/SentQuotes.tsx": /^↵$/,
  // What a Word document's symbol fonts draw, not keys.
  "packages/ui/src/work/docx/symbols.ts": /./,
  // Its line of keys draws them as signs on every system, and picks ⌘ or Ctrl itself.
  "packages/ui/src/search/SearchPalette.tsx": /^(↑↓ Move · ↵|⌘↵|Ctrl\+↵)$/,
};

/** The Mac keys that `source` shows on Windows, each with its line: what `shortcutKeys()` leaves counts. */
function macKeys(path: string, source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node, named = false) => {
    const helped =
      named ||
      (ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "shortcutKeys");
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddleOrTemplateTail(node) ||
        ts.isJsxText(node)) &&
      MAC_KEY.test(helped ? shortcutKeys(node.text, false) : node.text) &&
      !ALLOWED[path]?.test(node.text.trim())
    )
      found.push(
        `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.text.trim()}`,
      );
    ts.forEachChild(node, (child) => visit(child, helped));
  };
  visit(file);
  return found;
}

const sources = ["packages/ui/src", "apps/desktop/src"].flatMap((dir) =>
  readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) =>
      relative(root, join(root, dir, name))
        .split(sep)
        .join("/"),
    )
    .filter((path) => path !== HELPER),
);

it("#5948: the interface writes no Mac key outside the helper that names it for the computer in use", () => {
  expect(sources).toContain("packages/ui/src/Rail.tsx");
  expect(sources.flatMap((path) => macKeys(path, readFileSync(join(root, path), "utf8")))).toEqual(
    [],
  );
});

it("#5948: a Mac key is found in a title, a template, text, a choice by system and what the helper can't name, not in a comment", () => {
  const source = `
    // ⌘K opens it.
    const a = <button title="Add a bot (⌘N)">Press Return</button>;
    const b = \`\${label} (⌘[)\`;
    const c = mac ? "⌥T" : "Alt+T";
    const d = <kbd>{shortcutKeys("⌘K")}</kbd>;
    const e = \`\${label} (\${shortcutKeys("⌘B")})\`;
    const f = shortcutKeys(all ? "⌘⌫" : "⌘↵");
  `;
  expect(macKeys("a.tsx", source)).toEqual([
    "a.tsx:3 Add a bot (⌘N)",
    "a.tsx:3 Press Return",
    "a.tsx:4 (⌘[)",
    "a.tsx:5 ⌥T",
    // The helper has no name for ⌫, so Windows would show it.
    "a.tsx:8 ⌘⌫",
  ]);
});

it.each([
  "The details are selected: press Command-C to copy them.",
  "Press Option-Enter to send it later.",
  "Cmd+K opens Search.",
  "Click here and press Return to use your name.",
  "Press Return to use your name.",
  "Search (⌘K)",
])("#5948: %j names a Mac key", (words) => {
  expect(macKeys("a.ts", `const a = ${JSON.stringify(words)};`)).toEqual([`a.ts:1 ${words}`]);
});

it.each([
  ...["command-word", "command-line", "button option-key", "option-sub", "option-", "option-1"],
  "Command-line tools",
  "Command exited with code 1",
  "Return to static preview",
  "Press Enter to send",
  "Ctrl+Shift+Enter",
])("#5948: %j names no Mac key", (words) => {
  expect(macKeys("a.ts", `const a = ${JSON.stringify(words)};`)).toEqual([]);
});
