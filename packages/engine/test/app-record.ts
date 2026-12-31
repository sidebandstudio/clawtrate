import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { AppReadFor } from "../src/apps/reads.ts";
import { botEffectHandlers, type EngineRecord } from "../src/index.ts";
import type {
  AppActivity,
  AppChangesRead,
  AppCollection,
  AppDetail,
  AppRecordsPage,
} from "../src/wire/frames.ts";
import { openTestRecord, recordPath, testRecord } from "./helpers.ts";

type Given = Record<string, unknown>;

export const SETS: AppCollection = {
  key: "sets",
  label: "Sets",
  one: "set",
  fields: [
    { key: "exercise", label: "Exercise", type: "text", required: true },
    { key: "weight", label: "Weight", type: "number" },
    { key: "reps", label: "Reps", type: "number" },
    { key: "done", label: "Done", type: "yesno" },
    { key: "day", label: "Day", type: "date" },
    { key: "at", label: "At", type: "time" },
    { key: "side", label: "Side", type: "choice", options: ["Left", "Right"] },
  ],
};
export const JSX = "export default function App() { return <p>Lifts</p>; }";
/** The owner's own app, on an engine of one person. */
export const OWNER: AppReadFor = { viewer: { owner: true, person: null } };

/** A record with the ready bots Pip and June, and a chat of Pip's where its apps are made. */
export async function appSetUp() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("DELETE FROM bots");
  const botsRoot = tempDir("apps-");
  let worker = record.startWorker({ handlers: botEffectHandlers(record, botsRoot) });
  const clock = { now: 1_000 };
  const from = { allowed: "owner" as const, owner: true };
  const send = (kind: string, payload: Given, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: ++clock.now, from }).receipt;
  const ok = (kind: string, payload: Given) => {
    const receipt = send(kind, payload);
    expect(receipt.error, kind).toBeNull();
    return receipt.made[0]!;
  };
  /** A bot's command, with its folder's work done. */
  const settled = async (kind: string, payload: Given) => {
    ok(kind, payload);
    await worker.drain();
  };
  for (const name of ["Pip", "June"])
    await settled("bot.create", { name, job: `${name}'s job.`, agent: "codex" });
  const task = (botId: string) =>
    String(
      record.commit({ id: randomUUID(), kind: "task.create", payload: { botId }, at: ++clock.now })
        .events[0]?.taskId,
    );
  const taskId = task("pip");
  /** Lifts, Pip's app, with the collection Sets. */
  const make = (more: Given = {}) =>
    ok("app.make", {
      ...{ botId: "pip", taskId, name: "Lifts", icon: "dumbbell", tint: "green" },
      ...{ collections: [SETS], kind: "jsx", source: JSX },
      ...more,
    });
  const answer = (kind: string, payload: Given, who = OWNER) => record.readApp(kind, payload, who);
  const read = <T>(kind: string, payload: Given, who = OWNER): T => {
    const given = answer(kind, payload, who);
    if ("refused" in given) throw new Error(given.refused);
    return given.value as T;
  };
  const write = (appId: string, ...ops: Given[]) => send("app.write", { appId, ops });
  const add = (appId: string, id: string, values: Given = {}) =>
    expect(
      write(appId, { op: "add", id, collection: "sets", values: { exercise: "Squat", ...values } })
        .error,
    ).toBeNull();
  return {
    record: () => record,
    shell: () => record.shell(clock.now, false, true),
    ...{ path, db, botsRoot, clock, send, ok, settled, task, taskId, make, answer, read },
    ...{ write, add },
    /** The files' work of what was sent, done. */
    drain: () => worker.drain(),
    get: (appId: string) => read<AppDetail>("app.get", { appId }),
    records: (appId: string, more: Given = {}) =>
      read<AppRecordsPage>("app.records", { appId, ...more }),
    changes: (appId: string, after: number) =>
      read<AppChangesRead>("app.changes", { appId, after }),
    activity: (appId: string, more: Given = {}) =>
      read<AppActivity>("app.activity", { appId, ...more }),
    reopen() {
      record.close();
      record = openTestRecord(path, { newId: randomUUID });
      worker = record.startWorker({ handlers: botEffectHandlers(record, botsRoot) });
    },
    /** A page Pip handed over in its chat: its file's id. */
    page(name = "Budget.html", type = "application/vnd.clawtrate.page") {
      const hash = "a".repeat(64);
      const payload = { taskId, name, type, size: 20, hash, caption: "" };
      const { events, receipt } = record.commit({
        ...{ id: randomUUID(), kind: "file.send", payload, at: ++clock.now },
      });
      expect(receipt.error).toBeNull();
      return (events[0]!.payload.file as { id: string }).id;
    },
  };
}
export type AppSetUp = Awaited<ReturnType<typeof appSetUp>>;
