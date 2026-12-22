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
  expect(snippetText("cat - | sort")).toBe("cat - | sort");
  expect(snippetText("git log | grep fix | sort | uniq")).toBe("git log | grep fix | sort | uniq");
  expect(snippetText("Retry when a || b holds.")).toBe("Retry when a || b holds.");
});

it("#3234: a command before a table keeps its pipe, and a rule clipped at the start goes", () => {
  expect(snippetText("Ran ls | grep x. Done. | What | Before | | --- | --- | | Disk | 94% |")).toBe(
    "Ran ls | grep x. Done. What Before Disk 94%",
  );
  expect(snippetText("--- | --- | | Disk used | 94% |")).toBe("Disk used 94%");
});
