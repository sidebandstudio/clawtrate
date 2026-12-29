// A bot whose folder couldn't be made has no name of its own (#7095): a person's next bot of that name
// takes its place, with its id and its chat. One whose folder went later keeps its name.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { botNamed } from "../../src/tools/message-bot.ts";
import { recordPath, testRecord } from "../helpers.ts";

const TAKEN = "Another bot is already called Otto.";

function bots() {
  const path = recordPath();
  const record = testRecord(path);
  onTestFinished(() => record.close());
  let nth = 0;
  let at = 1000;
  const run = (kind: string, payload: Record<string, unknown>, id = `cmd-${(nth += 1)}`) =>
    record.commit({ id, kind, payload, at: (at += 1) }).receipt;
  const create = (name: string, more = {}, id?: string) =>
    run("bot.create", { name, job: "Keeps notes.", agent: "codex", ...more }, id);
  /** The file work reports, and is over. */
  const settle = (botId: string, payload: Record<string, unknown>) => {
    run("bot.settle", { botId, work: "create", ...payload });
    const db = new DatabaseSync(path);
    db.exec("UPDATE effects SET status = 'succeeded'");
    db.close();
  };
  /** Makes one whose folder is there. */
  const made = (name: string) => {
    const [botId] = create(name).made;
    const bot = { id: botId, name, job: "Keeps notes.", agent: "codex" };
    settle(botId!, { ok: true, bot });
    return botId!;
  };
  /** Asks for one whose folder can't be made. */
  const failed = (name: string, failure = "unavailable", id?: string) => {
    const [botId, main] = create(name, {}, id).made;
    settle(botId!, { ok: false, failure });
    return { botId: botId!, main: main! };
  };
  const listed = () =>
    record
      .shell()
      .bots.filter(({ id }) => id !== "bot-1")
      .map(({ id, name, status }) => [id, name, status]);
  const created = (commandId: string) => record.readers()["bot.created"]!({ commandId } as never);
  return { path, record, run, create, settle, made, failed, listed, created };
}

describe("#7095: the name of a bot that was never made", () => {
  it("#7095: Create works again, in the failed bot's place, under its id and with its chat", () => {
    const e = bots();
    const { botId, main } = e.failed("Otto");
    // Pressed while there is still no room: one bot is listed, not one more each time.
    for (const name of ["Otto", "OTTO"]) expect(e.failed(name)).toEqual({ botId, main });
    expect(e.listed()).toEqual([[botId, "OTTO", "failed"]]);

    const again = e.create("Otto", { job: "Waters the garden." });
    expect(again).toMatchObject({ status: "accepted", made: [botId, main] });
    expect(e.listed()).toEqual([[botId, "Otto", "creating"]]);
    e.settle(botId, { ok: true, bot: { id: botId, name: "Otto", agent: "codex" } });
    expect(e.listed()).toEqual([[botId, "Otto", "ready"]]);
    const tasks = e.record.shell().tasks.filter((task) => task.botId === botId);
    expect(tasks).toMatchObject([{ id: main, isMain: true }]);
    expect(e.run("message.send", { taskId: main, text: "Water the beds" }).error).toBeNull();
  });

  it("#7095: a bot being made, one that is there and one whose folder went keep their names", () => {
    const e = bots();
    const [first] = e.create("Otto").made;
    expect(e.create("otto").error).toBe(TAKEN);
    e.settle(first!, { ok: true, bot: { id: first, name: "Otto", agent: "codex" } });
    expect(e.create("Otto").error).toBe(TAKEN);
    e.run("bot.folder", { botId: first, missing: true });
    expect(e.listed()).toEqual([[first, "Otto", "failed"]]);
    expect(e.create("Otto").error).toBe(TAKEN);
  });

  it("#7095: a folder already there in its place leaves the failed bot, and the new one gets another", () => {
    const e = bots();
    const { botId } = e.failed("Otto", "exists");
    const [next] = e.create("Otto").made;
    expect(next).not.toBe(botId);
    expect(e.listed()).toEqual([
      [botId, "Otto", "failed"],
      [next, "Otto", "creating"],
    ]);
  });

  it("#7095: a copy and a rename find the name free and take nothing away, also a copy that fails", () => {
    const e = bots();
    const robin = e.made("Robin");
    const { botId, main } = e.failed("Otto");
    const [copy] = e.run("bot.duplicate", { botId: robin, name: "Otto" }).made;
    expect(copy).not.toBe(botId);
    e.settle(copy!, { ok: false, failure: "unavailable", copy: { failure: "unavailable" } });
    expect(e.listed()).toEqual([
      [robin, "Robin", "ready"],
      [botId, "Otto", "failed"],
    ]);
    expect(e.record.shell().tasks.some(({ id }) => id === main)).toBe(true);

    // Called by its name, the bot that is there is meant; the failed one only when it is alone.
    const called = () => e.record.view((state) => botNamed(state.bots(), "Otto")?.id);
    expect(called()).toBe(botId);
    const [there] = e.run("bot.duplicate", { botId: robin, name: "Otto" }).made;
    e.settle(there!, { ok: true, bot: { id: there, name: "Otto", agent: "codex" } });
    expect(called()).toBe(there);
    expect(e.listed()).toContainEqual([botId, "Otto", "failed"]);

    e.failed("Wren");
    expect(e.run("bot.rename", { botId: robin, name: "Wren" }).error).toBeNull();
  });

  it("#7095: who asked for the bot that failed isn't said to have made the one in its place", () => {
    const e = bots();
    const robin = e.made("Robin");
    const { botId } = e.failed("Otto");
    const db = new DatabaseSync(e.path);
    onTestFinished(() => db.close());
    db.prepare(
      `INSERT INTO bot_makes (id, bot_id, maker_id, task_id, turn_id, message_id, depth)
       VALUES ('make', ?, ?, 'task', 'turn', 'message', 1)`,
    ).run(botId, robin);
    e.create("Otto");
    expect(db.prepare("SELECT * FROM bot_makes").all()).toEqual([]);
  });

  it("#7095: with a team the new bot starts a chat of its own: the failed one's is its person's", () => {
    const e = bots();
    const { botId, main } = e.failed("Otto");
    const db = new DatabaseSync(e.path);
    db.exec("INSERT INTO people (id, name, role, added_at) VALUES ('sam', 'Sam', 'manager', 0)");
    db.close();
    const [next, chat] = e.create("Otto").made;
    expect(next).not.toBe(botId);
    expect(chat).not.toBe(main);
  });

  it("#7095: the press that failed is still told so once another took its place", () => {
    const e = bots();
    e.failed("Otto", "unavailable", "press-1");
    const before = e.created("press-1");
    expect(before).toMatchObject({ value: { state: "refused" } });
    e.create("Otto", {}, "press-2");
    expect(e.created("press-1")).toMatchObject({ value: { state: "refused" } });
    expect(e.created("press-2")).toEqual({ value: { state: "making" } });
  });
});
