// What the app is told of a held team routine (`readRoutineTeam`, #6496), from the engine's answer.
import { expect, it } from "vitest";
import { ROUTINE_COMMANDS } from "../src/commands/routines.ts";
import { EngineRefusal } from "../src/requests.ts";

const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
/** The command's answer, on an engine that gives `answer` to its one read. */
async function read(answer: unknown, next?: true) {
  const reads: unknown[] = [];
  const client = {
    read: async (kind: string, payload: object) => {
      reads.push([kind, payload]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const command = { type: "readRoutineTeam" as const, id: "r1", ...(next && { next }) };
  const result = ROUTINE_COMMANDS.readRoutineTeam(command, { client } as never);
  const kind = next ? "checkin.nextTeam" : "checkin.teamRecovery";
  return result.finally(() => expect(reads).toEqual([[kind, { checkInId: "r1" }]]));
}
const answer = {
  ...{ hold: "team", reason: CHANGED, changes: [{ kind: "job", botId: "june" }] },
  chat: { taskId: "garden", botId: "otto", settled: true, mayReopen: true },
  ...{ resume: { refused: CHANGED }, run: { refused: CHANGED } },
};

it("#6496: the app keeps the engine's reason, changes, original chat and next run", async () => {
  expect(await read(answer)).toEqual({
    ...{ status: "read", hold: { kind: "team", reason: CHANGED }, changes: answer.changes },
    chat: { key: "garden", botId: "otto", settled: true, mayReopen: true },
    ...{ resume: { refused: CHANGED }, mayRun: false },
  });
  const open = { taskId: "garden", botId: "otto" };
  const back = { hold: null, reason: null, changes: [], chat: open, resume: { at: 5 }, run: {} };
  expect(await read(back)).toEqual({
    ...{ status: "read", hold: null, changes: [], resume: { at: 5 }, mayRun: true },
    chat: { key: "garden", botId: "otto", settled: false, mayReopen: false },
  });
});

it("#6496: a change of a kind this app doesn't know is left out", async () => {
  const changes = [{ kind: "weather", botId: "june" }, { kind: "__proto__" }, ...answer.changes];
  expect(await read({ ...answer, changes })).toMatchObject({ changes: answer.changes });
});

it("#6496: an engine from before it is told apart from a routine that isn't held and from a failed read", async () => {
  expect(await read(new EngineRefusal("unknown read"))).toEqual({ status: "unsupported" });
  expect(await read(null)).toEqual({ status: "not-held" });
  await expect(read(new EngineRefusal("not allowed"))).rejects.toThrow("not allowed");
  await expect(read(new Error("Not connected."))).rejects.toThrow("Not connected.");
});

it("#6496: only a held chat with a complete review can be confirmed", async () => {
  const confirmation = { chat: "Garden", lead: "Otto", proof: "review" };
  const lost = { ...answer, hold: "team-lost", chat: null };
  expect(await read({ ...lost, confirmation })).toMatchObject({ confirmation });
  for (const item of [
    lost,
    { ...answer, confirmation },
    { ...lost, confirmation: { ...confirmation, proof: "" } },
  ])
    expect(await read(item)).not.toHaveProperty("confirmation");
});

it("#6762: the next run's team is a read of its own, so an engine from before it is never taken to say all is well", async () => {
  expect(await read(null, true)).toEqual({ status: "not-held" });
  expect(await read(answer, true)).toMatchObject({ status: "read", hold: { kind: "team" } });
  expect(await read(new EngineRefusal("unknown read"), true)).toEqual({ status: "unsupported" });
});
