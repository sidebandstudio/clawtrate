import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ENGINE_PROTOCOL, READ_SCOPES, TASK_HANDED_PAGE, type EngineRecord } from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { connect, SECRET, serve, type Frame } from "./socket.ts";

// A caller given only some scopes, for the test that needs one.
const scopes = vi.hoisted(() => ({ only: null as string[] | null }));
vi.mock("../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      const { only } = scopes;
      return only === null ? given : given?.filter((scope) => only.includes(scope));
    },
  };
});

const HASH = "a".repeat(64);

/** A record with a task, and the ways to fill it: what each made, by its id. */
function task() {
  const record = testRecord(recordPath());
  const taskId = taskIdOf(createTask(record));
  let n = 0;
  let at = 5000;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: (at += 10) });
  /** A file the bot hands over with `send_file`: its id and when. */
  const hand = (name: string, type = "text/plain", size = 3) => {
    const result = commit("file.send", { taskId, name, type, size, hash: HASH });
    expect(result.receipt.error).toBeNull();
    const payload = result.events[0]?.payload as { file: { id: string }; ordinal: number };
    return { id: payload.file.id, at, ordinal: payload.ordinal };
  };
  /** A person's message, with a file of the person's when `attach` names one: that file's id. */
  const say = (attach?: string) => {
    const put =
      attach === undefined
        ? undefined
        : commit("file.put", {
            taskId,
            name: attach,
            type: "text/plain",
            size: 2,
            hash: HASH,
          });
    const fileId = (put?.events[0]?.payload.file as { id: string } | undefined)?.id;
    const sent = commit("message.send", { taskId, text: "Go", ...(fileId && { files: [fileId] }) });
    expect(sent.receipt.error).toBeNull();
    return fileId;
  };
  const read = (payload: Frame) => record.readers()["task.handed"]?.({ taskId, ...payload });
  return { record, taskId, commit, hand, say, read };
}

const handed = (record: EngineRecord, taskId: string, payload: Frame = {}) =>
  (record.readers()["task.handed"]?.({ taskId, ...payload }) as { value: Frame }).value;

describe("task.handed", () => {
  it("lists every file the bot handed over, newest first, with its message's place and the total", () => {
    const t = task();
    t.say();
    const a = t.hand("notes.txt");
    const mine = t.say("mine.txt");
    const b = t.hand("chart.png", "image/png", 9);
    t.say();
    // A type the store kept from before the list of types is given as the engine gives it now.
    const c = t.hand("data.bin", "application/x-weird");
    const answer = handed(t.record, t.taskId);
    expect(answer).toEqual({
      files: [
        {
          id: c.id,
          name: "data.bin",
          type: "application/octet-stream",
          size: 3,
          at: c.at,
          ordinal: c.ordinal,
        },
        { id: b.id, name: "chart.png", type: "image/png", size: 9, at: b.at, ordinal: b.ordinal },
        { id: a.id, name: "notes.txt", type: "text/plain", size: 3, at: a.at, ordinal: a.ordinal },
      ],
      total: 3,
      next: null,
    });
    // The person's own file is not one of them.
    expect(JSON.stringify(answer)).not.toContain(String(mine));
    // Each ordinal is its message's, as the snapshot and `task.history` number them.
    const messages = t.record.snapshot(t.taskId).messages;
    for (const file of [a, b, c]) {
      expect(messages.find((message) => message.ordinal === file.ordinal)?.file?.id).toBe(file.id);
    }
    expect(READ_SCOPES["task.handed"]).toBe("read");
  });

  it("gives the document a file is one format of, as its message records it, and none on another", () => {
    const t = task();
    t.say();
    const sent = t.commit("file.send", {
      taskId: t.taskId,
      name: "report.pdf",
      type: "application/pdf",
      size: 3,
      hash: HASH,
      document: "Trail report",
    });
    expect(sent.receipt.error).toBeNull();
    const plain = t.hand("notes.txt");
    const { files } = handed(t.record, t.taskId) as { files: Frame[] };
    expect(files.map((file) => [file.name, file.document ?? null])).toEqual([
      ["notes.txt", null],
      ["report.pdf", { id: expect.any(String), name: "Trail report" }],
    ]);
    expect(files[0]!.id).toBe(plain.id);
  });

  it("gives each name cleaned for showing, as a folder's names are", () => {
    const t = task();
    const raw = "two\nlines‮​\u0007.txt";
    const file = t.hand(raw);
    expect((handed(t.record, t.taskId).files as Frame[])[0]).toMatchObject({
      id: file.id,
      name: "two�lines���.txt",
    });
  });

  it("gives a page at a time, never more than its limit", () => {
    const t = task();
    const files = Array.from({ length: TASK_HANDED_PAGE + 2 }, (_, n) => t.hand(`f-${n}.txt`));
    const first = handed(t.record, t.taskId, { limit: 10_000 });
    expect([(first.files as Frame[]).length, first.total]).toEqual([
      TASK_HANDED_PAGE,
      TASK_HANDED_PAGE + 2,
    ]);
    expect(first.next).toBe(files[2]?.ordinal);
    const rest = handed(t.record, t.taskId, { after: first.next });
    expect((rest.files as Frame[]).map((file) => file.id)).toEqual([files[1]?.id, files[0]?.id]);
    expect([rest.total, rest.next]).toEqual([TASK_HANDED_PAGE + 2, null]);
    const two = handed(t.record, t.taskId, { limit: 2 });
    expect([(two.files as Frame[]).length, two.next]).toEqual([2, files.at(-2)?.ordinal]);
    for (const payload of [{ after: 0 }, { after: "3" }, { limit: 0 }, { limit: 1.5 }]) {
      expect(t.read(payload)).toEqual({ refused: "Bad read." });
    }
  });

  it("refuses a task that does not exist or was deleted", () => {
    const t = task();
    t.hand("notes.txt");
    expect(t.record.readers()["task.handed"]?.({ taskId: "nope" })).toEqual({
      refused: "That task does not exist.",
    });
    t.commit("task.delete", { taskId: t.taskId });
    expect(t.read({})).toEqual({ refused: "That task does not exist." });
  });

  it("is one indexed query a page", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT files.id, messages.ordinal FROM messages
           JOIN files ON files.id = json_extract(messages.file_json, '$.id')
             AND files.task_id = messages.task_id
         WHERE messages.task_id = ? AND messages.file_json IS NOT NULL AND messages.ordinal < ?
         ORDER BY messages.ordinal DESC LIMIT 201`,
      )
      .all("t", 10);
    expect(JSON.stringify(plan)).toContain("messages_handed");
    expect(JSON.stringify(plan)).not.toContain("SCAN");
  });

  it("is refused to a caller without read", async () => {
    const t = task();
    t.hand("notes.txt");
    const { port } = await serve(t.record);
    onTestFinished(() => void (scopes.only = null));
    const ask = async (given: string[]) => {
      scopes.only = given;
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome", scopes: given });
      peer.send({ t: "read", id: "r-1", kind: "task.handed", payload: { taskId: t.taskId } });
      return peer.next();
    };
    expect(await ask(["operate", "manage"])).toEqual({
      t: "answer",
      id: "r-1",
      ok: false,
      reason: "not allowed",
    });
    expect(await ask(["read"])).toMatchObject({ t: "answer", ok: true, value: { total: 1 } });
  });
});
