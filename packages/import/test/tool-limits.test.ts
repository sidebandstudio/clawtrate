// Only made-up settings, in the same temporary homes as the other reader checks.
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome } from "../src/index.ts";
import { DECOY, write } from "./make-home.ts";

const read = (settings: object, include = false) => {
  const dir = tempDir("oc-limits-");
  write(join(dir, "openclaw.json"), JSON.stringify(settings));
  if (include) write(join(dir, DECOY), JSON.stringify({ deny: ["exec"] }));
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
    "noWorkspace",
    "allowed",
    "denied",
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
    expect(bot.limits?.sort()).toEqual(["noWorkspace", "sandbox", "unknown"]);
    expect(JSON.stringify(bot)).not.toContain(DECOY);
  }
  expect(
    read({ agents: { defaults: { sandbox: { mode: DECOY, workspaceAccess: false } } } }).limits,
  ).toEqual(["unknown"]);
});

it("#7882: overriding only when to ask keeps the shared command restriction, and vice versa", () => {
  const limits = (mode: string, exec: object) =>
    read({
      tools: { exec: { mode } },
      agents: { entries: { main: { tools: { exec } } } },
    }).limits;
  expect(limits("deny", { ask: "off" })).toEqual(["noCommands"]);
  expect(limits("deny", { ask: "always" })).toEqual(["noCommands"]);
  for (const mode of ["allowlist", "ask", "auto"])
    expect(limits(mode, { ask: "off" })).toEqual(["commands"]);
  expect(limits("ask", { security: "allowlist" })).toEqual(["askSome"]);
  expect(limits("ask", { security: "full" })).toBeUndefined();
  expect(limits("auto", {})).toEqual(["askSome"]);
  expect(read({ tools: { exec: { ask: "on-miss" } } }).limits).toBeUndefined();
  expect(read({ tools: { exec: { ask: "on-miss", security: "full" } } }).limits).toBeUndefined();
});

it("#7882: a bot can inherit, set or lift a restriction to files in its folder", () => {
  const tools = { fs: { workspaceOnly: true } };
  expect(read({ tools }).limits).toEqual(["folderOnly"]);
  expect(read({ agents: { entries: { main: { tools } } } }).limits).toEqual(["folderOnly"]);
  expect(
    read({ tools, agents: { list: [{ id: "main", tools: { fs: { workspaceOnly: false } } }] } })
      .limits,
  ).toBeUndefined();
});

it("#7882: settings in another file count as possible limits without following the include or exposing its path", () => {
  const include = { $include: DECOY };
  for (const settings of [
    include,
    { agents: include },
    { agents: { defaults: include } },
    { agents: { entries: { ...include, main: {} } } },
    { agents: { entries: { main: include } } },
    { tools: include },
    { tools: { exec: include } },
    { tools: { allow: include, fs: { workspaceOnly: include }, exec: { mode: include } } },
    { tools: { sandbox: { tools: include } } },
    { agents: { defaults: { sandbox: include } } },
    { agents: { list: [{ id: "main", sandbox: { docker: include } }] } },
  ]) {
    const bot = read(settings, true);
    expect(bot.limits).toEqual(["included"]);
    expect(JSON.stringify(bot)).not.toContain(DECOY);
  }
  expect(read({ tools: { allow: ["read"], ...include } }).limits).toEqual(["included", "read"]);
});

it("#7882: sandbox limits apply only when on, default to no folder and inherit each tool list separately", () => {
  const tools = { sandbox: { tools: { allow: ["read"] } } };
  expect(
    read({ tools, agents: { defaults: { sandbox: { workspaceAccess: "ro" } } } }).limits,
  ).toBeUndefined();
  const defaults = { sandbox: { mode: "non-main" } };
  const main = { tools: { sandbox: { tools: { deny: ["browser"] } } } };
  expect(read({ tools, agents: { defaults, entries: { main } } }).limits).toEqual([
    "someChats",
    "noWorkspace",
    "read",
    "denied",
  ]);
});

it("#7882: command aliases and gateway and provider policies cannot silently lift limits", () => {
  for (const name of ["group:runtime", "bash", "*"])
    expect(read({ tools: { deny: [name] } }).limits).toContain("noCommands");
  expect(read({ tools: { gatewayPolicy: { allow: ["read"] } } }).limits).toEqual(["unknown"]);
  const policy = { profile: "full", exec: { mode: "deny" } };
  expect(read({ tools: { byProvider: { [DECOY]: policy } } }).limits).toEqual(["unknown"]);
});

it("#8171: a bot that asks before code written into a command has a limit, even where all else is allowed", () => {
  const limits = (shared: object, own: object = {}) =>
    read({
      tools: { exec: shared },
      agents: { entries: { main: { tools: { exec: own } } } },
    }).limits;
  const strict = { strictInlineEval: true };
  expect(limits({ ...strict, security: "full", ask: "off" })).toEqual(["askSome"]);
  expect(limits({ ...strict, mode: "full" })).toEqual(["askSome"]);
  // Set for all bots or for one, which can also lift it.
  expect(limits({}, strict)).toEqual(["askSome"]);
  expect(limits(strict, { mode: "full" })).toEqual(["askSome"]);
  expect(limits(strict, { strictInlineEval: false })).toBeUndefined();
  // Said once beside a wider one, and not at all where no command runs.
  expect(limits({ ...strict, mode: "allowlist" })).toEqual(["commands", "askSome"]);
  expect(limits({ ...strict, ask: "always" })).toEqual(["ask"]);
  expect(limits({ ...strict, mode: "deny" })).toEqual(["noCommands"]);
  expect(limits({ strictInlineEval: DECOY })).toEqual(["unknown"]);
  expect(limits({ strictInlineEval: { $include: DECOY } })).toEqual(["included"]);
});
