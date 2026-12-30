// What `bot.created` says of a `bot.create` or a `bot.duplicate` whose answer never reached the app
// that sent it (#1458), by the command's own id.
import { describe, expect, it } from "vitest";
import { EVENT_RETENTION_MS, type EngineRecord } from "../../src/index.ts";
import { testRecord } from "../helpers.ts";

const ROBIN = { name: "Robin", job: "Keeps notes.", agent: "codex" };
let at = 1000;
const send = (record: EngineRecord, id: string, kind: string, payload: object) =>
  record.commit({ id, kind, payload: payload as never, at: (at += 1) }).receipt;
const settle = (record: EngineRecord, botId: string, payload: object) =>
  send(record, `settle-${(at += 1)}`, "bot.settle", { botId, work: "create", ...payload });
const created = (record: EngineRecord, commandId: unknown) =>
  record.readers()["bot.created"]!({ commandId } as never);

describe("bot.created, a read", () => {
  it("#1458: says a bot being made, one made, one removed since and none, by the command's id alone", () => {
    const record = testRecord();
    expect(created(record, "press-1")).toEqual({ value: { state: "none" } });
    const { made } = send(record, "press-1", "bot.create", ROBIN);
    const botId = made[0]!;
    expect(created(record, "press-1")).toEqual({ value: { state: "making" } });
    settle(record, botId, { ok: true, bot: { ...ROBIN, id: botId } });
    expect(created(record, "press-1")).toEqual({ value: { state: "made", botId } });
    // The bot's name says nothing of a press, and neither does another command's id.
    expect(created(record, "press-2")).toEqual({ value: { state: "none" } });
    send(record, "a-task", "task.create", { botId });
    expect(created(record, "a-task")).toEqual({ value: { state: "none" } });
    settle(record, botId, { work: "remove", ok: true, entry: "robin" });
    expect(created(record, "press-1")).toEqual({ value: { state: "removed" } });
  });

  it("#1458: says why there is none: refused, or failed while it was made", () => {
    const record = testRecord();
    send(record, "first", "bot.create", ROBIN);
    const { error } = send(record, "same-name", "bot.create", ROBIN);
    expect(error).toContain("already called Robin");
    expect(created(record, "same-name")).toEqual({ value: { state: "refused", refused: error } });
    const [wren] = send(record, "wren", "bot.create", { ...ROBIN, name: "Wren" }).made;
    settle(record, wren!, { ok: false, failure: "unavailable" });
    expect(created(record, "wren")).toEqual({
      value: {
        state: "refused",
        refused: "Its folder couldn't be made. Delete the bot, then make it again.",
      },
    });
  });

  it("#1458: a failed copy says the file that stopped it, and once deleted for good a bot reads as removed, also when its id is another's", () => {
    const record = testRecord();
    const [robin] = send(record, "robin", "bot.create", ROBIN).made;
    settle(record, robin!, { ok: true, bot: { ...ROBIN, id: robin } });
    const copy = { failure: "changed", file: "trip.txt" };
    const [failed] = send(record, "copy", "bot.duplicate", {
      botId: robin,
      name: "Robin copy",
    }).made;
    settle(record, failed!, { ok: false, failure: "changed", copy });
    expect(created(record, "copy")).toEqual({ value: { state: "refused", copy } });

    settle(record, robin!, { work: "remove", ok: true, entry: "robin" });
    settle(record, robin!, { work: "purge", ok: true, folder: "deleted" });
    expect(created(record, "robin")).toEqual({ value: { state: "removed" } });
    const [again] = send(record, "another", "bot.create", ROBIN).made;
    expect(again).toBe(robin);
    expect(created(record, "robin")).toEqual({ value: { state: "removed" } });
    expect(created(record, "another")).toEqual({ value: { state: "making" } });
  });

  it("#1458: answers the same once events are pruned, and a bad id is a bad read", () => {
    const record = testRecord();
    const [botId] = send(record, "press", "bot.create", ROBIN).made;
    settle(record, botId!, { ok: true, bot: { ...ROBIN, id: botId } });
    record.prune(at + EVENT_RETENTION_MS + 1);
    expect(created(record, "press")).toEqual({ value: { state: "made", botId } });
    for (const id of ["", 7, undefined, "x".repeat(257)])
      expect(created(record, id)).toEqual({ refused: "Bad read." });
  });

  it("#7012: once a Create's id is closed with a name no bot can have, the Create that still comes makes no bot beside the one made since", () => {
    const record = testRecord();
    const listed = () => record.view((state) => state.bots().map((bot) => bot.id));
    const before = listed();
    const closing = { name: " ", job: "", agent: "codex" };
    const refused = send(record, "slow", "bot.create", closing);
    expect(refused).toMatchObject({ status: "refused", made: [] });
    expect(created(record, "slow")).toMatchObject({ value: { state: "refused" } });
    const [other] = send(record, "again", "bot.create", ROBIN).made;
    // The first one arrives after all, whatever it was to make.
    for (const late of [ROBIN, { ...ROBIN, name: "Wren" }])
      expect(send(record, "slow", "bot.create", late)).toEqual(refused);
    expect(listed()).toEqual([...before, other]);
    // One that came first keeps its bot, and closing its id says which.
    expect(send(record, "again", "bot.create", closing).made[0]).toBe(other);
    expect(listed()).toEqual([...before, other]);
  });
});
