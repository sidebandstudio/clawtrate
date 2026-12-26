// What `clawtrate-engine update` leaves about its last run, for `status` to say (`update-status.ts`):
// one small file beside its lock, in the program's folder. App, bot and Terminal all start that one
// program, so all three leave it. An install doesn't: it only points `current` elsewhere.
//
// It is only ever a note. No failure to write, read or remove it reaches the update, and one whose
// end can't be written is removed, so nothing wrong is left to say.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { CURRENT_LINK, sameFolder, versionInUse } from "./program-folder.ts";
import type { PendingSwitch } from "./record-switch.ts";
import type { Refusal } from "./refusal.ts";
import { compareVersions, VERSION_PATTERN } from "./version.ts";

export const LAST_UPDATE_FILE = "last-update.json";
/** One past this size is not read. */
const MAX_BYTES = 8 * 1024;

/** Where a run was: looking for the version, fetching it, checking it, putting it in place. */
const STEPS = ["look", "download", "check", "place"] as const;
export type UpdateStep = (typeof STEPS)[number];
/**
 * How it ended. `installed`: no service of this program restarted an engine on it. `back`: `update
 * --back` went to the version kept from before. `rolled-back`: the version switched to didn't come
 * up, so the engine is back on the one it ran.
 */
const RESULTS = ["updated", "installed", "back", "rolled-back", "failed"] as const;
/** Why one failed: the words `update` refuses with that say something of the update itself. */
const REASONS = [
  ...["no-feed", "bad-signature", "bad-feed", "no-file", "not-newer", "bad-download"],
  ...["bad-package", "busy", "no-room", "disk-full", "unexpected", "failed"],
];

/** Times in milliseconds. */
export interface LastUpdate {
  from: string;
  /** Not known of one that ended before it read the feed. */
  to?: string;
  /** The home whose service it restarts; none where it knows of none. */
  home?: string;
  begunAt: number;
  /** With no end the run goes on, or was cut off. */
  endedAt?: number;
  result?: (typeof RESULTS)[number];
  /** With `failed`, and the step it was at. */
  reason?: string;
  step?: UpdateStep;
  /** With `no-room`: how many bytes more had to be free. */
  missing?: number;
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
/** One a `Date` can hold: anything later can't be said. */
const isTime = (value: unknown): boolean => isCount(value) && value <= 8.64e15;
const isVersion = (value: unknown): boolean =>
  typeof value === "string" && VERSION_PATTERN.test(value);
const oneOf =
  (words: readonly string[]) =>
  (value: unknown): boolean =>
    words.includes(value as string);
const FIELDS: Readonly<Record<keyof LastUpdate, (value: unknown) => boolean>> = {
  ...{ from: isVersion, to: isVersion, begunAt: isTime, endedAt: isTime, missing: isCount },
  home: (value) => typeof value === "string" && value.startsWith("/"),
  ...{ result: oneOf(RESULTS), reason: oneOf(REASONS), step: oneOf(STEPS) },
};

/** What `root` has; undefined for none, a link, one too large, and any shape but this version's. */
export function readLastUpdate(root: string): LastUpdate | undefined {
  let fd: number | undefined;
  try {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
    fd = openSync(join(root, LAST_UPDATE_FILE), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const found = fstatSync(fd);
    if (!found.isFile() || found.size > MAX_BYTES) return undefined;
    const said = JSON.parse(readFileSync(fd, "utf8")) as LastUpdate;
    const known = Object.entries(said).every(
      ([name, value]) => Object.hasOwn(FIELDS, name) && FIELDS[name as keyof LastUpdate](value),
    );
    const whole = said.from !== undefined && said.begunAt !== undefined;
    const ended = (said.endedAt === undefined) === (said.result === undefined);
    const why = (said.result === "failed") === (said.reason !== undefined);
    const to = said.to !== undefined || said.result === "failed";
    return known && whole && ended && why && to ? said : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Whether the update is `home`'s, or no home's of its own. */
export const isOf = (kept: LastUpdate, home: string): boolean =>
  kept.home === undefined || sameFolder(kept.home, home);

/**
 * How the last update in `root` ended, as far as `home` goes, while the version in use is the one it
 * left; undefined for one with no end, and once another version was put in use since. It may throw.
 */
export function endedUpdate(
  root: string,
  home: string,
): (LastUpdate & Required<Pick<LastUpdate, "result" | "endedAt">>) | undefined {
  const kept = readLastUpdate(root);
  if (kept === undefined || !isOf(kept, home)) return undefined;
  const { result, from, to, endedAt } = kept;
  if (result === undefined || endedAt === undefined) return undefined;
  const left = result === "failed" || result === "rolled-back" ? from : to;
  const linkedAt = Math.floor(lstatSync(join(root, CURRENT_LINK)).mtimeMs);
  return versionInUse(root) === left && linkedAt <= endedAt
    ? { ...kept, result, endedAt }
    : undefined;
}

/** Whole or not at all: beside it, then renamed over it. One left beside it goes as `tidy` runs. */
function write(root: string, update: LastUpdate): void {
  const fresh = join(root, `.update-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(fresh, `${JSON.stringify(update)}\n`, { flag: "wx", mode: 0o600 });
    renameSync(fresh, join(root, LAST_UPDATE_FILE));
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
}

/** One run's own hand on it, while it holds the update lock. None of these throws. */
export interface UpdateNote {
  /** The run starts on its own update, any other left before it seen to. */
  starts(): void;
  /** Where the run is, for an end by an error. */
  at(step: UpdateStep): void;
  /** The version offered is newer: the update to it begins. */
  begins(to: string): void;
  /** `update --back` to `to`: noted only once it has ended. */
  goesBack(to: string): void;
  /** The run finishes, or undoes, the update another run left. */
  finishes(pending: PendingSwitch): void;
  ended(result: "updated" | "installed"): void;
  /** Nothing newer is offered: an earlier update that didn't go through is over. */
  newest(): void;
  /** The run's refusal; one that says nothing of an update leaves what is there. */
  refused(refusal: Refusal): void;
}

/**
 * `inUse`: the version `current` names. `home`: of the service the run restarts. `switchedAt`: when
 * the switch in a home was written.
 */
export function updateNote(
  root: string,
  from: string,
  inUse: () => string | undefined,
  home: () => string | undefined,
  switchedAt: (home: string) => number | undefined,
): UpdateNote {
  let update: LastUpdate = { from, begunAt: Date.now() };
  let back = false;
  let step: UpdateStep = "look";
  const quietly = (act: () => void): void => {
    try {
      act();
    } catch {
      try {
        rmSync(join(root, LAST_UPDATE_FILE), { force: true });
      } catch {
        // Left as it is.
      }
    }
  };
  const begin = (next: Partial<LastUpdate>): void => {
    const of = home();
    update = { from, ...(of !== undefined && { home: resolve(of) }), begunAt: Date.now(), ...next };
  };
  const end = (how: Pick<LastUpdate, "result" | "reason" | "step" | "missing">): void =>
    write(root, { ...update, endedAt: Date.now(), ...how });
  return {
    starts: () => quietly(() => begin({})),
    at: (next) => void (step = next),
    begins: (to) =>
      quietly(() => {
        begin({ to });
        write(root, update);
      }),
    goesBack: (to) =>
      quietly(() => {
        back = true;
        begin({ to });
      }),
    finishes: ({ from: was, to, home: of }) =>
      quietly(() => {
        const kept = readLastUpdate(root);
        const same = kept?.from === was && kept.to === to && kept.endedAt === undefined;
        const begunAt = same ? kept.begunAt : (switchedAt(of) ?? Date.now());
        update = { from: was, to, home: of, begunAt };
      }),
    ended: (result) =>
      quietly(() =>
        end({ result: compareVersions(update.to!, update.from) < 0 ? "back" : result }),
      ),
    newest: () =>
      quietly(() => {
        if (readLastUpdate(root)?.to !== from)
          rmSync(join(root, LAST_UPDATE_FILE), { force: true });
      }),
    refused: ({ reason, missing }) =>
      quietly(() => {
        if (reason === "rolled-back" && update.to !== undefined) return end({ result: reason });
        // With another version in use since, this run's end is no news of the one that runs.
        if (back || !REASONS.includes(reason) || inUse() !== from) return;
        end({ result: "failed", reason, step, ...(isCount(missing) && { missing }) });
      }),
  };
}
