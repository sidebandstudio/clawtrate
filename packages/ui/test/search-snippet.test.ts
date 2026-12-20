// A message's snippet in search reads as plain text, the way its reply reads in the chat (#3234):
// a table's words without its pipes and rules.
import { expect, it } from "vitest";
import { plainSnippet, snippetText } from "../src/search/rules.ts";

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

it("#3852: a result row's snippet has no Markdown marks, keeps a table's cells apart, and starts near the match", () => {
  expect(plainSnippet("### Found The usual suspects, **largest** first", "suspects")).toBe(
    "Found The usual suspects, largest first",
  );
  expect(plainSnippet("Use *one* or __two__, not ~~three~~, in `config.yml`", "config")).toBe(
    "Use one or two, not three, in config.yml",
  );
  expect(
    plainSnippet("Read [the notes](https://example.com/notes) and ![map](map.png)", "notes"),
  ).toBe("Read the notes and map");
  expect(plainSnippet("- Clearing is safe. - Pruning is too. > Keep it", "pruning")).toBe(
    "Clearing is safe. Pruning is too. Keep it",
  );
  expect(plainSnippet("~~~sh ls -la ~~~ and done", "done")).toBe("ls -la and done");
  // A table's cells, apart; the ellipsis the excerpt was cut at stands alone.
  expect(plainSnippet("…| Disk used | 94% | 61% | | Swap | 2% | 2% |…", "swap")).toBe(
    "… Disk used · 94% · 61% · Swap · 2% · 2% …",
  );
  // Prose keeps its own marks: a dash, snake case, a pipe.
  expect(plainSnippet("cat - | sort the file_name list", "sort")).toBe(
    "cat - | sort the file_name list",
  );
  // Long before the match, the words are cut to "…", at a word.
  expect(
    plainSnippet(
      "One two three four five six seven eight nine ten eleven twelve: the router is behind.",
      "router",
    ),
  ).toBe("… ten eleven twelve: the router is behind.");
  // An engine match of the words apart starts near the first word found; one near the start
  // stays whole.
  expect(
    plainSnippet(
      "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda, then the Disk is full",
      "disk full",
    ),
  ).toBe("… kappa lambda, then the Disk is full");
  expect(plainSnippet("Keep an eye on it and tell me if the disk fills up.", "disk")).toBe(
    "Keep an eye on it and tell me if the disk fills up.",
  );
  // Words before a table and after it are not its cells.
  expect(plainSnippet("Done. | What | Before | |---|---| | Disk | 94% | Then more.", "disk")).toBe(
    "Done. What · Before · Disk · 94% Then more.",
  );
});

it("#3852: code in a snippet keeps its exact text; outside code, the words read as the chat draws them", () => {
  expect(plainSnippet("Call `__init__` with `*args`, then `a_b_c` and ``x `y` z``", "call")).toBe(
    "Call __init__ with *args, then a_b_c and x `y` z",
  );
  // Out of code: __init__ is drawn bold, as "init"; a lone * and a word's own _ stay.
  expect(plainSnippet("Call __init__ with *args, then a_b_c", "call")).toBe(
    "Call init with *args, then a_b_c",
  );
  // A fence's code keeps its marks too.
  expect(plainSnippet("Run ~~~py f(*args, **kw) __x__~~~ now", "run")).toBe(
    "Run f(*args, **kw) __x__ now",
  );
});
