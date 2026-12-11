// Fast mode: a task's switch and a bot's switch, what each writes, where a task's speed comes
// from. The rule that nothing else writes a speed is test/fast-mode-writes.test.ts.
import { describe, expect, it } from "vitest";
import {
  botFastWords,
  FAST_MODE_COST,
  noFastModeWords,
  readCatalog,
  taskFastOf,
  taskFastWords,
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

describe("what a switch writes: what was pressed, once", () => {
  it("the task's switch goes to `sessions.patch` as `fastMode`, true or false and nothing else", async () => {
    const sent: unknown[] = [];
    const request = async (method: string, params: unknown) => {
      sent.push({ method, params });
      return { ok: true };
    };
    const target = { key: "agent:otto:dashboard:1", botId: "otto", sessionId: "s1" };
    await writeTaskModel(request, target, { fastMode: true });
    await writeTaskModel(request, target, { fastMode: false });
    expect(sent).toEqual([
      {
        method: "sessions.patch",
        params: { key: target.key, expectedSessionId: "s1", fastMode: true },
      },
      {
        method: "sessions.patch",
        params: { key: target.key, expectedSessionId: "s1", fastMode: false },
      },
    ]);
    const stamp = { gatewayId: "gateway-a", target: 1 };
    const command = { type: "setTaskModel", task: target, stamp };
    expect(parseBridgeCommand({ ...command, patch: { fastMode: false } })).toMatchObject({
      patch: { fastMode: false },
    });
    // Nothing clears a task's own speed, and no other value is written.
    for (const fastMode of [null, "ultrafast"])
      expect(() => parseBridgeCommand({ ...command, patch: { fastMode } })).toThrow(
        "invalid fast mode",
      );
  });

  it("a model the gateway confirms it does nothing for says so; unknown says nothing", () => {
    expect(
      readCatalog({
        models: [
          { id: "a", provider: "p", supportsFastMode: false },
          { id: "b", provider: "p", supportsFastMode: true },
          { id: "c", provider: "p" },
        ],
      }).map(({ id, supportsFast }) => ({ id, supportsFast })),
    ).toEqual([
      { id: "a", supportsFast: false },
      { id: "b", supportsFast: true },
      { id: "c", supportsFast: undefined },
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

  it("a press writes what was pressed, once, whatever the gateway's default", async () => {
    for (const gatewayDefault of [undefined, true, false]) {
      const fake = new AccountsGateway();
      if (gatewayDefault !== undefined) agents(fake).defaults.fastModeDefault = gatewayDefault;
      const { client } = await accountsClient({ gateway: fake });
      for (const on of [true, false, true]) {
        const before = patches(fake).length;
        await client.setBotFastMode("otto", on);
        expect(patches(fake).slice(before)).toEqual([
          { agents: { entries: { otto: { fastModeDefault: on } } } },
        ]);
        expect(agents(fake).entries.otto!.fastModeDefault).toBe(on);
      }
      // Already as pressed: nothing is written.
      const before = patches(fake).length;
      await client.setBotFastMode("otto", true);
      expect(patches(fake)).toHaveLength(before);
      // The gateway's own default stays exactly as it was.
      expect(agents(fake).defaults.fastModeDefault).toBe(gatewayDefault);
      client.stop();
    }
  });

  it("with only the model's own params on, off writes the bot's `false`", async () => {
    // An explicit `false` on the bot comes before the model's params in the gateway's order;
    // with the field removed instead, the bot's tasks would run fast while the switch said off.
    const fake = new AccountsGateway();
    agents(fake).defaults.models = { "acme/dev-1": { params: { fastMode: true } } };
    const { client } = await accountsClient({ gateway: fake });
    await client.setBotFastMode("otto", false);
    expect(agents(fake).entries.otto!.fastModeDefault).toBe(false);
    client.stop();
  });

  it("a confirmed save shows what was saved, even when the read after it fails", async () => {
    const { client, fake, accounts } = await accountsClient();
    const shown = () => accounts().bindings.find((each) => each.botId === "otto")?.fast;
    expect(shown()).toBeNull();
    fake.failStatusFor = "otto";
    await client.setBotFastMode("otto", true);
    expect(agents(fake).entries.otto!.fastModeDefault).toBe(true);
    expect(shown()).toBe(true);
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
    expect(FAST_MODE_COST).toBe(
      "Quicker and costs more: it uses your limit faster, or you pay extra.",
    );
    expect(FAST_MODE_COST).not.toMatch(/\d/);
  });

  it("a press refused because the model can't run fast: the model by its shown name, alone", () => {
    expect(noFastModeWords("Codex's default")).toBe(
      "Codex's default doesn't offer fast mode. To use fast mode, choose a model that offers it.",
    );
  });
});
