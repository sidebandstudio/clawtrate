// Only made-up settings, in the same temporary homes as the other reader checks.
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome } from "../src/index.ts";
import { DECOY, write } from "./make-home.ts";

const read = (settings: object) => {
  const dir = tempDir("oc-limits-");
  write(join(dir, "openclaw.json"), JSON.stringify(settings));
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  return readOpenClawHome(dir).bots[0]!;
};

it("#7882: the implied bot keeps the kinds of tool, sandbox and command limits without any of the settings", () => {
  const bot = read({
    tools: { allow: ["read"], byProvider: { [DECOY]: { deny: [DECOY] } }, exec: { ask: "always" } },
    agents: { defaults: { sandbox: { mode: "all", workspaceAccess: "ro" } } },
  });
  expect(bot.limits).toEqual(["read", "denied", "sandbox", "readOnly", "ask"]);
  expect(JSON.stringify(bot)).not.toContain(DECOY);
});

it("#7882: a bot can replace the default profile, sandbox and command mode but the shared tool list still applies", () => {
  const tools = { profile: "coding", deny: ["browser"], exec: { mode: "ask" } };
  const defaults = { sandbox: { mode: "all", workspaceAccess: "none" } };
  const own = { tools: { profile: "full", exec: { mode: "full" } }, sandbox: { mode: "off" } };
  expect(read({ tools, agents: { defaults, entries: { main: own } } }).limits).toEqual(["denied"]);
  expect(read({ tools, agents: { defaults, list: [{ id: "main", ...own }] } }).limits).toEqual([
    "denied",
  ]);
});

it("#7882: an older bot list can limit tools inside the sandbox and ask about commands", () => {
  const tools = {
    sandbox: { tools: { allow: ["read", "write"], deny: ["browser"] } },
    exec: { host: "sandbox", security: "allowlist", ask: "on-miss" },
  };
  expect(read({ agents: { list: [{ id: "main", tools }] } }).limits).toEqual([
    "sandbox",
    "allowed",
    "denied",
    "commands",
    "askSome",
  ]);
});

it("#7882: unrestricted choices leave no warning, and command restrictions say what they held back", () => {
  expect(
    read({
      tools: {
        profile: "full",
        allow: ["*"],
        deny: [],
        exec: { host: "gateway", ask: "off", security: "full" },
      },
      agents: { defaults: { sandbox: { mode: "off" } } },
    }),
  ).not.toHaveProperty("limits");
  expect(read({ tools: { exec: { mode: "deny" } } }).limits).toEqual(["noCommands"]);
  expect(read({ tools: { exec: { mode: "allowlist" } } }).limits).toEqual(["commands"]);
  expect(read({ tools: { profile: "minimal", deny: ["exec"] } }).limits).toEqual([
    "noCommands",
    "allowed",
  ]);
});

it("#7882: an unrecognized or unreadable limit warns once without losing the limits that could be read", () => {
  for (const tools of [
    null,
    { allow: DECOY },
    { deny: [null] },
    { profile: DECOY },
    { exec: { mode: DECOY } },
    { byProvider: { [DECOY]: false } },
    { sandbox: { tools: [] } },
  ]) {
    const bot = read({ tools, agents: { entries: { main: { sandbox: { mode: "all" } } } } });
    expect(bot.limits?.sort()).toEqual(["sandbox", "unknown"]);
    expect(JSON.stringify(bot)).not.toContain(DECOY);
  }
  expect(
    read({ agents: { defaults: { sandbox: { mode: DECOY, workspaceAccess: false } } } }).limits,
  ).toEqual(["unknown"]);
});
