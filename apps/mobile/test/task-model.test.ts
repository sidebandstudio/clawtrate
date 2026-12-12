// A chat's model on iPhone, apart from a connection: the bridge's model change, a task row's
// inherited model, the picker's groups and words, and which confirmed changes the chat says.
// Changing it through a gateway's client is in task-model-gateway.test.ts; on the engine, in
// engine-task-model.test.ts.

import { mapSessionRow, parseBridgeCommand, type CatalogModel } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  changesHere,
  chosenModelPatch,
  modelChangeWords,
  modelGroups,
  requestedTaskEffort,
  taskModelSummary,
  type ModelChange,
} from "../src/presentation/task-model.ts";

const KEY = "agent:otto:disk-space";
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

describe("F-045: a chat's model change as the bridge takes it", () => {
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
