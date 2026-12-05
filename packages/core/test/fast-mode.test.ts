// Fast mode: a task's switch and a bot's switch, what each writes and clears, where a task's speed
// comes from, and the rule that nothing else in Clawtrate writes a speed.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  botFastWords,
  FAST_MODE_COST,
  fastSwitchWrite,
  inheritedTaskFast,
  readCatalog,
  taskFastOf,
  taskFastWords,
  type TaskFast,
} from "../src/index.ts";
import { mapSessionRow } from "../src/mapping.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { writeTaskModel } from "../src/task-model.ts";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";

const row = (over: Record<string, unknown>) => ({
  key: "agent:otto:dashboard:1",
  sessionId: "s1",
  agentId: "otto",
  updatedAt: 1,
  ...over,
});

describe("where a task's speed comes from, as its session row says", () => {
  const words = (over: Record<string, unknown>, which: "bot" | "gateway" | null = null) => {
    const task = mapSessionRow(row(over));
    return task?.fast ? taskFastWords(task.fast, "Otto", which) : undefined;
  };

  it("names each place the gateway reports, and nothing when nothing is set", () => {
    // The task itself: a switch here, or a directive-only `/fast` message, kept on the session.
    expect(
      words({ fastMode: true, effectiveFastMode: true, effectiveFastModeSource: "session" }),
    ).toBe("Set for this task");
    // The bot's `fastModeDefault`, or the gateway's `agents.defaults.fastModeDefault`: one source
    // to the gateway, told apart only from a config this device read.
    const agent = { effectiveFastMode: true, effectiveFastModeSource: "agent" };
    expect(words(agent, "bot")).toBe("From Otto's settings");
    expect(words(agent, "gateway")).toBe("From the gateway's default");
    expect(words(agent, null)).toBe("From Otto's or the gateway's default");
    // A model's own `params.fastMode`.
    expect(words({ effectiveFastMode: true, effectiveFastModeSource: "config" })).toBe(
      "From the gateway's setting for this model",
    );
    // Nothing set: off, and no line.
    expect(words({ effectiveFastMode: false, effectiveFastModeSource: "default" })).toBeNull();
  });

  it("shows a value the switch doesn't write by its name", () => {
    expect(words({ effectiveFastMode: "auto", effectiveFastModeSource: "agent" }, "bot")).toBe(
      "Auto · from Otto's settings",
    );
    expect(
      words({
        fastMode: "ultrafast",
        effectiveFastMode: "ultrafast",
        effectiveFastModeSource: "session",
      }),
    ).toBe("Ultrafast · set for this task");
  });

  it("a row that doesn't report fast mode gets no speed, so no switch", () => {
    expect(mapSessionRow(row({}))?.fast).toBeUndefined();
    expect(mapSessionRow(row({ effectiveFastMode: true }))?.fast).toBeUndefined();
    expect(taskFastOf({ effectiveFastMode: "fast", effectiveFastModeSource: "session" })).toEqual(
      {},
    );
  });

  it("keeps the task's own override apart from what it resolves to", () => {
    expect(
      mapSessionRow(
        row({ fastMode: false, effectiveFastMode: false, effectiveFastModeSource: "session" }),
      )?.fast,
    ).toEqual({ mode: false, from: "task", own: false });
  });
});

describe("what a switch writes: an override is kept only while it differs from what is inherited", () => {
  it("writes the other value, and clears when turned to what is inherited", () => {
    expect(fastSwitchWrite(false, true)).toBe(true);
    expect(fastSwitchWrite(false, false)).toBeNull();
    expect(fastSwitchWrite(true, false)).toBe(false);
    expect(fastSwitchWrite(true, true)).toBeNull();
    // Auto and ultrafast run fast: turning on clears, turning off writes `false`.
    expect(fastSwitchWrite("auto", true)).toBeNull();
    expect(fastSwitchWrite("ultrafast", false)).toBe(false);
    // What is inherited unread: the value is written.
    expect(fastSwitchWrite(null, false)).toBe(false);
  });

  it("a task inherits what its row says unless the speed is its own; then its bot's model row", () => {
    const fromBot: TaskFast = { mode: true, from: "defaults" };
    expect(inheritedTaskFast(fromBot, undefined)).toBe(true);
    const own: TaskFast = { mode: true, from: "task", own: true };
    expect(inheritedTaskFast(own, { fast: "auto" })).toBe("auto");
    expect(inheritedTaskFast(own, {})).toBe(false);
    expect(inheritedTaskFast(own, undefined)).toBeNull();
  });

  it("the task's switch goes to `sessions.patch` as `fastMode`, null to inherit again", async () => {
    const sent: unknown[] = [];
    const request = async (method: string, params: unknown) => {
      sent.push({ method, params });
      return { ok: true };
    };
    const target = { key: "agent:otto:dashboard:1", botId: "otto", sessionId: "s1" };
    await writeTaskModel(request, target, { fastMode: true });
    await writeTaskModel(request, target, { fastMode: null });
    expect(sent).toEqual([
      {
        method: "sessions.patch",
        params: { key: target.key, expectedSessionId: "s1", fastMode: true },
      },
      {
        method: "sessions.patch",
        params: { key: target.key, expectedSessionId: "s1", fastMode: null },
      },
    ]);
    const stamp = { gatewayId: "gateway-a", target: 1 };
    const command = { type: "setTaskModel", task: target, stamp };
    expect(parseBridgeCommand({ ...command, patch: { fastMode: null } })).toMatchObject({
      patch: { fastMode: null },
    });
    expect(() => parseBridgeCommand({ ...command, patch: { fastMode: "ultrafast" } })).toThrow(
      "invalid fast mode",
    );
  });

  it("a model the gateway confirms it does nothing for says so; unknown says nothing", () => {
    expect(
      readCatalog({
        models: [
          { id: "a", provider: "p", supportsFastMode: false },
          { id: "b", provider: "p", supportsFastMode: true, effectiveFastMode: "auto" },
          { id: "c", provider: "p" },
        ],
      }).map(({ id, supportsFast, fast }) => ({ id, supportsFast, fast })),
    ).toEqual([
      { id: "a", supportsFast: false, fast: undefined },
      { id: "b", supportsFast: true, fast: "auto" },
      { id: "c", supportsFast: undefined, fast: undefined },
    ]);
  });
});

describe("the bot's switch writes `agents.entries.<bot>.fastModeDefault` and nothing else", () => {
  type Patch = { raw: string };
  const patches = (fake: AccountsGateway) =>
    (fake.gateway.calls("config.patch") as Patch[]).map((each) => JSON.parse(each.raw) as unknown);
  const agents = (fake: AccountsGateway) =>
    fake.config.agents as {
      defaults: Record<string, unknown>;
      entries: Record<string, Record<string, unknown>>;
    };

  it("on writes true, off clears, with the gateway's default unset", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.setBotFastMode("otto", true);
    expect(patches(fake).at(-1)).toEqual({
      agents: { entries: { otto: { fastModeDefault: true } } },
    });
    expect(accounts().bindings.find((each) => each.botId === "otto")?.fast).toBe(true);
    await client.setBotFastMode("otto", false);
    expect(patches(fake).at(-1)).toEqual({
      agents: { entries: { otto: { fastModeDefault: null } } },
    });
    expect(agents(fake).entries.otto).not.toHaveProperty("fastModeDefault");
    // Already as asked: nothing is written.
    const before = patches(fake).length;
    await client.setBotFastMode("otto", false);
    expect(patches(fake)).toHaveLength(before);
    client.stop();
  });

  it("against a gateway default that is on: off writes false, on clears it", async () => {
    const fake = new AccountsGateway();
    agents(fake).defaults.fastModeDefault = true;
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accounts().defaults?.fast).toBe(true);
    await client.setBotFastMode("otto", false);
    expect(patches(fake).at(-1)).toEqual({
      agents: { entries: { otto: { fastModeDefault: false } } },
    });
    await client.setBotFastMode("otto", true);
    expect(patches(fake).at(-1)).toEqual({
      agents: { entries: { otto: { fastModeDefault: null } } },
    });
    // The gateway's own default stays exactly as it was.
    expect(agents(fake).defaults.fastModeDefault).toBe(true);
    client.stop();
  });

  it("never writes `agents.defaults` or a model's params, and needs admin", async () => {
    const { client, fake } = await accountsClient();
    await client.setBotFastMode("pip", true);
    await client.setBotFastMode("pip", false);
    for (const patch of patches(fake)) {
      const text = JSON.stringify(patch);
      expect(text).not.toContain("defaults");
      expect(text).not.toContain("params");
    }
    const stamp = { gatewayId: "gateway-a", target: 1 };
    expect(parseBridgeCommand({ type: "setBotFastMode", botId: "pip", on: true, stamp })).toEqual({
      type: "setBotFastMode",
      botId: "pip",
      on: true,
      stamp,
    });
    expect(() =>
      parseBridgeCommand({ type: "setBotFastMode", botId: "pip", on: "auto", stamp }),
    ).toThrow("invalid fast mode");
    client.stop();
    const reader = await accountsClient({ scopes: ["operator.read", "operator.write"] });
    await expect(reader.client.setBotFastMode("pip", true)).rejects.toThrow();
    reader.client.stop();
  });

  it("the bot's line: a value it doesn't write by name, the gateway's default, then the cost", () => {
    expect(botFastWords(null, null)).toBe(FAST_MODE_COST);
    expect(botFastWords(null, true)).toBe(`On by the gateway's default. ${FAST_MODE_COST}`);
    expect(botFastWords(false, true)).toBe(FAST_MODE_COST);
    expect(botFastWords("auto", null)).toBe(`Set to Auto. ${FAST_MODE_COST}`);
    expect(FAST_MODE_COST).not.toMatch(/\d|faster replies|quicker/i);
  });
});

// Off unless the person turns it on: the two switches are the only writes of a speed. Setup, a new
// bot, a copy of a bot and every other flow write none. A file that names fast mode and isn't here
// fails this test: check it writes no speed, then add it with what it does.
describe("every place in Clawtrate that names fast mode", () => {
  const ROOT = join(import.meta.dirname, "../../..");
  const SCANNED = [
    "packages/core/src",
    "packages/ui/src",
    "packages/relay-protocol/src",
    "apps/desktop/src",
    "apps/mobile/src",
    "plugins",
  ];
  const NAMES_IT: Record<string, string> = {
    "packages/core/src/fast-mode.ts": "reads a row's speed; the words",
    "packages/core/src/accounts.ts": "reads the bot's and the gateway's default, and models.list",
    "packages/core/src/accounts-engine.ts": "reads the bot's default; setFastMode writes it",
    "packages/core/src/state-bounds.ts": "keeps the row's three fields",
    "packages/core/src/bridge.ts": "checks the switches' commands",
    "packages/core/src/client.ts": "passes the bot's switch on; keeps a cleared override cleared",
    "packages/core/src/task-model.ts": "writeTaskModel sends the task's switch",
    "packages/ui/src/TaskModel.tsx": "the task's switch",
    "packages/ui/src/task-model.ts": "the grey line after the task's switch",
    "packages/ui/src/bots/FastModeSwitch.tsx": "the switches",
    "packages/ui/src/bots/BotSettings.tsx": "the bot's switch",
    "apps/desktop/src/fixture/accounts.ts": "the pictures' bot switch, as the engine writes it",
    "apps/desktop/src/fixture/task-model.ts": "the pictures' task switch, as core writes it",
  };
  const files = (dir: string): string[] => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      if (name === "node_modules" || name === "dist" || name === "test") return [];
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
    });
  };
  const sources = SCANNED.flatMap((dir) => files(join(ROOT, dir))).map((path) => ({
    path: relative(ROOT, path),
    text: readFileSync(path, "utf8"),
  }));
  const naming = sources.filter(({ text }) => /fastMode|setBotFastMode|fast_mode/.test(text));

  it("is listed, with what it does", () => {
    expect(naming.map(({ path }) => path).sort()).toEqual(Object.keys(NAMES_IT).sort());
  });

  it("writes the bot's default in setFastMode alone, and a task's only through writeTaskModel", () => {
    const sites = (pattern: RegExp) =>
      naming.flatMap(({ path, text }) =>
        [...text.matchAll(pattern)].map((match) => ({ path, at: match.index })),
      );
    const engine = naming.find(({ path }) => path.endsWith("accounts-engine.ts"))!.text;
    const start = engine.indexOf("async setFastMode(");
    const end = engine.indexOf("\n  }\n", start);
    const botWrites = sites(/\bfastModeDefault\s*:/g);
    expect(botWrites.map(({ path }) => path)).toEqual(["packages/core/src/accounts-engine.ts"]);
    expect(botWrites[0]!.at).toBeGreaterThan(start);
    expect(botWrites[0]!.at).toBeLessThan(end);
    // A speed as a key of something sent: core's one request, and the switch's save that goes
    // through it (`setTaskModel`).
    expect(
      [...new Set(sites(/[{,]\s*fastMode\b\s*[:},]/g).map(({ path }) => path))].sort(),
    ).toEqual(["packages/core/src/task-model.ts", "packages/ui/src/TaskModel.tsx"]);
    for (const { text } of naming) {
      expect(text).not.toMatch(/defaults\s*:\s*\{[^}]*fastMode/);
      expect(text).not.toMatch(/params\s*:\s*\{[^}]*fast_?[mM]ode/);
    }
  });
});
