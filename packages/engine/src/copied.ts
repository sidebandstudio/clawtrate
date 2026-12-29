// A home that was copied to another Mac (#7319), by Apple's Migration Assistant or from a backup. Its
// record is that of an engine that may still run elsewhere, or did until lately: its routines and what
// waits in it are done there. So the copy runs nothing until the person says whether its bots work
// here. It stays open to read meanwhile, as an engine an update started does (`activation.ts`).
//
// Two marks tell a copy: which folder the home is, and which Mac it is on. It counts as one only
// where both changed. An update, another name, a folder moved, a new disk or a backup put back on the
// same Mac changes one of them at most, and asks nothing.
import { execFile } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { CHAT_KEY_FILE } from "./chat/service-key.ts";
import { LAN_FOLDER } from "./lan/key.ts";
import type { EngineRecord } from "./record.ts";
import { readMeta, transaction, writeMeta } from "./schema.ts";
import { identityOf } from "./subscriptions/home.ts";
import { TUNNEL_RECORD } from "./tunnel/tunnel.ts";
import type { CommitResult, Payload } from "./types.ts";
import type { CopiedState } from "./wire/frames.ts";
import { REPORT_ID_PREFIX } from "./worker.ts";

/** The key in `meta` with the home's two marks. They stay in the record: nothing sends or logs them. */
const MARKS = "computer-marks";
/**
 * The key in `meta` for a copy: `CopiedState`, or `passed` once its bots work here and what came due
 * before is still to be passed over. Gone after that.
 */
const STATE = "copied";
const PASSED = "passed";
/** The key in `meta` with the id of the engine this one is a copy of, by which its own app kept words. */
const FROM = "copied-from";

interface Marks {
  /** `identityOf` the home's folder. */
  folder: string;
  salt: string;
  /** The Mac's serial number, only as its hash with `salt`. */
  computer: string;
}

/** What a start reads the Mac's serial number with; undefined where it can't be told. */
export type ReadComputer = () => Promise<string | undefined>;

/** This Mac's serial number, which any program may read and macOS asks nobody about. */
export const macSerial: ReadComputer = () =>
  new Promise((resolve) => {
    const args = ["-rd1", "-c", "IOPlatformExpertDevice"];
    execFile("/usr/sbin/ioreg", args, { env: {}, timeout: 5_000 }, (error, said) =>
      resolve(error ? undefined : /"IOPlatformSerialNumber" = "([^"]+)"/.exec(said)?.[1]),
    );
  });

function marksIn(db: DatabaseSync): Marks | undefined {
  try {
    const kept = JSON.parse(readMeta(db, MARKS) ?? "null") as Partial<Marks> | null;
    const { folder, salt, computer } = kept ?? {};
    return typeof folder === "string" && typeof salt === "string" && typeof computer === "string"
      ? { folder, salt, computer }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The person's answer is still to come, or was no; undefined for an engine whose bots work here. */
export function copiedState(db: DatabaseSync): CopiedState | undefined {
  const state = readMeta(db, STATE);
  return state === "asking" || state === "not-here" ? state : undefined;
}

/** The engine this one is a copy of; undefined for one that is none. */
export const copiedFrom = (db: DatabaseSync): string | undefined => readMeta(db, FROM);

/**
 * Looks at the marks of `home` at its start, before anything of it runs or is open. The first look
 * keeps them. A copy gets an id and keys of its own, and none of the devices of the engine it is a
 * copy of, so the two are never taken for one. One where the serial number can't be read is left as
 * it was: not asking is the smaller mistake.
 */
export async function lookForCopy(
  db: DatabaseSync,
  record: EngineRecord,
  home: string,
  computer: ReadComputer,
  at: () => number,
): Promise<void> {
  const serial = await computer();
  if (serial === undefined) return;
  const kept = marksIn(db);
  const salt = kept?.salt ?? randomBytes(16).toString("base64url");
  const now: Marks = {
    folder: identityOf(statSync(home, { bigint: true })),
    salt,
    computer: createHmac("sha256", salt).update(serial).digest("base64url"),
  };
  const isMoved = kept !== undefined && kept.folder !== now.folder;
  const isElsewhere = kept !== undefined && kept.computer !== now.computer;
  if (kept !== undefined && !isMoved && !isElsewhere) return;
  const marks = JSON.stringify(now);
  if (!isMoved || !isElsewhere) {
    transaction(db, () => {
      writeMeta(db, MARKS, marks);
      // A backup put back on the same Mac: what came due since was done before it was put back.
      if (isMoved && readMeta(db, STATE) === undefined) writeMeta(db, STATE, PASSED);
    });
    return;
  }
  // The marks change last: a start that ends in the middle finds the copy again.
  for (const name of [LAN_FOLDER, CHAT_KEY_FILE, TUNNEL_RECORD])
    rmSync(join(home, name), { recursive: true, force: true });
  record.deviceRows().setSharing(false);
  confirmFolders(record, at());
  record.takeOwnId({ [MARKS]: marks, [STATE]: "asking", [FROM]: record.engineId });
}

const command = (record: EngineRecord, kind: string, payload: Payload, at: number): CommitResult =>
  record.commit({ id: `${REPORT_ID_PREFIX}${kind}:${randomUUID()}`, kind, payload, at });

/** Every subscription's folder was copied with the home, so each is another one than it was. */
function confirmFolders(record: EngineRecord, at: number): void {
  for (const { id, home, homeChanged } of record.view((state) => state.subscriptions()))
    // One the person was to confirm before is theirs to confirm still.
    if (home !== null && !homeChanged)
      command(record, "subscription.home.confirm", { subscriptionId: id }, at);
}

/** On a run that waited in a copy. The engine it was copied from may have done it since. */
export const COPIED_LINE =
  "Clawtrate was copied while this waited. It may have run already, so it wasn't started here. " +
  "Send it again if you still want it.";
/** The end of one run can start another, as a bot is told of its helper's: at most this many times. */
const MOST_ENDS = 100;

/**
 * At the start of a copy, before anything can run: every run that waited in it ends, with a line that
 * says so and Try again, and one that was under way ends as after any restart. Nothing of them starts
 * later. `now` is the engine's clock.
 */
export function endCopiedRuns(db: DatabaseSync, record: EngineRecord, now: () => number): void {
  if (readMeta(db, STATE) === undefined) return;
  command(record, "turns.recover", {}, now());
  for (let left = MOST_ENDS; left > 0; left -= 1)
    if (command(record, "turns.copied", { why: COPIED_LINE }, now()).events.length === 0) return;
}

/**
 * Before the runs of an engine start: in a copy whose bots work here from now on, each routine that
 * came due before is passed over as missed, a one-time one too, and goes on at its next time.
 */
export function passOverRoutines(db: DatabaseSync, record: EngineRecord, now: () => number): void {
  if (readMeta(db, STATE) !== PASSED) return;
  const at = now();
  const answer = record.readers()["checkins.due"]!({ now: at });
  const due = "value" in answer ? (answer.value as { id: string; nextRunAt: number }[]) : [];
  for (const { id, nextRunAt } of due)
    command(record, "checkin.passed", { checkInId: id, slot: nextRunAt }, at);
  db.prepare("DELETE FROM meta WHERE key = ?").run(STATE);
}

/** Keeps the person's answer. */
export const keepCopiedAnswer = (db: DatabaseSync, here: boolean): void =>
  writeMeta(db, STATE, here ? PASSED : "not-here");

/** Why a copy does nothing yet, for any app: one from before it asks says at least this. */
export function copiedRefusal(state: CopiedState, computer = "this computer"): string {
  return state === "asking"
    ? `Clawtrate was copied to ${computer}. Its bots wait until you choose whether they work there. If you aren't asked, update Clawtrate.`
    : `You chose that these bots don't work on ${computer}. You can change that in Clawtrate there, in Settings › Computers.`;
}

/** The calls a copy still takes: reading, who may read, its own update, and the answer. */
export const COPIED_CALLS: ReadonlySet<string> = new Set([
  "copied.answer",
  "device.join.answer",
  "device.revoke",
  "device.rename",
  "device.here",
  "device.owner.get",
  "engine.update.check",
  "engine.update",
]);
