import {
  createBridgeSession,
  gatewayStamp,
  mapSessionRow,
  parseBridgeCommand,
  type CatalogModel,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { grantingGateway, KEY, openTask } from "../../../packages/core/test/client-harness.ts";
import { deferred, GatewayError, until } from "../../../packages/core/test/fake-gateway.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import {
  canChooseTaskModel,
  changesHere,
  chosenModelPatch,
  modelChangeWords,
  modelGroups,
  requestedTaskEffort,
  taskModelSummary,
  type ModelChange,
} from "../src/presentation/task-model.ts";

const target = { key: KEY, botId: "otto", sessionId: "disk-session" };
const dev1: CatalogModel = {
  provider: "scripted",
  id: "dev-1",
  name: "One",
  available: true,
  levels: ["off", "low", "medium"],
  defaultLevel: "low",
};
const dev2 = {
  ...dev1,
  id: "dev-2",
  name: "Two",
  levels: ["medium", "high"],
  defaultLevel: "high",
};
const refusal = new GatewayError({ code: "INVALID_REQUEST", message: "This model is disabled." });

async function setup(options: { active?: boolean; readOnly?: boolean; old?: boolean } = {}) {
  const gateway = grantingGateway();
  const connect = gateway.connectReply;
  gateway.connectReply = (params, url) => {
    const reply = connect(params, url);
    if (!reply.ok) return reply;
    const features = (reply.payload as { features: { methods: string[] } }).features;
    features.methods = options.old ? ["models.list"] : ["models.list", "sessions.patch"];
    return reply;
  };
  let row = {
    ...target,
    agentId: target.botId,
    model: "dev-1",
    modelProvider: "scripted",
    hasActiveRun: options.active === true,
    thinkingLevel: "medium" as string | null,
    modelOverrideSource: null as string | null,
  };
  const list = () => ({ sessions: [row], hasMore: false });
  gateway.handlers["agents.list"] = () => ({ agents: [{ id: "otto" }], defaultId: "otto" });
  gateway.handlers["sessions.list"] = list;
  gateway.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: list() });
  gateway.handlers["sessions.describe"] = () => ({ session: row });
  gateway.handlers["models.list"] = () => ({
    models: [
      { ...dev2, thinkingLevels: dev2.levels.map((id) => ({ id })), thinkingDefault: "high" },
    ],
  });
  gateway.handlers["sessions.patch"] = (raw) => {
    const patch = raw as { model?: string | null; thinkingLevel?: string | null };
    row = {
      ...row,
      model: patch.model?.slice("scripted/".length) ?? "dev-1",
      modelOverrideSource: patch.model ? "user" : null,
      thinkingLevel: patch.thinkingLevel ?? null,
    };
    return { ok: true };
  };
  const { client } = await openTask({
    gateway,
    client: { ...PHONE_CLIENT, readOnly: options.readOnly === true },
  });
  await until(() => client.state.connection.gatewayId !== null);
  const session = createBridgeSession(client);
  const stamp = gatewayStamp(client.state.connection);
  const patch = chosenModelPatch(dev2, "medium");
  const save = (change = patch) =>
    session.apply({ type: "setTaskModel", task: target, stamp, patch: change });
  const load = () => session.apply({ type: "listTaskModels", task: target, stamp });
  const changeRow = (patch: Partial<typeof row>) => {
    row = { ...row, ...patch };
    gateway.emit("sessions.changed", { session: row });
  };
  return { client, gateway, stamp, save, load, changeRow };
}

describe("F-045: the phone changes one chat's settings between turns", () => {
  it("lists the bot's catalogue with details, writes just the model and effort, and clears both overrides", async () => {
    const { client, gateway, save, load } = await setup();
    try {
      await expect(load()).resolves.toMatchObject({ status: "ready", models: [dev2] });
      expect(gateway.calls("models.list").at(-1)).toEqual({
        agentId: "otto",
        includeDetails: true,
      });
      await expect(save()).resolves.toMatchObject({
        patch: { model: "scripted/dev-2", thinkingLevel: "medium" },
      });
      expect(gateway.calls("sessions.patch")).toEqual([
        {
          key: KEY,
          expectedSessionId: target.sessionId,
          model: "scripted/dev-2",
          thinkingLevel: "medium",
        },
      ]);
      expect(taskModelSummary(client.state.tasksByBot.otto![0]!, "Otto")).toBe(
        "scripted/dev-2 · Medium",
      );
      await save({ thinkingLevel: "high" });
      expect(gateway.calls("sessions.patch").at(-1)).toEqual({
        key: KEY,
        expectedSessionId: target.sessionId,
        thinkingLevel: "high",
      });
      await save({ model: null, thinkingLevel: null });
      expect(taskModelSummary(client.state.tasksByBot.otto![0]!, "Otto")).toBe("Otto's own");
      expect(gateway.calls("sessions.patch").at(-1)).toMatchObject({
        model: null,
        thinkingLevel: null,
      });
    } finally {
      client.stop();
    }
  });

  it("holds a change while a turn runs and refuses a second request for the same chat", async () => {
    const { client, gateway, changeRow, save } = await setup({ active: true });
    try {
      const changed = save();
      const duplicate = save().then(
        () => null,
        (error: unknown) => error,
      );
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
      changeRow({ hasActiveRun: false });
      await expect(changed).resolves.toMatchObject({ previousEffort: "medium" });
      expect(await duplicate).toMatchObject({ message: "A model change is already waiting." });
      expect(gateway.calls("sessions.patch")).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("puts a new local send behind the change while the gateway answers", async () => {
    const { client, gateway, save } = await setup();
    try {
      const answer = deferred<{ ok: boolean }>();
      gateway.handlers["sessions.patch"] = () => answer.promise;
      const changed = save();
      await until(() => gateway.calls("sessions.patch").length === 1);
      client.sendMessage(KEY, "After the change");
      expect(client.state.transcripts[KEY]?.outbox.at(-1)?.status).toBe("queued");
      expect(gateway.calls("chat.send")).toHaveLength(0);
      answer.resolve({ ok: true });
      await changed;
      await until(() => gateway.calls("chat.send").length === 1);
    } finally {
      client.stop();
    }
  });

  it("says the gateway's refusal, and rereads a lost outcome without claiming a change", async () => {
    const { client, gateway, save } = await setup();
    try {
      gateway.handlers["sessions.patch"] = () => {
        throw refusal;
      };
      const before = gateway.calls("sessions.describe").length;
      await expect(save()).rejects.toThrow("This model is disabled.");
      expect(gateway.calls("sessions.describe")).toHaveLength(before);
      gateway.handlers["sessions.patch"] = () => ({});
      await expect(save()).rejects.toThrow("didn't confirm the model change");
      expect(gateway.calls("sessions.describe")).toHaveLength(before + 1);
    } finally {
      client.stop();
    }
  });

  it("discards a catalogue answer for a replaced task and never writes against the old id", async () => {
    const { client, gateway, load, save, changeRow } = await setup();
    try {
      const answer = deferred<{ models: [] }>();
      gateway.handlers["models.list"] = () => answer.promise;
      const reading = expect(load()).rejects.toThrow("This chat has changed");
      await until(() => gateway.calls("models.list").length === 1);
      changeRow({ sessionId: "new-session" });
      await until(() => client.state.tasksByBot.otto?.[0]?.sessionId === "new-session");
      answer.resolve({ models: [] });
      await reading;
      await expect(save()).rejects.toThrow("This chat has changed");
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
    } finally {
      client.stop();
    }
  });

  it("requires the opened gateway and an existing write grant, and recognizes older gateways", async () => {
    const { client, gateway, stamp, save } = await setup({ readOnly: true });
    try {
      expect(canChooseTaskModel(client.state, stamp)).toBe(false);
      await expect(save()).rejects.toThrow();
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
      expect(gateway.connects).toHaveLength(1);
    } finally {
      client.stop();
    }
    const writable = await setup();
    try {
      const elsewhere = { ...writable.stamp, gatewayId: "other" };
      expect(canChooseTaskModel(writable.client.state, elsewhere)).toBe(false);
      await expect(
        writable.client.setTaskModel(target, elsewhere, { model: null }, null),
      ).rejects.toThrow("another gateway");
      expect(writable.gateway.calls("sessions.patch")).toHaveLength(0);
    } finally {
      writable.client.stop();
    }
    const older = await setup({ old: true });
    try {
      await expect(older.load()).resolves.toEqual({ status: "unsupported" });
      await expect(older.save()).rejects.toThrow("This gateway is too old");
    } finally {
      older.client.stop();
    }
  });

  it("rejects extra bridge fields and keeps inherited gateway model separate from the override", () => {
    expect(() =>
      parseBridgeCommand({
        type: "setTaskModel",
        task: target,
        stamp: { target: 1, gatewayId: "gateway" },
        patch: { model: "scripted/dev-2", reasoningLevel: "high" },
      }),
    ).toThrow("invalid model change");
    const inherited = mapSessionRow({ ...target, model: "dev-1", modelProvider: "scripted" })!;
    expect(inherited).toMatchObject({ inheritedModel: "scripted/dev-1" });
    expect(inherited.modelOverride).toBeUndefined();
  });
});

describe("F-044 F-045: phone model words and confirmed changes", () => {
  it("filters by scrubbed model and provider names, keeps catalog order and carries availability", () => {
    const unavailable = { ...dev2, available: false };
    const other = { ...dev1, provider: "openai", id: "private-model" };
    const models = [dev1, unavailable, other];
    const scrub = (text: string) => text.replaceAll("private-model", "•••");
    expect([...modelGroups(models, "", scrub)]).toEqual([
      ["scripted", [dev1, unavailable]],
      ["openai", [other]],
    ]);
    expect([...modelGroups(models, "OpenAI", scrub).values()]).toEqual([[other]]);
    expect(modelGroups(models, "private-model", scrub).size).toBe(0);
    expect(modelGroups([{ ...dev1, provider: "private-model" }], "private-model", scrub).size).toBe(
      0,
    );
    expect(taskModelSummary({ effort: "private-model" }, "Otto", scrub)).toBe("Otto's own · •••");
    expect(modelChangeWords({ thinkingLevel: "private-model" }, "Otto", scrub)).toBe(
      "Effort changed to •••",
    );
    expect(chosenModelPatch(dev2, "medium")).toEqual({
      model: "scripted/dev-2",
      thinkingLevel: "medium",
    });
    expect(chosenModelPatch(dev2, "off").thinkingLevel).toBe("high");
    expect(chosenModelPatch({ ...dev2, levels: [] }, "off").thinkingLevel).toBeNull();
  });

  it("says only a confirmed change for this chat and keeps earlier effort ahead of the change", () => {
    const stamp = { target: 1, gatewayId: "same" };
    const change: ModelChange = {
      id: 1,
      target,
      stamp,
      at: 10,
      previousEffort: "low",
      patch: chosenModelPatch(dev2, "high"),
    };
    expect(changesHere([change], target, stamp)).toEqual([change]);
    expect(changesHere([change], { ...target, key: "agent:otto:other" }, stamp)).toEqual([]);
    expect(changesHere([change], { ...target, botId: "main" }, stamp)).toEqual([]);
    expect(changesHere([change], { ...target, sessionId: "new" }, stamp)).toEqual([]);
    expect(changesHere([change], target, { ...stamp, gatewayId: "other" })).toEqual([]);
    expect(changesHere([change], target, { ...stamp, target: 2 })).toEqual([]);
    expect(modelChangeWords(change.patch, "Otto")).toBe("Model changed to scripted/dev-2");
    expect(modelChangeWords({ thinkingLevel: "high" }, "Otto")).toBe("Effort changed to High");
    expect(modelChangeWords({ model: null, thinkingLevel: null }, "Otto")).toBe(
      "Using Otto's own model and effort.",
    );
    expect(requestedTaskEffort([change], 9, "high")).toBe("low");
    expect(requestedTaskEffort([change], 11, "low")).toBe("high");
  });
});
