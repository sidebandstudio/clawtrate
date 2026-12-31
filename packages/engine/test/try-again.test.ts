// Try again on a run that failed (`message.send` with `again`): everything the person said into it
// goes once more, in order, as one new message with one run. Against the engine's record alone, each
// command committed as the person, the runner or the worker commits it. An app sends what it always
// sent, the first message's own words: the engine takes the rest along from its record.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sendAgainId } from "@clawtrate/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { Effect } from "../src/index.ts";
import type { From } from "../src/turns/speaker.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import type { Payload } from "../src/wire/frames.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";

const RESET = 50_000;
const HOUR = 60 * 60_000;
const ME: From = { allowed: "owner", owner: true };
const NOOR: From = { allowed: "manage", owner: false, person: "noor" };
/** A phone never marked as the owner's, nor as anyone's of a team. */
const PHONE: From = { allowed: "manage", owner: false, device: "phone" };
const MOVED =
  "This bot has moved to another plan or computer since. Send your message and files again as a new message.";

/** An engine with a chat of Ada's; `before`: that one's record, opened again by the next start. */
function engine(before?: { path: string; taskId: string }) {
  const path = before?.path ?? recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => {
    db.close();
    record.close();
  });
  db.prepare(
    `INSERT OR IGNORE INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
  ).run();
  let now = before === undefined ? 1000 : 10_000;
  const commit = (
    kind: string,
    payload: Payload,
    {
      from = ME,
      at = ++now,
      id = randomUUID() as string,
    }: { from?: From; at?: number; id?: string } = {},
  ) => record.commit({ id, kind, payload, at, from });
  const ok = (...given: Parameters<typeof commit>) => {
    const result = commit(...given);
    expect(result.receipt.status, `${given[0]}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const task = (title?: string) =>
    String(ok("task.create", { botId: "ada", ...(title && { title }) }).events[0]!.taskId);
  let taskId = before?.taskId ?? task();
  const messages = () => record.snapshot(taskId).messages;
  const send = (text: string, more: Payload = {}, how: Parameters<typeof commit>[2] = {}) =>
    ok("message.send", { taskId, text, ...more }, how).receipt.made[0]!;
  /** The message's turn begins, on a program that takes messages as it works. */
  const begin = (messageId: string) => {
    const turnId = record.view((state) => state.turnsOfMessage(messageId)).at(-1)!.id;
    ok("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    return turnId;
  };
  /** The words waiting to be given to a program were given. */
  const gave = () =>
    void db.exec("UPDATE effects SET status = 'succeeded' WHERE status IN ('pending', 'running')");
  /** Sent into the running turn, and given to its program. */
  const into = (text: string, more: Payload = {}, how: Parameters<typeof commit>[2] = {}) => {
    const messageId = send(text, more, how);
    ok("message.hand", { messageId });
    gave();
    return messageId;
  };
  /** The bot asks which bed, and `from` answers. */
  const answers = (turnId: string, text: string, from = ME) => {
    const card = { requestId: "q", kind: "question", prompt: "Which bed?", options: [] };
    ok("turn.request", { turnId, ...card, status: "open" });
    ok("request.answer", { turnId, requestId: "q", answer: { text } }, { from });
    gave();
  };
  /** A run that a routine or another bot begins, on a program that takes messages, in a new chat. */
  const begun = (by: "routine" | "bot", from = ME) => {
    let events;
    if (by === "routine") {
      const schedule = { kind: "every", ms: HOUR, anchor: 0 };
      const routine = { botId: "ada", name: "Morning", text: "Plan the day", schedule };
      const checkInId = ok("checkin.create", routine, { from }).receipt.made[0]!;
      ({ events } = ok("checkin.run", { checkInId }, { from }));
    } else {
      db.exec(`INSERT INTO bots
        (id, name, picture_json, agent, permissions, created_at, status, subscription)
        VALUES ('bo', 'Bo', 'null', 'codex', 'full', 0, 'ready', 'codex')`);
      taskId = String(ok("task.create", { botId: "bo" }).events[0]!.taskId);
      const asking = begin(send("Ask Ada"));
      const startedBy = { botId: "bo", taskId, turnId: asking, tool: "message_bot" };
      ({ events } = ok("task.start", { botId: "ada", text: "Plan the day", startedBy }));
    }
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    taskId = String(sent.taskId);
    return begin(String(sent.payload.messageId));
  };
  const fails = (turnId: string, more: Payload = {}) =>
    ok("turn.end", { turnId, status: "failed", failureKind: "process-ended", ...more });
  const file = (id: string, size = 1) => {
    db.prepare(
      `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES (?, ?, NULL, ?, 'text/plain', ?, 'example', 1)`,
    ).run(id, taskId, `${id}.txt`, size);
    return id;
  };
  /** What any app sends for the message: its own words and what it carries. */
  const own = (messageId: string): Payload => {
    const { text, files, links, replyTo, quotes } = messages().find(({ id }) => id === messageId)!;
    return {
      ...{ taskId, text },
      ...(files.length > 0 && { files: files.map(({ id }) => id) }),
      ...(links.length > 0 && { links: links.map((link) => link.taskId) }),
      ...(replyTo && { replyTo: replyTo.messageId }),
      ...(quotes && { quotes }),
    };
  };
  const again = (messageId: string, more: Payload = {}, from = ME) =>
    commit("message.send", { ...own(messageId), again: messageId, ...more }, { from }).receipt;
  /** An app from before `again`: the command's id alone says what goes again. */
  const olderAgain = (messageId: string, attempt = 1) =>
    commit("message.send", own(messageId), { id: sendAgainId(messageId, attempt) }).receipt;
  return {
    ...{ db, record, commit, ok, task, send, begin, begun, gave, into, answers, fails, file },
    ...{ again, olderAgain, messages },
    chat: () => taskId,
    /** The next start of the engine on this record. */
    restarts: () => {
      record.close();
      const next = engine({ path, taskId });
      next.ok("turns.recover", {});
      return next;
    },
    turns: () => record.snapshot(taskId).turns,
    /** The words of the person's messages, in order. */
    said: () => messages().flatMap((each) => (each.role === "person" ? [each.text] : [])),
    marks: () => db.prepare("SELECT value FROM meta WHERE key LIKE 'sent-again:%'").all(),
  };
}

/** A run given "One" and "Two", which failed. */
function failed(e = engine()) {
  const first = e.send("One");
  const turnId = e.begin(first);
  const second = e.into("Two");
  e.fails(turnId);
  return { e, first, second, turnId };
}

/** A chat with two of Ada's replies in it, `note` and `tide`. */
function withReplies() {
  const e = engine();
  const turnId = e.begin(e.send("Hello"));
  e.ok("turn.message", { turnId, messageId: "note", text: "Which note?", whole: true });
  e.ok("turn.message", { turnId, messageId: "tide", text: "The tide is low.", whole: true });
  e.ok("turn.end", { turnId, status: "finished" });
  return e;
}

describe("Try again sends everything the person said into a run that failed", () => {
  it("#6185: in order, in one new run, with files, links, quotes and answers", () => {
    const e = withReplies();
    const [garden, moon] = [e.task("Garden"), e.task("Moon")];
    const quotes = [{ messageId: "note", at: 0, text: "Which", comment: "This one." }];
    const first = e.send("Read these", { files: [e.file("a")], links: [garden], quotes });
    const turnId = e.begin(first);
    e.into("And this", { files: [e.file("b")], links: [moon, garden] });
    e.answers(turnId, "The left one");
    e.into("", { files: [e.file("c")] });
    e.into("Then rest", { quotes });
    e.fails(turnId);
    const count = e.messages().length;

    const receipt = e.again(first);
    expect(receipt.error).toBeNull();
    expect(e.messages()).toHaveLength(count + 1);
    const sent = e.messages().at(-1)!;
    expect(sent).toMatchObject({ id: receipt.made[0], role: "person" });
    expect(sent.text).toBe(
      [
        "Read these",
        "And this",
        'Answer to "Which bed?": The left one',
        "> Quoting Ada:\n> Which\n\nThis one.\n\nThen rest",
      ].join("\n\n"),
    );
    expect(sent.files.map(({ name }) => name)).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(sent.links.map((link) => link.taskId)).toEqual([garden, moon]);
    expect(sent.quotes).toEqual(e.messages().find(({ id }) => id === first)!.quotes);
    const queued = e.turns().filter((turn) => turn.status === "queued");
    expect(queued.map((turn) => turn.messageId)).toEqual([sent.id]);
  });

  /** A run given two messages with `each` files, `size` bytes in each, which failed. */
  function withFiles(each: number, size = 1) {
    const e = engine();
    const files = (name: string) =>
      Array.from({ length: each }, (_, n) => e.file(`${name}${n}`, size));
    const first = e.send("One", { files: files("a") });
    const turnId = e.begin(first);
    e.into("Two", { files: files("b") });
    e.fails(turnId);
    return { e, first };
  }

  it("#6185: with more files together than one message is sent with, as often as it fails", () => {
    const { e, first } = withFiles(6);
    let last = first;
    for (let n = 0; n < 3; n += 1) {
      expect(e.again(last).error).toBeNull();
      const sent = e.messages().at(-1)!;
      expect(sent.files.map(({ name }) => name)).toEqual(
        ["a", "b"].flatMap((name) => [0, 1, 2, 3, 4, 5].map((at) => `${name}${at}.txt`)),
      );
      last = sent.id;
      e.fails(e.begin(last));
    }
    // What the person sends themselves keeps its limit.
    const files = Array.from({ length: 11 }, (_, n) => e.file(`c${n}`));
    const mine = e.commit("message.send", { taskId: e.chat(), text: "Mine", files }).receipt;
    expect(mine.error).toBe("A message carries at most 10 files.");
  });

  it("#6185: files too large together are refused before anything is sent, and go once there is room", () => {
    // Each message's own fit in the room left, and both together don't.
    const { e, first } = withFiles(3, 100 * 1024 * 1024);
    const count = e.messages().length;
    expect(e.again(first).error).toBe("This chat can't take more files. Send it in a new task.");
    expect(e.messages()).toHaveLength(count);
    expect(e.marks()).toEqual([]);
    e.db.prepare("UPDATE files SET size = 1").run();
    expect(e.again(first).error).toBeNull();
    expect(e.messages().at(-1)!.files).toHaveLength(6);
  });

  it.each([
    ["files", 6, 1],
    ["bytes", 2, 20 * 1024 * 1024],
  ])(
    "#6185: more %s together than a bot on another computer is sent are refused before anything is sent",
    (_, each, size) => {
      const { e, first } = withFiles(each, size);
      const count = e.messages().length;
      e.db.prepare("UPDATE bots SET works_on = 'studio' WHERE id = 'ada'").run();
      const retryOn = { subscription: "codex", worksOn: "studio" };
      expect(e.again(first, { retryOn }).error).toBe(
        "A bot on another computer takes at most 10 files and 64 MB at once, and this run has more. Send them in parts.",
      );
      expect(e.messages()).toHaveLength(count);
      expect(e.marks()).toEqual([]);
      e.db.prepare("UPDATE bots SET works_on = NULL WHERE id = 'ada'").run();
      expect(e.again(first).error).toBeNull();
    },
  );

  it("#6185: a message that was shown as failed by itself stays out, and goes by itself", () => {
    const e = engine();
    const first = e.send("One");
    const turnId = e.begin(first);
    e.into("Two");
    const unsure = e.into("Unsure");
    e.ok("message.requeue", { messageId: unsure, silent: true });
    e.fails(turnId);
    expect(e.again(first).error).toBeNull();
    expect(e.said().at(-1)).toBe("One\n\nTwo");
    expect(e.again(unsure).error).toBeNull();
    expect(e.said().at(-1)).toBe("Unsure");
  });

  it("#6185: a link taken back since, or to an archived chat, stays out", () => {
    const e = engine();
    const [kept, unlinked, archived] = [e.task("Kept"), e.task("Unlinked"), e.task("Archived")];
    const first = e.send("One");
    const turnId = e.begin(first);
    const second = e.into("Two", { links: [kept, unlinked, archived] });
    e.fails(turnId);
    e.ok("message.unlink", { messageId: second, taskId: unlinked });
    e.ok("task.archive", { taskId: archived });
    expect(e.again(first).error).toBeNull();
    const { links } = e.messages().at(-1)!;
    expect(links.map((link) => link.taskId)).toEqual([kept]);
  });

  it("#6185: waits until it is known what came of the last message", () => {
    const e = engine();
    const first = e.send("One");
    const turnId = e.begin(first);
    e.ok("message.hand", { messageId: e.send("Two") });
    e.fails(turnId);
    const count = e.messages().length;
    expect(e.again(first).error).toContain("Try again in a moment");
    expect(e.messages()).toHaveLength(count);
    e.gave();
    expect(e.again(first).error).toBeNull();
    expect(e.said().at(-1)).toBe("One\n\nTwo");
  });

  it("#6185: goes behind the run that goes on, never into it", () => {
    const { e, first } = failed();
    e.begin(e.send("Newer"));
    const copy = e.again(first).made[0]!;
    expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "running", "queued"]);
    expect(e.turns().at(-1)!.messageId).toBe(copy);
  });

  it("#6185: a second failure sends all of it again, once, and the first stays sent", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    const turnId = e.begin(copy);
    e.into("Three");
    e.fails(turnId);
    expect(e.again(first).made).toEqual([copy]);
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo", "Three"]);
    expect(e.again(copy).error).toBeNull();
    expect(e.said().at(-1)).toBe("One\n\nTwo\n\nThree");
  });

  it("#6185: with a team, it sends only the words of the one who started the run", () => {
    const start = () => {
      const e = engine();
      addPerson(e.db, "noor", "owner");
      const first = e.send("Mine");
      const turnId = e.begin(first);
      e.into("Mine too");
      e.answers(turnId, "Theirs", NOOR);
      e.fails(turnId);
      return { e, first };
    };
    const mine = start();
    expect(mine.e.again(mine.first).error).toBeNull();
    expect(mine.e.said().at(-1)).toBe("Mine\n\nMine too");
    // Someone else's press takes nothing more of mine along.
    const theirs = start();
    theirs.e.again(theirs.first, {}, NOOR);
    expect(theirs.e.said()).not.toContain("Mine\n\nMine too");
  });

  it("#6288: what the owner's unmarked phone said before the team goes along, and nothing nobody is known to have said", () => {
    const start = () => {
      const e = engine();
      const first = e.send("One", {}, { from: PHONE });
      const turnId = e.begin(first);
      e.into("Two", {}, { from: PHONE });
      e.into("Three");
      e.into("Whose?", {}, { from: PHONE, at: 2000 });
      addPerson(e.db, "noor", "owner", 1500);
      e.fails(turnId);
      return { e, first };
    };
    const mine = start();
    expect(mine.e.again(mine.first).error).toBeNull();
    expect(mine.e.said().at(-1)).toBe("One\n\nTwo\n\nThree");
    const theirs = start();
    theirs.e.again(theirs.first, {}, NOOR);
    expect(theirs.e.said().at(-1)).toBe("One");
    // Two that nobody is known to have said may be two people's.
    const e = engine();
    const first = e.send("Whose?", {}, { from: PHONE, at: 2000 });
    const turnId = e.begin(first);
    e.into("And whose?", {}, { from: PHONE, at: 2001 });
    addPerson(e.db, "noor", "owner", 1500);
    e.fails(turnId);
    e.again(first, {}, PHONE);
    expect(e.said().at(-1)).toBe("Whose?");
  });
});

describe("the whole run goes once", () => {
  it("#6185: pressed twice, or on two devices, it is one message, and one taken back can go again", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    expect(e.again(first)).toMatchObject({ error: null, made: [copy] });
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
    e.ok("queued.take-back", { messageId: copy });
    expect(e.marks()).toEqual([]);
    expect(e.again(first).error).toBeNull();
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
  });

  it.each(["older first", "newer first"])(
    "#6185: an older app beside a newer one sends all of it once: %s",
    (order) => {
      const { e, first } = failed();
      const presses = [() => e.olderAgain(first), () => e.again(first)];
      if (order === "newer first") presses.reverse();
      const [one, two] = presses.map((press) => press());
      expect(one!.error).toBeNull();
      // The first press made the message and its run. The second one is answered with that message.
      const copy = one!.made[0]!;
      expect(two).toMatchObject({ error: null, made: [copy] });
      // Nor does a second older device's press, under an id of its own.
      expect(e.olderAgain(first, 2).made).toEqual([copy]);
      expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
      expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "queued"]);
    },
  );

  it("#6185: a copy an engine from before made is the one, after an update", () => {
    const { e, first } = failed();
    const copy = e.olderAgain(first).made[0]!;
    // That engine kept nothing but the id the copy went under.
    e.db.exec("DELETE FROM meta WHERE key LIKE 'sent-again:%' OR key LIKE 'again-instruction:%'");
    const later = e.restarts();
    expect(later.again(first).made).toEqual([copy]);
    expect(later.olderAgain(first, 2).made).toEqual([copy]);
    expect(later.said()).toHaveLength(3);
  });

  it("#6185: after a restart it still went once, and what waits goes once", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    const later = e.restarts();
    expect(later.again(first).made).toEqual([copy]);
    expect(later.turns().map((turn) => turn.status)).toEqual(["failed", "queued"]);
    later.fails(later.begin(copy));
    expect(later.again(first).made).toEqual([copy]);
    expect(later.again(copy).error).toBeNull();
    expect(later.said()).toEqual(["One", "Two", "One\n\nTwo", "One\n\nTwo"]);
  });

  it("#6185: pressed first after a restart, all of it goes", () => {
    const { e, first } = failed();
    const later = e.restarts();
    expect(later.again(first).error).toBeNull();
    expect(later.said()).toEqual(["One", "Two", "One\n\nTwo"]);
  });

  it("#6185: sent again from a copy that never ran, all of it still went once", () => {
    const { e, first } = failed();
    const copy = e.again(first).made[0]!;
    // Stopped before its program was given it.
    const turnId = e.begin(copy);
    e.ok("turn.stop", { turnId });
    e.ok("turn.end", { turnId, status: "stopped" });
    expect(e.turns().at(-1)).toMatchObject({ messageId: copy, status: "stopped", handed: false });
    const newer = e.again(copy).made[0]!;
    // The app takes away the one that never ran. The newer one is what sent the first run again now.
    e.ok("message.delete", { messageId: copy });
    expect(e.again(first).made).toEqual([newer]);
    expect(e.said()).toEqual(["One", "Two", "One\n\nTwo"]);
  });
});

describe("what the person said into a run that a routine or another bot began", () => {
  const BEGAN = "Plan the day";
  const NOT_THEIRS = "Only your own message is tried again.";
  /** Such a run, given "One" with a file and "Two", which failed. */
  function into(by: "routine" | "bot" = "routine") {
    const e = engine();
    const turnId = e.begun(by);
    const first = e.into("One", { files: [e.file("a")] });
    const second = e.into("Two", { files: [e.file("b")] });
    return { e, first, second, turnId };
  }

  it.each(["routine", "bot"] as const)(
    "#6288: goes again as one message with its files, in a run of its own, without what began it: %s",
    (by) => {
      const { e, first, turnId } = into(by);
      e.fails(turnId);
      // Nothing goes until the person presses.
      expect(e.said()).toEqual([BEGAN, "One", "Two"]);
      expect(e.turns().map((turn) => turn.status)).toEqual(["failed"]);

      const { error, made } = e.again(first);
      expect(error).toBeNull();
      expect(e.said()).toEqual([BEGAN, "One", "Two", "One\n\nTwo"]);
      const sent = e.messages().at(-1)!;
      expect(sent).toMatchObject({ id: made[0], checkInId: null, fromBot: null });
      expect(sent.files.map(({ name }) => name)).toEqual(["a.txt", "b.txt"]);
      expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "queued"]);
      expect(e.turns().at(-1)!.messageId).toBe(sent.id);
    },
  );

  it("#6288: one message alone goes behind the run that goes on, never into it", () => {
    const e = engine();
    const turnId = e.begun("routine");
    const only = e.into("Only");
    e.fails(turnId);
    e.begin(e.send("Newer"));
    const copy = e.again(only).made[0]!;
    expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "running", "queued"]);
    expect(e.turns().at(-1)!.messageId).toBe(copy);
  });

  it("#6288: goes once, whichever of its messages is named and after a restart", () => {
    const { e, first, second, turnId } = into();
    e.fails(turnId);
    const later = e.restarts();
    const copy = later.again(second).made[0]!;
    expect(later.said().at(-1)).toBe("One\n\nTwo");
    expect(later.again(first).made).toEqual([copy]);
    const last = later.restarts();
    for (const id of [first, second]) expect(last.again(id).made).toEqual([copy]);
    expect(last.said()).toHaveLength(4);
  });

  it("#6288: takes along the answer given before it, with its question", () => {
    const e = engine();
    const turnId = e.begun("routine");
    e.answers(turnId, "The left one");
    const typed = e.into("Then rest");
    e.fails(turnId);
    expect(e.again(typed).error).toBeNull();
    expect(e.said().at(-1)).toBe('Answer to "Which bed?": The left one\n\nThen rest');
  });

  it("#6288: waits until it is known whether the bot got it", () => {
    const e = engine();
    const turnId = e.begun("routine");
    const only = e.send("Only");
    e.ok("message.hand", { messageId: only });
    e.fails(turnId);
    expect(e.again(only).error).toContain("Try again in a moment");
    expect(e.said()).toEqual([BEGAN, "Only"]);
    e.gave();
    expect(e.again(only).error).toBeNull();
  });

  it("#6288: a run that ended well sends nothing along", () => {
    const { e, first, turnId } = into();
    e.ok("turn.end", { turnId, status: "finished" });
    e.again(first);
    expect(e.said().at(-1)).toBe("One");
  });

  it("#6288: goes to no plan the card didn't name", () => {
    const { e, first, turnId } = into();
    e.fails(turnId);
    const home = join(tempDir("try-again-"), "Work");
    mkdirSync(home);
    const plan = { agent: "codex", name: "Work", home };
    const work = String(e.ok("subscription.add", plan).receipt.made[0]);
    e.ok("bot.update", { botId: "ada", subscription: work });
    expect(e.again(first).error).toBe(MOVED);
    expect(e.said()).toHaveLength(3);
    const retryOn = { subscription: work, worksOn: null };
    expect(e.again(first, { retryOn }).error).toBeNull();
    expect(e.said().at(-1)).toBe("One\n\nTwo");
  });

  it("#6288: with a team, each person sends only their own words again", () => {
    const start = () => {
      const e = engine();
      addPerson(e.db, "noor", "owner");
      const turnId = e.begun("routine");
      const mine = e.into("Mine");
      e.into("Mine too");
      e.answers(turnId, "Theirs", NOOR);
      e.fails(turnId);
      return { e, mine };
    };
    const own = start();
    expect(own.e.again(own.mine).error).toBeNull();
    expect(own.e.said().at(-1)).toBe("Mine\n\nMine too");
    // Someone else's press sends nothing of mine.
    const other = start();
    expect(other.e.again(other.mine, {}, NOOR).error).toBe(NOT_THEIRS);
    expect(other.e.said()).toEqual([BEGAN, "Mine", "Mine too", "Theirs"]);
  });

  it("#6288: what the owner's unmarked phone said into it before the team goes along, and nothing nobody is known to have said", () => {
    const start = () => {
      const e = engine();
      const turnId = e.begun("routine");
      const first = e.into("One", {}, { from: PHONE });
      e.into("Two", {}, { from: PHONE });
      e.into("Three");
      const whose = e.into("Whose?", {}, { from: PHONE, at: 2000 });
      e.into("And whose?", {}, { from: PHONE, at: 2001 });
      addPerson(e.db, "noor", "owner", 1500);
      e.fails(turnId);
      return { e, first, whose };
    };
    const mine = start();
    expect(mine.e.again(mine.first).error).toBeNull();
    expect(mine.e.said().at(-1)).toBe("One\n\nTwo\n\nThree");
    const theirs = start();
    expect(theirs.e.again(theirs.first, {}, NOOR).error).toBe(NOT_THEIRS);
    // Two that nobody is known to have said may be two people's.
    const nobodys = start();
    expect(nobodys.e.again(nobodys.whose, {}, PHONE).error).toBe(NOT_THEIRS);
    for (const { e } of [theirs, nobodys]) expect(e.said().at(-1)).toBe("And whose?");
  });

  it("#6288: what nobody is known to have said isn't sent once everyone else left, whatever an app asks", () => {
    const e = engine();
    const turnId = e.begun("routine");
    const whose = e.into("Whose?", { files: [e.file("a")] }, { from: PHONE, at: 2000 });
    const mine = e.into("Mine");
    addPerson(e.db, "noor", "owner", 1500);
    e.fails(turnId);
    e.db.exec("UPDATE people SET removed_at = 3000");
    const later = e.restarts();
    expect(later.again(whose).error).toBe(NOT_THEIRS);
    expect(later.said()).toEqual([BEGAN, "Whose?", "Mine"]);
    expect(later.turns()).toHaveLength(1);
    // The person's own beside it goes, alone.
    expect(later.again(mine).error).toBeNull();
    expect(later.said().at(-1)).toBe("Mine");
  });
});

describe("where the whole run goes", () => {
  /** Ada works on another plan than the run failed on. */
  function moved() {
    const run = failed();
    const home = join(tempDir("try-again-"), "Work");
    mkdirSync(home);
    const plan = { agent: "codex", name: "Work", home };
    const work = String(run.e.ok("subscription.add", plan).receipt.made[0]);
    run.e.ok("bot.update", { botId: "ada", subscription: work });
    return { ...run, work };
  }

  it("#6185: once the bot moved, nothing goes to a plan the card didn't name, from an older app either", () => {
    const { e, first } = moved();
    const before = e.said();
    expect(e.again(first).error).toBe(MOVED);
    expect(e.olderAgain(first).error).toBe(MOVED);
    const stale = { subscription: "codex", worksOn: null };
    expect(e.again(first, { retryOn: stale }).error).toContain("setup changed again");
    expect(e.said()).toEqual(before);
    expect(e.marks()).toEqual([]);
  });

  it("#6185: on the plan the card names, all of it goes to a moved bot, in a run of its own", () => {
    const { e, first, work } = moved();
    e.begin(e.send("Newer"));
    const retryOn = { subscription: work, worksOn: null };
    expect(e.again(first, { retryOn }).error).toBeNull();
    expect(e.said()).toEqual(["One", "Two", "Newer", "One\n\nTwo"]);
    expect(e.turns().map((turn) => turn.status)).toEqual(["failed", "running", "queued"]);
  });

  it("#6185: the answer comes in the reply thread the person last wrote in to that run", () => {
    const e = withReplies();
    const first = e.send("One", { replyTo: "note" });
    const turnId = e.begin(first);
    e.into("Two", { replyTo: "tide" });
    // An answer goes on in the thread of the run that asked: it moves nothing.
    e.answers(turnId, "The left one");
    e.fails(turnId);
    expect(e.again(first).error).toBeNull();
    expect(e.messages().at(-1)!.replyTo).toMatchObject({ messageId: "tide" });
  });

  it("#6185: a run last written to in the chat itself is answered there", () => {
    const e = withReplies();
    const first = e.send("One", { replyTo: "note" });
    const turnId = e.begin(first);
    e.into("Two");
    e.fails(turnId);
    expect(e.olderAgain(first).error).toBeNull();
    expect(e.said().at(-1)).toBe("One\n\nTwo");
    expect(e.messages().at(-1)!.replyTo).toBeUndefined();
  });

  it.each([
    ["at it", 0],
    ["hours late, once the computer is awake again", 11 * HOUR],
  ])("#6185: waiting for the plan's reset, all of it goes once: %s", async (_, late) => {
    const e = engine();
    const first = e.send("One");
    const turnId = e.begin(first);
    e.into("Two");
    e.fails(turnId, { failureKind: "usage-limit", failureMessage: "Used up.", resetsAt: RESET });
    e.ok("message.at-reset", { taskId: e.chat(), turnId });
    const later = e.restarts();
    const effect = { payload: { turnId } } as unknown as Effect;
    const fire = () => retryEffectHandlers(later.record)["message.at-reset"]!(effect);
    const report = (await fire())!;
    later.ok(report.kind, report.payload, { at: RESET + late });
    expect(await fire()).toBeUndefined();
    expect(later.said()).toEqual(["One", "Two", "One\n\nTwo"]);
    const copy = later.messages().at(-1)!.id;
    expect(later.again(first).made).toEqual([copy]);
    expect(later.olderAgain(first).made).toEqual([copy]);
    expect(later.said()).toHaveLength(3);
  });
});
