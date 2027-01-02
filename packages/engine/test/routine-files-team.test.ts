// A routine's files (#6571) beside a bot team's routine (#6496): a team's routine is given none, what
// a person reviews names the exact files, and a held team comes before a missing file. No agent runs.
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { teamConfirmation } from "../src/checkins/commands.ts";
import { createCheckInScheduler } from "../src/checkins/scheduler.ts";
import { NO_TEAM_FILES } from "../src/checkins/team-target.ts";
import type { From } from "../src/turns/speaker.ts";
import { recordPath, testRecord } from "./helpers.ts";
import type { Frame } from "./socket.ts";

const HOUR = 3_600_000;
const NAME = "Delivery.xlsx";
const TEXT = `Count ${NAME}.`;
const MISSING = `${NAME} is missing. Choose it again.`;
const me: From = { owner: true, allowed: "owner" };
const lead = { botId: "bot-1", role: "Collect" };
const checker = { botId: "checker", role: "Check" };
const brief = {
  ...{ purpose: "brief", reads: [{ kind: "tasks" }] },
  deliver: { chat: true, phone: false },
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function setup() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  let at = Date.UTC(2026, 11, 27, 17);
  db.prepare(
    "INSERT INTO bots(id,name,picture_json,agent,permissions,created_at,status) VALUES (?,?,'null','codex','full',0,'ready')",
  ).run("checker", "checker");
  const send = (kind: string, payload: Frame, from?: From) =>
    record.commit({ kind, payload, at: ++at, id: randomUUID(), ...(from && { from }) }).receipt;
  const ok = (kind: string, payload: Frame) => {
    const { error, made } = send(kind, payload, me);
    expect(error, kind).toBeNull();
    return made[0]!;
  };
  const { botId } = lead;
  const teamId = ok("botTeam.create", {
    ...{ name: "Review", route: "open", leadBotId: botId, members: [lead, checker] },
  });
  const taskId = ok("botTeam.chat", { teamId });
  const own = ok("task.create", { botId });
  /** A file the person sent in the chat, with these bytes. */
  const file = (chat: string, text: string) => {
    const id = randomUUID();
    const messageId = randomUUID();
    db.prepare(
      `INSERT INTO messages (id, task_id, ordinal, role, text, status, created_at)
       SELECT ?, ?, COALESCE(MAX(ordinal), 0) + 1, 'person', 'Here.', 'sent', ? FROM messages
       WHERE task_id = ?`,
    ).run(messageId, chat, at, chat);
    db.prepare(
      `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES (?, ?, ?, ?, 'text/plain', ?, ?, ?)`,
    ).run(id, chat, messageId, NAME, text.length, hash(text), at);
    return id;
  };
  /** A file put in the chat for a routine's save. */
  const upload = (chat: string, text: string) =>
    ok("file.put", {
      ...{ taskId: chat, name: NAME, type: "text/plain", size: text.length, hash: hash(text) },
      forRoutine: true,
    });
  const unsent = (id: string) => record.view((state) => state.storedFile(id))?.messageId === null;
  const words = {
    ...{ botId, name: "Count", text: TEXT, target: "one-task" },
    schedule: { kind: "every", ms: HOUR, anchor: at },
  };
  const get = (id: string) => record.view((state) => state.checkIn(id)!);
  const kept = (id: string) => record.view((state) => state.keptFiles(id));
  const latest = () =>
    String(db.prepare("SELECT id FROM check_ins ORDER BY rowid DESC LIMIT 1").get()!.id);
  /** What a run of the routine was given, by name and bytes. */
  const ran = (id: string) =>
    db
      .prepare(
        `SELECT files.name, files.hash FROM messages JOIN files ON files.message_id = messages.id
         WHERE messages.check_in_id = ? ORDER BY messages.rowid`,
      )
      .all(id)
      .map((row) => [row.name, row.hash]);
  const runs = (id: string) =>
    db
      .prepare("SELECT status, reason FROM check_in_runs WHERE check_in_id = ? ORDER BY rowid")
      .all(id)
      .map((row) => ({ ...row }));
  return {
    ...{ db, send, ok, teamId, taskId, own, file, upload, unsent, words, get, kept, latest, ran },
    runs,
    /** Its next time comes, and how many runs that starts; `lost` is what the engine finds gone. */
    due: (id: string, lost: string[] = []) => {
      at = get(id).nextRunAt!;
      const clock = { now: () => at, after: () => () => {} };
      return createCheckInScheduler({ record, clock, lostFiles: () => lost }).tick();
    },
    /** The proof the owner is given now to keep the team, if they may. */
    proof: (id: string) =>
      record.view((state) => teamConfirmation(state, state.checkIn(id)!, me, at)?.proof),
  };
}

/** A held team's routine that keeps a file, as only a record from elsewhere could have it. */
function held() {
  const e = setup();
  e.ok("checkin.schedule", { ...e.words, taskId: e.taskId });
  const id = e.latest();
  const keep = (text: string, fileId = randomUUID()) => {
    e.db.prepare("DELETE FROM check_in_files WHERE check_in_id = ?").run(id);
    e.db
      .prepare(
        `INSERT INTO check_in_files (id, check_in_id, ordinal, name, type, size, hash)
         VALUES (?, ?, 0, ?, 'text/plain', ?, ?)`,
      )
      .run(fileId, id, NAME, text.length, hash(text));
    return fileId;
  };
  const fileId = keep("first");
  // As the upgrade leaves a routine whose team it can't prove unchanged.
  e.db
    .prepare(
      `UPDATE check_ins SET team_target = 'unconfirmed', team_confirm_chat = json_array(?, ?)
       WHERE id = ?`,
    )
    .run(e.taskId, e.teamId, id);
  return { ...e, id, fileId, keep };
}

it("#6571: a routine in a team's chat is given no files when it is made or changed", () => {
  const e = setup();
  const there = e.file(e.taskId, "first");
  const elsewhere = e.file(e.own, "other");
  for (const files of [[there], [elsewhere]]) {
    const made = { ...e.words, ...brief, taskId: e.taskId, files };
    expect(e.send("checkin.create", made, me).error).toBe(NO_TEAM_FILES);
    const asked = { ...e.words, taskId: e.taskId, files };
    expect(e.send("checkin.schedule", asked).error).toBe(NO_TEAM_FILES);
  }
  expect(e.db.prepare("SELECT count(*) AS n FROM check_ins").get()!.n).toBe(0);

  // One put for the save, in the team's chat or another, is refused too, and stays for another save.
  for (const id of [e.upload(e.taskId, "put"), e.upload(e.own, "put")]) {
    const made = { ...e.words, ...brief, taskId: e.taskId, files: [id] };
    expect(e.send("checkin.create", made, me).error).toBe(NO_TEAM_FILES);
    expect(e.unsent(id)).toBe(true);
    const own = e.ok("checkin.create", { ...e.words, target: "new-task", files: [id] });
    expect(e.kept(own)).toMatchObject([{ from: id, hash: hash("put") }]);
    expect(e.unsent(id)).toBe(false);
    e.ok("checkin.remove", { checkInId: own });
    e.ok("checkin.purge", { checkInId: own });
  }

  // The bot's own is made as before, though its words name a file there, and takes none after.
  e.ok("checkin.schedule", { ...e.words, taskId: e.taskId });
  const checkInId = e.latest();
  expect(e.get(checkInId)).not.toHaveProperty("files");
  for (const files of [[there], [elsewhere]])
    expect(e.send("checkin.update", { checkInId, files, name: "Other" }, me).error).toBe(
      NO_TEAM_FILES,
    );
  expect(e.get(checkInId)).toMatchObject({ name: "Count" });
  e.ok("checkin.update", { checkInId, files: [], name: "Other" });
  expect(e.get(checkInId)).toMatchObject({ name: "Other", taskId: e.taskId });
  expect(e.due(checkInId)).toBe(1);
  expect(e.ran(checkInId)).toEqual([]);
});

it("#6571: a routine a team's lead makes with a new task each run, and one in its own chat, keep the file", () => {
  const e = setup();
  e.file(e.taskId, "first");
  e.file(e.own, "other");
  for (const [target, taskId, text] of [
    ["new-task", e.taskId, "first"],
    ["one-task", e.own, "other"],
  ] as const) {
    e.ok("checkin.schedule", { ...e.words, target, taskId });
    const id = e.latest();
    expect(e.kept(id)).toMatchObject([{ name: NAME, hash: hash(text) }]);
    expect(e.due(id)).toBeGreaterThan(0);
    expect(e.ran(id)).toEqual([[NAME, hash(text)]]);
  }
});

it("#6571: a held team is said first, and neither way back undoes the other or runs a time that passed", () => {
  const e = held();
  const { id: checkInId } = e;
  expect(e.due(checkInId, [e.fileId])).toBe(0);
  const [hold] = e.runs(checkInId);
  expect(hold).toMatchObject({ status: "failed", reason: expect.stringContaining("team") });
  expect(e.get(checkInId)).toMatchObject({ enabled: false, pausedReason: "team-lost" });
  // Run now finds the file gone, and still says the team.
  e.ok("checkin.lost", { checkInId, lost: [e.fileId] });
  expect(e.send("checkin.run", { checkInId }, me).error).toBe(hold!.reason);
  // Choosing it again waits for the team, and what was put for that save stays for the next.
  const files = [e.upload(e.own, "again")];
  expect(e.send("checkin.update", { checkInId, files }, me).error).toBe(hold!.reason);
  expect(e.unsent(files[0]!)).toBe(true);

  // Keeping the team leaves the file missing: its time passes with nothing made and no second line.
  e.ok("checkin.confirmTeam", { checkInId, proof: e.proof(checkInId) });
  expect(e.get(checkInId)).toMatchObject({ enabled: true, files: [{ lost: true }] });
  const { nextRunAt } = e.get(checkInId);
  expect(e.due(checkInId)).toBe(0);
  expect(e.get(checkInId).nextRunAt).toBe(nextRunAt! + HOUR);
  expect(e.runs(checkInId)).toEqual([hold]);
  expect(e.send("checkin.run", { checkInId }, me).error).toBe(MISSING);

  // No other file takes its place, alone or beside it. The one it has may stay, or be removed.
  const [has] = e.kept(checkInId);
  for (const ids of [files, [has!.id, ...files], [e.file(e.own, "more")]])
    expect(e.send("checkin.update", { checkInId, files: ids }, me).error).toBe(NO_TEAM_FILES);
  expect(e.unsent(files[0]!)).toBe(true);
  e.ok("checkin.update", { checkInId, files: [has!.id], name: "Other" });
  expect(e.kept(checkInId)).toEqual([has]);

  // Removing it leaves the person's own pause, and runs nothing by itself.
  e.ok("checkin.disable", { checkInId });
  e.ok("checkin.update", { checkInId, files: [] });
  expect(e.get(checkInId)).toMatchObject({ enabled: false, pausedReason: "person" });
  expect(e.runs(checkInId)).toEqual([hold]);
  e.ok("checkin.enable", { checkInId });
  expect(e.due(checkInId)).toBe(1);
  expect(e.ran(checkInId)).toEqual([]);
});

it("#9532: a time that finds a team's file gone says once in its chat to remove it", () => {
  const e = held();
  const { id: checkInId } = e;
  e.due(checkInId);
  e.ok("checkin.confirmTeam", { checkInId, proof: e.proof(checkInId) });
  for (const lost of [[e.fileId], []]) expect(e.due(checkInId, lost)).toBe(0);
  const said = e.db.prepare("SELECT task_id, text FROM messages WHERE check_in_id = ?");
  expect(said.all(checkInId).map((row) => ({ ...row }))).toEqual([
    {
      task_id: e.taskId,
      text: `“Count” didn't run: ${NAME} is missing. Remove it in Routines.`,
    },
  ]);
});

it.each(["bytes", "id", "lost"])(
  "#6571: a file's changed %s makes a reviewed team stale, and turns nothing on",
  (what) => {
    const e = held();
    const { id: checkInId } = e;
    e.due(checkInId);
    const proof = e.proof(checkInId);
    expect(proof).toEqual(expect.any(String));
    // Same name and size each time.
    if (what === "bytes") e.keep("again", e.fileId);
    if (what === "id") e.keep("first");
    if (what === "lost") e.ok("checkin.lost", { checkInId, lost: [e.fileId] });
    expect(e.send("checkin.confirmTeam", { checkInId, proof }, me).error).toContain("Check the");
    expect(e.get(checkInId)).toMatchObject({ enabled: false, nextRunAt: null });
    const fresh = e.proof(checkInId);
    expect(fresh).not.toBe(proof);
    e.ok("checkin.confirmTeam", { checkInId, proof: fresh });
    expect(e.ran(checkInId)).toEqual([]);
  },
);

it("#6571: a team that changes before a file is saved is said first, and the file stays", () => {
  const e = held();
  const { id: checkInId } = e;
  e.due(checkInId);
  e.ok("checkin.confirmTeam", { checkInId, proof: e.proof(checkInId) });
  e.ok("checkin.lost", { checkInId, lost: [e.fileId] });
  const id = e.upload(e.own, "again");
  // Another device changes the team before the save comes.
  const members = [lead, { ...checker, role: "Compare" }];
  e.ok("botTeam.update", { teamId: e.teamId, revision: 1, members });
  expect(e.send("checkin.update", { checkInId, files: [id] }, me).error).toContain("The team or");
  expect(e.unsent(id)).toBe(true);
  expect(e.get(checkInId)).toMatchObject({ files: [{ id: e.fileId, lost: true }] });
  // Its next time says the team, once, and starts nothing.
  expect(e.due(checkInId)).toBe(0);
  expect(e.runs(checkInId)).toHaveLength(2);
  expect(e.runs(checkInId)[1]!.reason).toContain("team");
  expect(e.ran(checkInId)).toEqual([]);
});
