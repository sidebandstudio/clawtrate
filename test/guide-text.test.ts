// Core's guide text (packages/core/src/guide-text.ts), checked against the repository: every tool
// it names is one docs/decisions.md lists, no dash stands in for punctuation, and the sentences
// about where the bot is (#666) are there. Here rather than in packages/core/test, whose tests
// type-check without Node.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUIDES_TEXT } from "../packages/core/src/guides.ts";
import { WHERE_GUIDE } from "../packages/core/src/guide-text.ts";

describe("the guides' text", () => {
  it("names only tools the gateway has, and no dash stands in for punctuation", () => {
    const decisions = readFileSync(new URL("../docs/decisions.md", import.meta.url), "utf8");
    const known = new Set(
      [...decisions.matchAll(/^\| [^|]+\| `([a-z_]+)` +\|/gm)].map((match) => match[1]),
    );
    const named = [...WHERE_GUIDE.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1]);
    expect(named).toEqual(expect.arrayContaining(["sessions_spawn", "sessions_send"]));
    for (const name of named) expect(known, name).toContain(name);
    expect(GUIDES_TEXT).not.toMatch(/[‒-―]| - |--/);
    // What is true in every session, from any app: "in Clawtrate" where a sentence is about it,
    // and the bot says it is there only on the working context Clawtrate's messages carry (#666).
    expect(WHERE_GUIDE).toContain("Your person uses Clawtrate, an app for them and their bots.");
    expect(WHERE_GUIDE).not.toMatch(/You live in Clawtrate|hand it off|sixth|typed/);
    expect(WHERE_GUIDE).toContain('working context whose JSON is exactly `{"page":"Clawtrate"}`');
    expect(WHERE_GUIDE).toContain("Otherwise, don't say you're in Clawtrate.");
    // A webchat message without it (a command, a stop word, a task's first message) may still be
    // from Clawtrate: the bot says it can't tell, never that its person is elsewhere.
    expect(WHERE_GUIDE).toContain(
      "When the channel is webchat and their latest message doesn't have that working context, it may still be from Clawtrate (a command, a stop word or a task's first message): say you can't tell which app they're using, never that they're somewhere else.",
    );
    expect(WHERE_GUIDE).toContain(
      "Only a message your person sent in this conversation counts as theirs, for asking for a task or for knowing where they are.",
    );
  });
});
