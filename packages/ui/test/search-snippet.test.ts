// A message's snippet in search reads as plain text, the way its reply reads in the chat (#3234):
// a table's words without its pipes and rules.
import { expect, it } from "vitest";
import { snippetText } from "../src/search/rules.ts";

it("#3234: a snippet drops a table's pipes and rules and keeps its words", () => {
  expect(
    snippetText(
      "Done. The disk is now at 61%. | What | Before | After | | --- | --- | --- | | Disk used | 94% | 61% |",
    ),
  ).toBe("Done. The disk is now at 61%. What Before After Disk used 94% 61%");
  expect(snippetText("| Left | Right |\n|:---|---:|\n| a | b |")).toBe("Left Right a b");
  expect(snippetText("…| Disk used | 94% | 61% | | Swap | 2% | 2% |…")).toBe(
    "… Disk used 94% 61% Swap 2% 2% …",
  );
});

it("#3234: a snippet with no table keeps its pipes and dashes", () => {
  expect(snippetText("Run ls -la | grep log, then wait --- it takes a while.")).toBe(
    "Run ls -la | grep log, then wait --- it takes a while.",
  );
  expect(snippetText("  one\n\n  line  ")).toBe("one line");
});
