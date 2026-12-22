// Undo of a bot's change to its own settings: a failure that may pass is thrown with its kind, so
// the line keeps Undo, and a refusal that won't is thrown without. Over a stand-in client, and the
// kind as an engine's answer gives it.
import { gatewayStamp, refusalFields } from "@clawtrate/core";
import { SETTING_UNDO_UNFINISHED } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { LINE_COMMANDS } from "../src/commands/lines.ts";
import { NotAvailable, OutcomeUnknownError } from "../src/errors.ts";
import { createRequests, EngineRefusal, NOT_CONNECTED } from "../src/requests.ts";

const connection = { status: "connected", gatewayId: "engine-a", target: 1, connectedAt: 1 };

function undo(call: () => Promise<unknown>) {
  const stamp = gatewayStamp(connection as never);
  const command = { type: "undoBotSetting", botId: "ada", changeId: "c1", stamp } as const;
  const client = { state: { connection }, call };
  return LINE_COMMANDS.undoBotSetting(command, { client } as never);
}
/** What the app hears of an Undo whose call fails with `error`: its words, and what crosses a host. */
const failing = (error: Error) =>
  undo(() => Promise.reject(error)).then(
    () => null,
    (thrown: Error) => ({ words: thrown.message, ...refusalFields(thrown) }),
  );

describe("#4239: Undo of a bot's own setting, as the app hears it", () => {
  it("#4239: a failure that may pass is thrown with its kind, and a refusal that won't without", async () => {
    expect(await undo(() => Promise.resolve({}))).toBeUndefined();
    const kind = "undo-unfinished";
    const said = new EngineRefusal(SETTING_UNDO_UNFINISHED, undefined, undefined, kind);
    // "failed": an engine from before the kind.
    for (const error of [said, new EngineRefusal("failed")]) {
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
