// Undo of a bot's change to its own settings or a skill: a failure that may pass is thrown with its kind, so
// the line keeps Undo, and a refusal that won't is thrown without. Over a stand-in client, and the
// kind as an engine's answer gives it.
import { gatewayStamp, refusalFields } from "@clawtrate/core";
import { FAULT_UNKNOWN, SETTING_UNDO_UNFINISHED } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { LINE_COMMANDS } from "../src/commands/lines.ts";
import { NotAvailable, OutcomeUnknownError } from "../src/errors.ts";
import { createRequests, EngineRefusal, NOT_CONNECTED } from "../src/requests.ts";

const connection = { status: "connected", gatewayId: "engine-a", target: 1, connectedAt: 1 };

type Undo = "undoBotSetting" | "undoLearnedSkill" | "undoMacLevel";
function undo(call: () => Promise<unknown>, type: Undo = "undoBotSetting") {
  const stamp = gatewayStamp(connection as never);
  const command = { type, botId: "ada", changeId: "c1", stamp };
  const client = { state: { connection }, call };
  return LINE_COMMANDS[type](command as never, { client } as never);
}
/** What the app hears of an Undo whose call fails with `error`: its words, and what crosses a host. */
const failing = (error: Error, type?: Undo) =>
  undo(() => Promise.reject(error), type).then(
    () => null,
    (thrown: Error) => ({ words: thrown.message, ...refusalFields(thrown) }),
  );

describe("#4239: Undo of a bot's own setting, as the app hears it", () => {
  it("#4239: a failure that may pass is thrown with its kind, and a refusal that won't without", async () => {
    expect(await undo(() => Promise.resolve({}))).toBeUndefined();
    const kind = "undo-unfinished";
    const said = new EngineRefusal(SETTING_UNDO_UNFINISHED, undefined, undefined, kind);
    // An engine from before the kind says only that it failed (`createRequests` words it).
    for (const error of [said, new EngineRefusal(FAULT_UNKNOWN)]) {
      expect(await failing(error)).toEqual({ words: SETTING_UNDO_UNFINISHED, kind });
    }
    for (const error of [new OutcomeUnknownError(), new Error(NOT_CONNECTED)]) {
      expect(await failing(error)).toEqual({ words: error.message, kind });
    }
    for (const reason of ["There is nothing to undo.", "not allowed"]) {
      expect(await failing(new EngineRefusal(reason))).toEqual({ words: reason });
    }
    const missing = new NotAvailable();
    expect(await failing(missing)).toEqual({ words: missing.message });
  });

  it("#4239: the kind is read from the engine's answer, and one this client doesn't know is dropped", async () => {
    const refusedWith = async (kind: string) => {
      const requests = createRequests("client");
      let id = "";
      const answer = requests.add("call", "bot.setting.undo", {}, (frame) => {
        id = frame.id;
        return true;
      });
      requests.settle({ t: "answer", id, ok: false, reason: SETTING_UNDO_UNFINISHED, kind });
      return answer.catch((error: unknown) => error);
    };
    expect(await refusedWith("undo-unfinished")).toMatchObject({
      reason: SETTING_UNDO_UNFINISHED,
      kind: "undo-unfinished",
    });
    expect(await refusedWith("something-newer")).toMatchObject({ kind: undefined });
  });
});

it("#4491: a skill's Undo that failed is thrown as one that may work next time, and a refusal is not", async () => {
  const failed = (error: Error) => failing(error, "undoLearnedSkill");
  const kind = "undo-unfinished";
  // An engine from before says only that it failed when a file could not be written.
  expect(await failed(new EngineRefusal(FAULT_UNKNOWN))).toEqual({
    words: SETTING_UNDO_UNFINISHED,
    kind,
  });
  expect(await failed(new Error(NOT_CONNECTED))).toEqual({ words: NOT_CONNECTED, kind });
  const refused = "That skill is too large to undo.";
  expect(await failed(new EngineRefusal(refused))).toEqual({ words: refused });
});

it("#4657: Undo of a bot's own change to View only names the bot and the change, and fails as the others do", async () => {
  const sent: unknown[] = [];
  const call = (...frame: unknown[]) => Promise.resolve(void sent.push(frame));
  await undo(call, "undoMacLevel");
  expect(sent).toEqual([["computer.level.undo", { botId: "ada", changeId: "c1" }]]);
  expect(await failing(new EngineRefusal(FAULT_UNKNOWN), "undoMacLevel")).toEqual({
    words: SETTING_UNDO_UNFINISHED,
    kind: "undo-unfinished",
  });
  const refused = "Your level was changed since.";
  expect(await failing(new EngineRefusal(refused), "undoMacLevel")).toEqual({ words: refused });
});
