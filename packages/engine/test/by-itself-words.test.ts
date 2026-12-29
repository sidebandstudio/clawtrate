// What a bot's first chat says it does by itself and when it asks, held against what each agent asks
// about, the bot's setting and its rules.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { OPENCODE_PERMISSIONS } from "../../agents/src/acp/opencode.ts";
import { onlyLooks } from "../../agents/src/claude/looks.ts";
import { permissionPolicy } from "../../agents/src/codex/permissions.ts";
import { doesByItself } from "../src/bots/ask-words.ts";

const ask = { permissions: "ask" } as const;
const full = { permissions: "full" } as const;
const RULES = "Its rules can also stop it or make it ask.";

it("#6641: a bot that asks first reads by itself and asks before changes, in words of its agent", () => {
  expect(doesByItself("Ada", { ...ask, agent: "claude" })).toBe(
    "Ada can answer and read most files in its folder by itself. It asks before it changes " +
      "files or runs a command that changes something, unless that was already allowed.",
  );
  expect(doesByItself("Ada", { ...ask, agent: "opencode" })).toBe(
    "Ada can answer by itself and read most files on the computer it runs on. " +
      "It asks before it changes files or runs a command.",
  );
});

it("#6641: Codex can read beyond the folder when it asks before changes", () => {
  expect(permissionPolicy("ask")).toEqual({
    approvalPolicy: "on-request",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
  });
  expect(doesByItself("Ada", { ...ask, agent: "codex" })).toBe(
    "Ada can answer by itself and read most files on the computer it runs on. " +
      "It asks before it changes files or runs a command that changes something, " +
      "unless that was already allowed.",
  );
});

it("#6641: the words for OpenCode are what its rules ask about", () => {
  const rules = OPENCODE_PERMISSIONS.ask!;
  expect(rules).toMatchObject({
    bash: "ask",
    edit: "ask",
    write: "ask",
    external_directory: "allow",
  });
  // "Most files": one that keeps secrets by its name asks.
  expect(rules.read).toMatchObject({ "*": "allow", "*.env": "ask" });
});

it("#6641: on Claude Code a command that only looks runs by itself, and one that changes something asks", () => {
  const parent = tempDir("by-itself-");
  const folder = join(parent, "bot");
  mkdirSync(folder);
  writeFileSync(join(parent, "notes.md"), "outside\n");
  writeFileSync(join(folder, "notes.md"), "a note\n");
  for (const command of ["ls", "cat notes.md"])
    expect(onlyLooks(command, folder, folder)).toBe(true);
  for (const command of ["cat ../notes.md", "rm notes.md", "cat notes.md > copy.md"])
    expect(onlyLooks(command, folder, folder)).toBe(false);
});

it("#6994: a line kept in the chat says of asking what holds with the setting on, in words of its agent", () => {
  expect(doesByItself("Ada", { ...ask, agent: "claude", askFirst: ["shell"], kept: true })).toBe(
    "With Ask before changes on, Ada can answer and read most files in its folder by itself, and " +
      "asks before it changes files or runs a command that changes something, unless that was " +
      `already allowed. ${RULES}`,
  );
});

it("#6641: a bot that works without asking says so, and that some things still need a yes", () => {
  expect(doesByItself("Ada", { ...full, agent: "claude" })).toBe(
    "Ada can read and change files and run commands without asking. " +
      "Some things, such as deleting a bot, still need a yes.",
  );
});

it.each([
  ["an Ask first rule", { askFirst: ["shell"] }],
  ["a blocked tool", { rules: { deny: ["shell"] } }],
  ["only some files to change", { rules: { deny: [], writeOnly: ["notes.md"] } }],
])("#6641: with %s, neither setting promises more than the rules leave", (_, more) => {
  expect(doesByItself("Ada", { ...full, agent: "claude", ...more })).toBe(
    "Ada works without asking, but its rules can still stop it or make it ask. " +
      "Some things, such as deleting a bot, still need a yes.",
  );
  expect(doesByItself("Ada", { ...ask, agent: "claude", ...more })).toMatch(
    new RegExp(`^Ada can answer and read most files .* already allowed\\. ${RULES}$`, "u"),
  );
});

it("#6641: a bot that may not read isn't said to, and empty lists are no rules", () => {
  const more = { rules: { deny: ["Read"] } };
  for (const agent of ["codex", "opencode"])
    expect(doesByItself("Ada", { ...ask, agent, ...more })).not.toContain("read most files");
  expect(doesByItself("Ada", { ...ask, agent: "claude", ...more })).toBe(
    "Ada can answer by itself. It asks before it changes files or runs a command that changes " +
      `something, unless that was already allowed. ${RULES}`,
  );
  const none = { rules: { deny: [] }, askFirst: [] };
  for (const each of [ask, full])
    expect(doesByItself("Ada", { ...each, agent: "claude", ...none })).toBe(
      doesByItself("Ada", { ...each, agent: "claude" }),
    );
});
