// Who changed what a bot goes by: in its own files (`own-files.ts`) its instructions, its job, its
// memory, a skill, a file it was given to keep, or its program's settings, and in the record its
// rules, what it may do without asking, Ask before changes, and what a bot team tells it, which is
// one of its instructions. With a team each change is kept with the person, or with nobody when it
// isn't known who; never what those files say. A write from Settings and a bot's own tool are looked at around
// the write itself, and what an agent wrote to the files directly as its turn ends, or as the engine
// starts again when a restart cut the turn off. Of what is found in the files so (`found`), only who
// started the run is known, and that is all that is said. What couldn't be looked at then is looked at
// again later (`finishLate`). Of its instructions, its job and its
// program's settings, what changed while no run of it went and nobody saved it here is kept too, as
// changed outside its runs (`lookOutside`). A change to a skill bots share is one of
// each bot it is on for. The owner sees the last change of each on the bot's page, and in a chat one
// line (`bot-changed`) as a turn of theirs begins that may use an account they connected.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashText } from "./files.ts";
import {
  BELOW,
  keyOf,
  LOOKED_AT,
  ownFiles,
  partOf,
  sameUnread,
  stateOf,
  UNREAD,
  type OwnFile,
  type OwnFiles,
} from "./own-files.ts";
import type { EngineRecord } from "../record.ts";
import type { LibraryRows } from "../library/rows.ts";
import type { KeptBotTeam } from "./teams.ts";
import { nobodysDevice, type NobodysDevice } from "../turns/sender.ts";
import { type From, speakerColumns, turnSpeaker, wordsMayUse } from "../turns/speaker.ts";
import type { Command, Decider, NewEvent, Projector, StateView } from "../types.ts";
import type {
  BotChange,
  BotChanger,
  BotChangesSaid,
  ChangedPart,
  TaskLine,
  Turn,
} from "../wire/frames.ts";

/** A changed part, and what tells its state now: null once its files are gone. */
type Change = ChangedPart & { state: string | null };

/** A line names at most this many people; the rest are counted. */
const LINE_PEOPLE = 2;
/** What a bot remembers alone brings the owner a line at most this often. */
const MEMORY_ALONE_MS = 7 * 86_400_000;
/** In a shared skill's state for a bot: one the bot had of its own gave way to it. */
const OWN_GAVE_WAY = ":given";
/** What can't be looked at for longer than this isn't so for a moment: a change of it counts itself. */
const MOMENT_MS = 60_000;

type Files = OwnFiles["files"];

/** Whether `path` is one of `places`, or below one. */
const isIn = (path: string, places: ReadonlySet<string>): boolean =>
  places.has(path) || (path.includes("/") && isIn(path.slice(0, path.lastIndexOf("/")), places));

/** Whether one of `places` is, or is below or above, one of `others`. */
const doMeet = (places: readonly string[], others: readonly string[]): boolean =>
  places.some((each) => isIn(each, new Set(others))) ||
  others.some((each) => isIn(each, new Set(places)));

/** The places a look couldn't look at. */
const hiddenIn = ({ files }: OwnFiles): string[] =>
  [...files].flatMap(([path, { hidden }]) => (hidden ? [path] : []));

/** The paths that differ between two looks. Where one couldn't see all, only what both saw is compared. */
function pathsChanged(before: OwnFiles, after: OwnFiles): string[] {
  const unseen = new Set([before, after].flatMap((each) => [...each.unseen, ...hiddenIn(each)]));
  return [...new Set([...before.files.keys(), ...after.files.keys()])].filter((path) => {
    const [was, now] = [before.files.get(path), after.files.get(path)];
    if (stateOf(was) === stateOf(now) || isIn(path, unseen)) return false;
    return was === undefined || now === undefined || !sameUnread(was, now);
  });
}

/** Of `paths`, those that are now as in the look `told`, or in neither. None that either couldn't see. */
function pathsAsIn(told: OwnFiles, now: OwnFiles, paths: readonly string[]): string[] {
  const unseen = new Set([told, now].flatMap((each) => [...each.unseen, ...hiddenIn(each)]));
  return paths.filter(
    (path) => stateOf(told.files.get(path)) === stateOf(now.files.get(path)) && !isIn(path, unseen),
  );
}

/**
 * What is there now of folders that `before` knew nothing of, as they couldn't be opened, and that
 * `after` could. Any of it may have changed in between.
 */
function pathsOpened(before: OwnFiles, after: OwnFiles): string[] {
  const shut = new Set(hiddenIn(after));
  const opened = new Set(
    hiddenIn(before).filter(
      // Folders further down are kept without their times.
      (place) =>
        (before.files.get(place)!.seen !== undefined || place.startsWith(BELOW)) &&
        !isIn(place, shut),
    ),
  );
  return [...after.files].flatMap(([path, file]) =>
    stateOf(file) !== undefined && isIn(path, opened) ? [path] : [],
  );
}

/** What tells a part's state in a look: null for none of its files. */
function stateIn(files: Files, part: string): string | null {
  const states = [...files].flatMap(([path, file]) => {
    const state = file.part === part ? stateOf(file) : undefined;
    return state === undefined ? [] : [`${path}:${state}`];
  });
  // Sorted, as a look put together from two has its files in another order.
  return states.length === 0 ? null : hashText(states.sort().join("\n"));
}

/** The parts these paths are of, as they are `after`. */
function partsChanged(paths: readonly string[], before: OwnFiles, after: OwnFiles): Change[] {
  const parts = new Set(
    paths.map((path) => (after.files.get(path) ?? before.files.get(path)!).part),
  );
  return [...parts].map((part) => ({ ...partOf(part), state: stateIn(after.files, part) }));
}

/**
 * What differs between two looks at a bot's files. That there is too much to see of what it goes by
 * is itself a change of the instructions.
 */
function changedIn(
  before: OwnFiles,
  after: OwnFiles,
  paths = pathsChanged(before, after),
): Change[] {
  const changes = partsChanged(paths, before, after);
  const [wasCut, cut] = [before, after].map((look) => look.unseen.some((path) => path !== BELOW));
  if (cut && !wasCut && !changes.some(({ what }) => what === "instructions"))
    changes.push({ what: "instructions", state: "cut" });
  return changes;
}

/**
 * The look `now`, where a file that couldn't be read this time and is as it was in `before` keeps
 * what was read of it then. So what it holds is still compared once it can be read again.
 */
function withRead<Look extends OwnFiles>(before: OwnFiles, now: Look): Look {
  const files = [...now.files].map(([path, file]): [string, OwnFile] => {
    const was = before.files.get(path);
    return [path, file.unread && was && sameUnread(was, file) ? was : file];
  });
  return { ...now, files: new Map(files) };
}

/**
 * The look `now`, where what it couldn't look at is as the look `before` knew it, so a later look can
 * still be compared with what is there. A change of it may be older than this look (`filled`). A
 * folder's own times are as they are now.
 */
function withKnown(before: OwnFiles, now: OwnFiles): OwnFiles {
  const unknown = new Set([...before.unseen, ...hiddenIn(before)]);
  const places = new Set(hiddenIn(now).filter((place) => !isIn(place, unknown)));
  if (places.size === 0) return now;
  const files = new Map([...now.files].filter(([path]) => !places.has(path)));
  for (const [path, file] of before.files) {
    if (!isIn(path, places) || files.has(path)) continue;
    const seen = (places.has(path) && now.files.get(path)?.seen) || file.seen;
    files.set(path, { ...file, ...(seen !== undefined && { seen }) });
  }
  return { ...now, files, filled: [...(now.filled ?? []), ...places] };
}

/** Looks at a bot's files, with a team; undefined without one, or when they can't be read now. */
export function lookAt(
  record: EngineRecord,
  root: string,
  botId: string | undefined,
): { botId: string; files: OwnFiles } | undefined {
  if (botId === undefined || !record.view((state) => state.team())) return undefined;
  try {
    return { botId, files: ownFiles(root, botId) };
  } catch {
    return undefined;
  }
}

type Look = NonNullable<ReturnType<typeof lookAt>>;

/**
 * A look as its turn's row keeps it, through a restart: each path's part and state, never a text.
 * `begun` is higher the later its run began among those of the bot that go.
 */
export const lookKept = (look: Look | undefined, begun = 0): string | null =>
  look === undefined
    ? null
    : JSON.stringify({ ...look, begun, files: { ...look.files, files: [...look.files.files] } });

/** One an earlier version kept has no number: it is from before any that has. */
const lookRead = (kept: string): Look & { begun: number } => {
  const { botId, begun = 0, files } = JSON.parse(kept);
  return { botId, begun, files: { files: new Map(files.files), unseen: files.unseen } };
};

/**
 * As the engine starts: keeps what each turn that a restart cut off had changed until then, whether
 * it goes on or not. One that does is looked at anew as it goes on.
 */
export function keepCutOff(record: EngineRecord, root: string): void {
  const looks = () =>
    record.looksKept().map(({ turnId, look }) => ({ turnId, before: lookRead(look) }));
  for (const botId of new Set(looks().map(({ before }) => before.botId)))
    finishLate(record, root, botId);
  const cut = looks();
  for (const { turnId, before } of cut) {
    const beside = cut.flatMap((other) =>
      other.turnId !== turnId && other.before.botId === before.botId ? [other.turnId] : [],
    );
    keepChanges(record, root, before, { turnId, beside, found: true });
    record.keepLook(turnId, null);
  }
}

/** The parts of which a change outside the bot's runs is kept: no work of the engine's own is theirs. */
const OUTSIDE: ReadonlySet<ChangedPart["what"]> = new Set(["instructions", "job", "allowed"]);

/** Of a look, what a change outside runs is told by: what it read. */
function forOutside({ files, unseen }: OwnFiles): OwnFiles {
  const own = [...files].filter(([, { part }]) => OUTSIDE.has(partOf(part).what));
  const unread = own.flatMap(([path, { state }]) => (state === UNREAD ? [path] : []));
  return { files: new Map(own), unseen: [...unseen, ...unread] };
}

/** The bot's last look; undefined for none, and for one that went through other places. */
function lastRead(record: EngineRecord, botId: string): (OwnFiles & { all: boolean }) | undefined {
  const { of, files, unseen, all } = JSON.parse(record.lastLook(botId) ?? "{}");
  // One an earlier version kept has only what a change outside runs is told by.
  return of === LOOKED_AT ? { files: new Map(files), unseen, all: all === true } : undefined;
}

/**
 * Keeps the look as the bot's last, which what changes outside its runs is told by, and what a run
 * that begins while something can't be looked at is.
 */
function keepLast(record: EngineRecord, look: ReturnType<typeof lookAt>): void {
  if (look === undefined) return;
  const last = lastRead(record, look.botId);
  setLast(record, look.botId, last?.all ? withKnown(last, look.files) : look.files);
}

function setLast(record: EngineRecord, botId: string, { files, unseen }: OwnFiles): void {
  const kept = JSON.stringify({ of: LOOKED_AT, all: true, files: [...files], unseen });
  if (kept !== record.lastLook(botId)) record.keepLastLook(botId, kept);
}

/** Look `files` with these paths as they are in `now`. */
function withPaths<Look extends OwnFiles>(look: Look, paths: readonly string[], now: Files): Look {
  const files = new Map(look.files);
  for (const path of paths) {
    const file = now.get(path);
    if (file === undefined) files.delete(path);
    else files.set(path, file);
  }
  return { ...look, files };
}

/** What couldn't be looked at right after a save, or as a run ended, and how it was before. */
interface Late {
  files: [string, OwnFile][];
  places: string[];
  /** `outside`: it had changed before a run began, while none went. */
  by: By | { outside: true };
  at: number;
  /** A skill the save is kept with already. */
  told?: string;
  /** Of a run that was the first of those that went: how it was before is what was told (`toldLook`). */
  first?: boolean;
}

const isRuns = (by: Late["by"]): by is Extract<By, { turnId: unknown }> & { found: true } =>
  "found" in by && by.found === true;
const isOutside = (by: Late["by"]): by is { outside: true } => "outside" in by;

const lateRead = (record: EngineRecord, botId: string): Late[] =>
  JSON.parse(record.lateLooks(botId) ?? "[]");
const keepLate = (record: EngineRecord, botId: string, late: readonly Late[]): void =>
  record.keepLateLooks(botId, late.length === 0 ? null : JSON.stringify(late));

/** Turns of the bot that run and keep the look they began with, the first that began first. */
const looksOf = (record: EngineRecord, botId: string) =>
  record
    .looksKept()
    .map(({ turnId, look }) => ({ turnId, before: lookRead(look) }))
    .filter(({ before }) => before.botId === botId)
    .sort((a, b) => a.before.begun - b.before.begun);

/**
 * The bot's files with all that was told of them and nothing that waits to be: the look the first of
 * the runs that go began with, as what is told since is in it (`notInRuns`). Undefined while none goes.
 */
const toldLook = (record: EngineRecord, botId: string): OwnFiles | undefined =>
  looksOf(record, botId)[0]?.before.files;

/** What is told of these paths isn't found in a run that goes on, or that is looked at again later. */
function notInRuns(
  record: EngineRecord,
  botId: string,
  paths: readonly string[],
  now: OwnFiles,
): void {
  if (paths.length === 0) return;
  for (const { turnId, before } of looksOf(record, botId)) {
    const files = withPaths(before.files, paths, now.files);
    record.keepLook(turnId, lookKept({ botId, files }, before.begun));
  }
  const late = lateRead(record, botId);
  const found = ({ by }: Late) => isRuns(by) || isOutside(by);
  if (!late.some(found)) return;
  const others = late.map((each) => {
    if (!found(each)) return each;
    const places = new Set(each.places);
    const files = withPaths(
      { files: new Map(each.files), unseen: [] },
      paths.filter((path) => isIn(path, places)),
      now.files,
    );
    return { ...each, files: [...files.files] };
  });
  keepLate(record, botId, others);
}

/**
 * Keeps what `now` couldn't look at and `before` could, to be compared once it can be again: all of
 * it for a run, and for a save only `wrote`, the path it wrote to, as a run may change the rest.
 */
function keepForLater(
  record: EngineRecord,
  before: NonNullable<ReturnType<typeof lookAt>>,
  now: OwnFiles,
  by: By,
  at: number,
  { wrote, told }: { wrote?: string | undefined; told?: string | undefined } = {},
): void {
  const { botId, files } = before;
  const unknown = new Set([...files.unseen, ...hiddenIn(files)]);
  const hidden = hiddenIn(now).filter((place) => !isIn(place, unknown));
  // Also where nothing was known before: that something was written there is.
  const wroteIn = wrote !== undefined && isIn(wrote, new Set(hiddenIn(now))) ? [wrote] : [];
  const places = isRuns(by) ? hidden : wroteIn;
  if (places.length === 0) return;
  const late = lateRead(record, botId);
  // One that waits for the same already is from before this one: either may have made the change.
  const waits = late.find((each) => {
    const all = new Set(each.places);
    return isRuns(each.by) && places.every((place) => isIn(place, all));
  });
  if (isRuns(by) && waits !== undefined && isRuns(waits.by)) {
    // One of someone else is enough: then nobody is named.
    const { turnId: first, beside = [] } = waits.by;
    const other = record.view((state) => {
      const of = (turnId: unknown) => JSON.stringify(turnSpeaker(state, String(turnId)));
      const others = [by.turnId, ...(by.beside ?? [])].filter((each) => of(each) !== of(first));
      return beside.some((each) => of(each) !== of(first)) ? undefined : others[0];
    });
    if (other === undefined) return;
    waits.by = { ...waits.by, beside: [...beside, other] };
    return keepLate(record, botId, late);
  }
  const all = new Set(places);
  const kept = [...files.files].filter(([path]) => isIn(path, all));
  const first = isRuns(by) && looksOf(record, botId)[0]?.turnId === by.turnId;
  keepLate(record, botId, [
    ...late,
    { files: kept, places, by, at, ...(told !== undefined && { told }), ...(first && { first }) },
  ]);
}

/**
 * Looks again at what couldn't be looked at after a save or as a run ended, and keeps what changed
 * of it with whom it is from. Saves come first and runs last, so what someone saved, or what had
 * changed before a run began, is not found in the run too.
 */
export function finishLate(
  record: EngineRecord,
  root: string,
  botId: string | undefined,
  at = Date.now(),
): void {
  if (botId === undefined || record.lateLooks(botId) === undefined) return;
  const now = lookAt(record, root, botId)?.files;
  if (now === undefined) return;
  const hidden = hiddenIn(now);
  const left: Late[] = [];
  const order = ({ by }: Late) => (isRuns(by) ? 2 : isOutside(by) ? 1 : 0);
  for (const turn of [0, 1, 2]) {
    // Read again each time, as those before changed what these are compared with.
    for (const late of lateRead(record, botId).filter((each) => order(each) === turn)) {
      const places = new Set(late.places);
      const before: OwnFiles = { files: new Map(late.files), unseen: [] };
      const paths = pathsChanged(before, now).filter((path) => isIn(path, places));
      // The state with only this change in it: a run that goes may have changed more of the part, and
      // its state is told as that run's later. One state told twice is one change.
      const told = toldLook(record, botId) ?? lastRead(record, botId) ?? now;
      const changes = partsChanged(paths, before, withPaths(told, paths, now.files)).filter(
        ({ what, name }) => what !== "skill" || name !== late.told,
      );
      let still = late.places.flatMap((place) => [
        ...hidden.filter((each) => isIn(each, new Set([place]))),
        ...(hidden.some((each) => each !== place && isIn(place, new Set([each]))) ? [place] : []),
      ]);
      if (at - late.at > MOMENT_MS)
        still = still.filter((place) => {
          const [was, is] = [before.files.get(place), now.files.get(place)];
          if (was?.seen === undefined || is?.seen === undefined || was.seen === is.seen)
            return true;
          const { part } = was;
          const known = [...before.files].some(
            ([path, file]) => isIn(path, new Set([place])) && stateOf(file) !== undefined,
          );
          if (known && !changes.some((each) => keyOf(each) === part))
            changes.push({ ...partOf(part), state: is.seen });
          // Told, so nothing is compared with how it was any more.
          paths.push(...[...before.files.keys()].filter((path) => isIn(path, new Set([place]))));
          return false;
        });
      if (isRuns(late.by)) {
        // Any run since may have made it as well, also one that waits for the same place itself.
        const { turnId, beside = [] } = late.by;
        const going = looksOf(record, botId).map((each) => each.turnId);
        const waiting = lateRead(record, botId).flatMap(({ by, places: theirs }) =>
          isRuns(by) && doMeet(theirs, late.places) ? [by.turnId, ...(by.beside ?? [])] : [],
        );
        const others = [...new Set([...beside, ...going, ...waiting])].filter(
          (each): each is string => each !== undefined && each !== turnId,
        );
        keepFound(record, botId, changes, { turnId, beside: others, found: true }, at);
      } else {
        const told = isOutside(late.by) ? changes.filter(({ what }) => OUTSIDE.has(what)) : changes;
        keepFound(record, botId, told, late.by, at);
      }
      // A skill, the memory or a given file isn't told as changed outside the runs, so it stays with
      // the run that goes: that may have changed it, and it would be told nowhere else.
      const partAt = (path: string) => (now.files.get(path) ?? before.files.get(path))!.part;
      const said = isOutside(late.by)
        ? paths.filter((path) => OUTSIDE.has(partOf(partAt(path)).what))
        : paths;
      // As in `keepChanges`: what is again as it was told is no change of a run that goes on.
      const known = [...before.files.keys(), ...now.files.keys()].filter((path) =>
        isIn(path, places),
      );
      const asTold = late.first ? pathsAsIn(before, now, known) : [];
      notInRuns(record, botId, [...said, ...asTold], now);
      const last = lastRead(record, botId);
      if (last !== undefined && paths.length > 0)
        setLast(record, botId, withPaths(last, paths, now.files));
      if (still.length === 0) continue;
      const all = new Set(still);
      const files = late.files.filter(([path]) => isIn(path, all));
      left.push({ ...late, files, places: still });
    }
  }
  keepLate(record, botId, left);
}

/** Keeps these changes of the bot's files with whom they are from. */
function keepFound(
  record: EngineRecord,
  botId: string,
  changes: readonly Change[],
  by: Late["by"],
  at: number,
  sure?: string,
): void {
  if (changes.length === 0) return;
  const { from, ...turn } = "from" in by ? by : { ...by, from: undefined };
  const payload = { botId, changes, ...turn, ...(sure !== undefined && { sure }) };
  const id = `bot-changed:${randomUUID()}`;
  record.commit({ id, kind: "bot.files.changed", payload, at, ...(from && { from }) });
}

/**
 * Looks at a bot's files as one of its turns is about to begin, or before a write from Settings.
 * While no run of it goes that tells its own changes, what is not as the last look left it changed
 * outside its runs, and is kept so, with nobody's name.
 */
export function lookOutside(
  record: EngineRecord,
  root: string,
  botId: string | undefined,
  at = Date.now(),
): ReturnType<typeof lookAt> {
  finishLate(record, root, botId, at);
  const now = lookAt(record, root, botId);
  if (now === undefined) return undefined;
  let look = now;
  const last = lastRead(record, look.botId);
  if (record.runsWithLook(look.botId)) return knownOf(last, look);
  const here = record.view((state) => state.bot(look.botId)?.worksOn) === null;
  const any = [...look.files.files.values()].some((file) => stateOf(file) !== undefined);
  if (here && last !== undefined && any) {
    look = { ...look, files: withRead(last, look.files) };
    // Only what was seen is said.
    const changes = changedIn(forOutside(last), forOutside(look.files)).filter(
      ({ state }) => state !== "cut",
    );
    keepFound(record, look.botId, changes, { outside: true }, at);
  }
  if (here && last?.all) keepMoved(record, last, look, at);
  if (here) keepLast(record, look);
  else record.keepLastLook(look.botId, null);
  return here ? knownOf(last, look) : look;
}

/**
 * A folder that couldn't be opened, and whose own times aren't those of the last look, changed while
 * no run went: that waits as such, to be told once it can be looked at (`finishLate`).
 */
function keepMoved(
  record: EngineRecord,
  last: OwnFiles,
  { botId, files }: NonNullable<ReturnType<typeof lookAt>>,
  at: number,
): void {
  const late = lateRead(record, botId);
  const waits = new Set(late.flatMap(({ by, places }) => (isOutside(by) ? places : [])));
  const places = hiddenIn(files).filter((place) => {
    const [was, is] = [last.files.get(place), files.files.get(place)];
    return was?.seen !== undefined && !was.hidden && is?.seen !== undefined && was.seen !== is.seen
      ? !isIn(place, waits)
      : false;
  });
  if (places.length === 0) return;
  const all = new Set(places);
  const kept = [...last.files].filter(([path]) => isIn(path, all));
  keepLate(record, botId, [...late, { files: kept, places, by: { outside: true }, at }]);
}

/** `look`, with what it couldn't look at as the bot's last look knew it. */
const knownOf = (last: ReturnType<typeof lastRead>, look: NonNullable<ReturnType<typeof lookAt>>) =>
  last?.all ? { ...look, files: withKnown(last, look.files) } : look;

/** The look before a bot's own tool writes to its files, or as its run begins. */
export function lookBefore(
  record: EngineRecord,
  root: string,
  botId: string | undefined,
): ReturnType<typeof lookAt> {
  const look = lookAt(record, root, botId);
  return look && knownOf(lastRead(record, look.botId), look);
}

/** The look a turn's change is told by, kept with the turn (`lookKept`) and as the bot's last. */
export function keepBefore(
  record: EngineRecord,
  turnId: string,
  look: ReturnType<typeof lookAt>,
): ReturnType<typeof lookAt> {
  const going = look === undefined ? [] : looksOf(record, look.botId);
  // Its message may have been sent before theirs.
  record.keepLook(turnId, lookKept(look, 1 + (going.at(-1)?.before.begun ?? 0)));
  keepLast(record, look);
  return look;
}

/** Who a change is from: a client's connection, or the words of the turn it was made in. */
export type By =
  | { from: From | undefined }
  | { turnId: string | undefined; beside?: string[]; found?: true };

/**
 * Keeps what changed in the bot's files since `before`, and by whom. `beside`: other turns of the
 * bot that ran meanwhile, as either may have written what an agent wrote to the files itself.
 * `found`: only that it changed during the turn is known, not who or what wrote it.
 * `sure`: a skill someone added, removed or put back, a change also where the look didn't reach.
 * `wrote`: the path in the bot's folder that a save wrote to, where it is known. Of what couldn't be
 * looked at before a save, or before a call of the bot's own tool, only a change there is theirs. Any
 * other may be older, so the bot's last look stays as it was there, and the run that goes, or the
 * next look with none, finds it.
 */
export function keepChanges(
  record: EngineRecord,
  root: string,
  before: ReturnType<typeof lookAt>,
  by: By,
  at = Date.now(),
  sure?: { name: string; removed: boolean },
  wrote = sure && `skills/${sure.name}`,
): void {
  if (before === undefined) return;
  const { botId } = before;
  const found = lookAt(record, root, botId);
  const read = found && withRead(before.files, found.files);
  const filled = new Set(isRuns(by) ? [] : before.files.filled);
  const theirs = new Set(wrote === undefined ? [] : [wrote]);
  const older = pathsChanged(before.files, read ?? before.files).filter(
    (path) => isIn(path, filled) && !isIn(path, theirs),
  );
  const now = read && withPaths(read, older, before.files.files);
  keepLast(record, now && { botId, files: now });
  // Of a folder nothing was known of, a save is told by the path it wrote to, and a run by all that is
  // there: one too many is better than one that is told nowhere.
  const opened = now === undefined ? [] : pathsOpened(before.files, now);
  const differ = [
    ...(now === undefined ? [] : pathsChanged(before.files, now)),
    ...opened.filter((path) => isRuns(by) || isIn(path, theirs)),
  ];
  const last = toldLook(record, botId);
  // What is again as it was last told is no change of any run, also of one that began in between.
  const asTold = new Set(
    now === undefined || last === undefined || !isRuns(by)
      ? []
      : pathsAsIn(last, now, [
          ...differ,
          ...looksOf(record, botId).flatMap((each) => pathsChanged(each.before.files, now)),
        ]),
  );
  const paths = differ.filter((path) => !asTold.has(path));
  if (now !== undefined && !isRuns(by)) keepOverwritten(record, before, paths, by, at);
  // Each with only these changes in its state, as in `finishLate`.
  const alone = now && withPaths(last ?? now, paths, now.files);
  const changes = (now === undefined ? [] : changedIn(before.files, now, paths)).map((each) =>
    each.state === null || each.state === "cut"
      ? each
      : { ...each, state: stateIn(alone!.files, keyOf(each)) },
  );
  const unseen =
    sure !== undefined && !changes.some(({ what, name }) => what === "skill" && name === sure.name);
  if (unseen) {
    const state = sure.removed ? null : `unseen:${randomUUID()}`;
    changes.push({ what: "skill", name: sure.name, state });
  }
  const told = unseen ? sure.name : undefined;
  keepFound(record, botId, changes, by, at, told);
  if (now === undefined) return;
  notInRuns(record, botId, [...paths, ...asTold], now);
  keepForLater(record, before, now, by, at, { wrote, told });
}

/**
 * Keeps what a run that goes had changed of the files at `paths` before someone wrote over it: the
 * run's end can't find it any more. `before` is the look right before that write. Any run whose own
 * look has them otherwise, or couldn't see them, may have made it; one that began since has not.
 */
function keepOverwritten(
  record: EngineRecord,
  { botId, files }: NonNullable<ReturnType<typeof lookAt>>,
  paths: readonly string[],
  by: By,
  at: number,
): void {
  const going = looksOf(record, botId);
  const told = going[0]?.before.files;
  if (told === undefined) return;
  // One that is again as it was last told has no change to tell, and nobody is named for it.
  const asTold = new Set(pathsAsIn(told, files, paths));
  const differ = new Set(going.flatMap(({ before }) => pathsChanged(before.files, files)));
  const changed = paths.filter((path) => differ.has(path) && !asTold.has(path));
  const [turnId, ...beside] = going
    .filter(({ before }) => pathsAsIn(before.files, files, changed).length < changed.length)
    .map((each) => each.turnId);
  // What the run itself writes over with a tool of the bot's own is one change of its person's.
  if (turnId === undefined || (beside.length === 0 && "turnId" in by && turnId === by.turnId))
    return;
  // One may be gone now, and only a later run's look knew it.
  const was = new Map(going.flatMap(({ before }) => [...before.files.files]));
  const alone = withPaths(told, changed, files.files);
  const changes = partsChanged(changed, { files: was, unseen: [] }, alone);
  keepFound(record, botId, changes, { turnId, beside, found: true }, at);
}

/** Keeps what changed in the bot's files during a run that has ended, and lets its look go. */
export function keepRun(
  record: EngineRecord,
  root: string,
  before: ReturnType<typeof lookAt>,
  { turnId, beside }: { turnId: string; beside: string[] },
  at = Date.now(),
): void {
  if (before === undefined) return;
  finishLate(record, root, before.botId, at);
  // As kept, since what someone saved meanwhile is left out of it (`notInRuns`).
  const kept = record.lookOf(turnId);
  const look = kept === undefined ? before : lookRead(kept);
  keepChanges(record, root, look, { turnId, beside, found: true }, at);
  record.keepLook(turnId, null);
}

/**
 * Makes a change to the skills bots share, and keeps it with who sent it as one of the skills of each
 * bot it reaches: the bot's copy follows as its next run starts, before that run's files are looked
 * at. Not for `sharer`, the bot whose own skill became the shared one.
 */
export function keepShared<T>(
  record: EngineRecord,
  rows: Pick<LibraryRows, "list" | "switchedOn" | "owns">,
  change: () => T,
  by: { from: From | undefined; at: number; sharer?: unknown },
): T {
  if (!record.view((state) => state.team())) return change();
  /** Each bot's shared skills by name: the version of each, and whether the bot's own gave way. */
  const look = () => {
    const bots = new Map<string, Map<string, string>>();
    const switchedOn = rows.switchedOn();
    for (const skill of rows.list(false))
      for (const botId of switchedOn.get(skill.id) ?? []) {
        const own = rows.owns(botId)[skill.id];
        // One it had of its own, not a copy of the shared one it changed.
        const gave = own?.move === "out" || own?.entries.some((entry) => entry.copy === undefined);
        const stands = own?.move === "back" ? ":back" : gave ? OWN_GAVE_WAY : "";
        const skills = bots.get(botId) ?? new Map<string, string>();
        bots.set(botId, skills.set(skill.name, `shared:${skill.versionId}${stands}`));
      }
    return bots;
  };
  const before = look();
  const made = change();
  const after = look();
  for (const botId of new Set([...before.keys(), ...after.keys()])) {
    if (botId === by.sharer) continue;
    const [was, now] = [before.get(botId), after.get(botId)];
    const changes = [...new Set([...(was?.keys() ?? []), ...(now?.keys() ?? [])])]
      .filter((name) => was?.get(name) !== now?.get(name))
      .map((name): Change => {
        // Its own one stands there again once the shared one doesn't.
        const back = was?.get(name)?.endsWith(OWN_GAVE_WAY) ? "own" : null;
        return { what: "skill", name, state: now?.get(name) ?? back };
      });
    if (changes.length === 0) continue;
    // Its copy of them follows only later: how they were tells no change of a run.
    const last = lastRead(record, botId);
    if (last?.all) {
      const places = new Set(changes.map(({ name }) => `skills/${name}`));
      const files = [...last.files].filter(([path]) => !isIn(path, places));
      keepLast(record, {
        botId,
        files: { files: new Map(files), unseen: [...new Set([...last.unseen, ...places])] },
      });
    }
    const id = `bot-changed:${randomUUID()}`;
    const { from, at } = by;
    const payload = { botId, changes };
    record.commit({ id, kind: "bot.files.changed", payload, at, ...(from && { from }) });
  }
  return made;
}

interface Kept extends ChangedPart {
  /** Who made it, or with `found` who started the run it was made during. */
  person: string | null;
  /** Found in the files as a run ended: who made it isn't known. */
  found: boolean;
  /** Found in them while no run went (`lookOutside`): nor is that. */
  outside: boolean;
  /** For nobody known: the device it came from, with its name then. */
  device: { id: string; name: string } | null;
  /** Not all of these changes that no line said yet came from it. */
  devicesDiffer: boolean;
  state: string | null;
  /** When the first of these changes was made that no line said yet. */
  since: number;
  at: number;
  sequence: number;
  said: boolean;
  /** When the owner was last sent a line of the bot's changes; null before the first since. */
  toldAt: number | null;
}

export interface ChangesView {
  /** The last change of each part of the bot's by each person, and of each found, oldest first. */
  botChanges(botId: string): Kept[];
}

/** `bot_changes.found`: 0 for a change someone made, or how else it was found. */
const FOUND = 1;
const FOUND_OUTSIDE = 2;

export const changesView = (db: DatabaseSync): ChangesView => ({
  botChanges: (botId) =>
    db
      .prepare("SELECT * FROM bot_changes WHERE bot_id = ? ORDER BY sequence, rowid")
      .all(botId)
      .map((row) => ({
        what: String(row.what) as ChangedPart["what"],
        ...(row.name !== "" && { name: String(row.name) }),
        person: row.person_id === "" ? null : String(row.person_id),
        found: row.found === FOUND,
        outside: row.found === FOUND_OUTSIDE,
        device:
          row.device_id === ""
            ? null
            : { id: String(row.device_id), name: String(row.device_name) },
        devicesDiffer: row.devices_differ === 1,
        state: row.state === null ? null : String(row.state),
        since: Number(row.since),
        at: Number(row.changed_at),
        sequence: Number(row.sequence),
        said: row.said === 1,
        toldAt: row.told_at === null ? null : Number(row.told_at),
      })),
});

/** The device's name now, or once it isn't paired any more the one it had then. */
const nameOf = (state: StateView, device: Kept["device"] | undefined): string | undefined =>
  device ? (state.deviceName(device.id) ?? device.name) || undefined : undefined;

/** The last change of each part of the bot's, newest first. */
function lastChanges(state: StateView, botId: string): Kept[] {
  const last = new Map<string, Kept>();
  for (const each of state.botChanges(botId)) last.set(keyOf(each), each);
  return [...last.values()].sort((a, b) => b.sequence - a.sequence);
}

/**
 * `bot.changes`, for the owner alone: the last change of each part, and who made it, or of one that
 * was found who started the run (`run`), or that no run went (`outside`). For nobody known, the
 * device it came from.
 */
export const botChanges = (state: StateView, botId: string): BotChange[] =>
  lastChanges(state, botId).map((each) => {
    const { what, name, person, found, outside, state: now, at } = each;
    const device = nameOf(state, each.device);
    const known = person === null ? undefined : state.person(person)?.name;
    const by: Pick<BotChange, "by"> =
      person !== null && person === state.ownerPerson()
        ? { by: { owner: true, you: true } }
        : known === undefined
          ? {}
          : { by: { name: known } };
    return {
      what,
      ...(name !== undefined && { name }),
      ...(now === null && { removed: true as const }),
      at,
      ...(found ? { run: by } : by),
      ...(outside && { outside: true as const }),
      ...(device && { device }),
    };
  });

/** `bots.changers`, for the owner alone: who else may change what a bot goes by. */
export const botChangers = (state: StateView): BotChanger[] =>
  state.people().flatMap(({ name, role }) => (role === "member" ? [] : [{ name, role }]));

/** Whether a message is a line only the owner is sent. */
export const isOwnersLine = (line: unknown): boolean =>
  (line as TaskLine | null | undefined)?.kind === "bot-changed";

/** What the owner's line says of these changes: who, what, and when the first and the last was. */
function saidOf(state: StateView, kept: readonly Kept[]): BotChangesSaid {
  const kinds = new Map<ChangedPart["what"], Kept[]>();
  for (const each of new Map(kept.map((one) => [keyOf(one), one])).values())
    kinds.set(each.what, [...(kinds.get(each.what) ?? []), each]);
  const names = kept.map(({ person }) =>
    person === null ? undefined : state.person(person)?.name,
  );
  const people = [...new Set(names.filter((name) => name !== undefined))];
  // Named only when all of it is from nobody known, and came from that one device.
  const from = kept[0]?.device;
  const one = kept.every((each) => !each.devicesDiffer && each.device?.id === from?.id);
  const device = people.length === 0 && one ? nameOf(state, from) : undefined;
  return {
    people: people.slice(0, LINE_PEOPLE),
    ...(people.length > LINE_PEOPLE && { others: people.length - LINE_PEOPLE }),
    ...(names.includes(undefined) && { unknown: true }),
    ...(device && { device }),
    changes: [...kinds].map(([what, [only, ...rest]]) => ({
      what,
      ...(rest.length > 0
        ? { count: rest.length + 1 }
        : {
            ...(only!.name !== undefined && { name: only!.name }),
            ...(only!.state === null && { removed: true as const }),
          }),
    })),
    since: Math.min(...kept.map(({ since }) => since)),
    at: Math.max(...kept.map(({ at }) => at)),
  };
}

/**
 * With a team, the line of what other people changed of the bot since the owner was last told, as
 * a turn begins that works for the owner and may use an account they connected. What was found as a
 * run ended is told apart, with who started that run, and what changed outside its runs in a line of
 * its own. Only the owner's devices are sent them. `moved`: the place the turn's own message takes
 * in the same write, which the line stands below.
 */
export function ownerTold(
  state: StateView,
  turn: Turn,
  now: number,
  newId: () => string,
  moved?: number,
): NewEvent[] {
  const owner = state.ownerPerson();
  const bot = state.bot(state.task(turn.taskId)?.botId ?? "");
  if (!state.team() || owner === null || bot === undefined) return [];
  if (!state.usesOwnersAccounts(bot.id) || !wordsMayUse(state, turn.id, owner)) return [];
  const all = state.botChanges(bot.id);
  // Ask before changes is said only when its last change turned it off, and it is off now.
  const asking = all.findLast(({ what }) => what === "asking");
  const off = asking?.state !== "ask" && bot.permissions !== "ask";
  const kept = all.filter(
    (each) =>
      !each.said && each.person !== owner && (each.what !== "asking" || (each === asking && off)),
  );
  if (kept.length === 0) return [];
  // What the bot remembers alone waits until the last line of any kind is a week old.
  const told = Math.max(...all.map(({ toldAt }) => toldAt ?? -Infinity));
  if (kept.every(({ what }) => what === "memory") && now - told < MEMORY_ALONE_MS) return [];
  const [made, runs, outside] = [
    kept.filter((each) => !each.found && !each.outside),
    kept.filter((each) => each.found),
    kept.filter((each) => each.outside),
  ].map((each) => (each.length === 0 ? undefined : saidOf(state, each)));
  const lines: TaskLine[] = [];
  const kind = "bot-changed";
  const first = made ?? runs;
  if (first !== undefined) {
    const { since, at } = first;
    const said = made ?? { people: [], changes: [], since, at };
    lines.push({ kind, botId: bot.id, ...said, ...(runs && { runs }) });
  }
  // An app from before it was told apart reads it as what someone changed.
  if (outside) lines.push({ kind, botId: bot.id, ...outside, outside: true });
  const ordinal = (moved ?? state.messages(turn.taskId).at(-1)?.ordinal ?? 0) + 1;
  // For a reader of the record: an app that doesn't draw the line leaves it out.
  const text = `${bot.name} was changed.`;
  const message = { role: "system", status: "whole", text };
  return [
    ...lines.map((line, index) => ({
      kind: "message.sent",
      taskId: turn.taskId,
      payload: { messageId: newId(), ...message, ordinal: ordinal + index, line },
    })),
    {
      kind: "bot.changes.said",
      payload: { botId: bot.id, sequence: Math.max(...kept.map(({ sequence }) => sequence)) },
    },
  ];
}

/** What a bot team tells one of its bots, as its chats give it (`toldTeam` in `situation.ts`). */
function toldBy(team: KeptBotTeam | undefined, botId: string): string | undefined {
  const own = team?.members.find((member) => member.botId === botId);
  if (team === undefined || own === undefined) return undefined;
  const others = team.members.filter((member) => member !== own);
  const { goal, leadBotId: lead } = team;
  return JSON.stringify({ goal, role: own.role, ...(lead === botId ? { others } : { lead }) });
}

/** The bots that a bot team's event tells something else than before: a goal, a role or a lead. */
function teamChanged(state: StateView, { kind, payload }: NewEvent): NewEvent[] {
  const given = payload.team as KeptBotTeam | undefined;
  const id = given?.id ?? String(payload.teamId);
  const was = state.botTeams().find((team) => team.id === id);
  return toldAnew(state, was, kind === "botTeam.restored" ? state.removedBotTeam(id)?.team : given);
}

/** The other bots of a deleted bot's bot teams, from who deleted it: none of them is told of it now. */
function teamsLeft(state: StateView, botId: string, by: unknown): NewEvent[] {
  const { device, deviceName } = by as NobodysDevice;
  const from = device === undefined ? {} : { device, deviceName };
  return state.botTeams().flatMap((team) => {
    const members = team.members.filter((member) => member.botId !== botId);
    if (members.length === team.members.length) return [];
    const leadBotId = team.leadBotId === botId ? null : team.leadBotId;
    return toldAnew(state, team, { ...team, leadBotId, members }).flatMap(({ kind, payload }) =>
      payload.botId === botId ? [] : [{ kind, payload: { ...payload, speaker: by, ...from } }],
    );
  });
}

/** The bots told something else once a bot team is `now` in the place of `was`. */
function toldAnew(
  state: StateView,
  was: KeptBotTeam | undefined,
  now: KeptBotTeam | undefined,
): NewEvent[] {
  const bots = new Set([was, now].flatMap((team) => team?.members.map(({ botId }) => botId) ?? []));
  return [...bots].flatMap((botId) => {
    if (toldBy(was, botId) === toldBy(now, botId)) return [];
    // Its files' last state stays, so a turn's end still knows a change to them that it has.
    const last = state.botChanges(botId).findLast(({ what }) => what === "instructions");
    const changes: Change[] = [{ what: "instructions", state: last?.state ?? "team" }];
    return [{ kind: "bot.changed", payload: { botId, changes } }];
  });
}

const TEAM_EVENTS = new Set([
  "botTeam.created",
  "botTeam.changed",
  "botTeam.removed",
  "botTeam.restored",
]);

/** What the record alone holds of a bot. The tools it asks about before each use are of its rules. */
const SETTING_EVENTS = new Set(["bot.ruled", "bot.asks-first", "bot.allowed", "bot.set"]);

/**
 * With a team, what a command's events change of what the record alone holds of a bot: its rules,
 * what it may do without asking, Ask before changes, and what a bot team tells it. `stamped` names
 * who sent the command, and for nobody known this its device; a bot's own change is from its turn.
 */
export function settingsChanged(
  state: StateView,
  command: Pick<Command, "from" | "payload">,
  events: readonly NewEvent[],
): NewEvent[] {
  const from = nobodysDevice(state, command);
  const changed = events.flatMap((event): NewEvent[] => {
    const { kind, payload } = event;
    if (TEAM_EVENTS.has(kind)) return state.team() ? teamChanged(state, event) : [];
    // As it is deleted, whether its folder stays or goes later: from then on no team tells of it.
    if (kind === "bot.settled" && payload.status === "removed" && command.payload.by !== undefined)
      return state.team() ? teamsLeft(state, String(payload.botId), command.payload.by) : [];
    if (!SETTING_EVENTS.has(kind)) return [];
    const bot = state.bot(String(payload.botId));
    if (!state.team() || bot === undefined) return [];
    const { permissions } = (payload.set ?? {}) as { permissions?: string };
    const [what, was, now]: [ChangedPart["what"], unknown, unknown] =
      kind === "bot.ruled"
        ? ["rules", bot.rules, payload.rules]
        : kind === "bot.asks-first"
          ? ["rules", bot.askFirst, payload.askFirst]
          : kind === "bot.allowed"
            ? ["allowed", bot.allowed, payload.allowed]
            : ["asking", bot.permissions, permissions ?? bot.permissions];
    const [before, after] = [was, now].map((each) => JSON.stringify(each ?? null));
    if (before === after) return [];
    const changes: Change[] = [{ what, state: what === "asking" ? String(now) : after! }];
    const { taskId } = command.payload;
    const turn =
      command.from === undefined && typeof taskId === "string"
        ? state.runningTurn(taskId)
        : undefined;
    const speaker = turn && turnSpeaker(state, turn.id);
    const kept = { botId: bot.id, changes, ...(speaker && { speaker }) };
    return [{ kind: "bot.changed", payload: kept }];
  });
  return changed.map((event) => ({ ...event, payload: { ...event.payload, ...from } }));
}

export const CHANGE_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, after a write to a bot's own files. A state already kept as a part's last change
   * is that change, made while this turn ran, not another; but for the skill that is `sure`.
   */
  "bot.files.changed"(state, command) {
    const { payload } = command;
    const { botId, turnId, beside, found, outside } = payload as {
      botId: string;
      turnId?: string;
      beside?: string[];
      found?: true;
      outside?: true;
    };
    const last = new Map(lastChanges(state, botId).map((each) => [keyOf(each), each.state]));
    const changes = (payload.changes as Change[]).filter(
      (each) =>
        !last.has(keyOf(each)) ||
        last.get(keyOf(each)) !== each.state ||
        (each.what === "skill" && each.name === payload.sure),
    );
    if (!state.team() || changes.length === 0) return { events: [], effects: [] };
    const speaker = turnId === undefined ? undefined : turnSpeaker(state, turnId);
    const one = (beside ?? []).every(
      (other) => JSON.stringify(turnSpeaker(state, other)) === JSON.stringify(speaker),
    );
    const kept = {
      botId,
      changes,
      ...(speaker && one && { speaker }),
      ...(found && { found }),
      ...(outside && { outside }),
      ...nobodysDevice(state, command),
    };
    return { events: [{ kind: "bot.changed", payload: kept }], effects: [] };
  },
};

export const CHANGE_PROJECTORS: Record<string, Projector> = {
  "bot.changed"(db, { payload, occurredAt, sequence }) {
    const [person] = speakerColumns(db, payload.speaker);
    const keep = db.prepare(
      `INSERT INTO bot_changes
         (bot_id, what, name, person_id, found, state, since, changed_at, sequence, device_id,
          device_name, said)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT (bot_id, what, name, person_id, found) DO UPDATE SET state = excluded.state,
         since = CASE WHEN said = 1 THEN excluded.since ELSE since END,
         devices_differ = CASE WHEN said = 1 THEN 0
           ELSE MAX(devices_differ, device_id <> excluded.device_id) END,
         device_id = excluded.device_id, device_name = excluded.device_name,
         said = 0, changed_at = excluded.changed_at, sequence = excluded.sequence`,
    );
    for (const { what, name = "", state } of payload.changes as Change[])
      keep.run(
        String(payload.botId),
        what,
        name,
        person ?? "",
        payload.outside === true ? FOUND_OUTSIDE : payload.found === true ? FOUND : 0,
        state,
        occurredAt,
        occurredAt,
        sequence,
        String(payload.device ?? ""),
        String(payload.deviceName ?? ""),
      );
  },
  "bot.changes.said"(db, { payload, occurredAt }) {
    db.prepare(
      "UPDATE bot_changes SET said = MAX(said, sequence <= ?), told_at = ? WHERE bot_id = ?",
    ).run(Number(payload.sequence), occurredAt, String(payload.botId));
  },
};
