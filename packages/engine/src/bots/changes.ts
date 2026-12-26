// Who changed what a bot goes by: in its own files (`own-files.ts`) its instructions, its job, its
// memory, a skill, a file it was given to keep, or its program's settings, and in the record its
// rules, what it may do without asking, Ask before changes, and what a bot team tells it, which is
// one of its instructions. With a team each change is kept with the person, or with nobody when it
// isn't known who; never what those files say. A write from Settings and a bot's own tool are looked at around
// the write itself, and what an agent wrote to the files directly as its turn ends, or as the engine
// starts again when a restart cut the turn off. Of what is found in the files so (`found`), only who
// started the run is known, and that is all that is said. Of its instructions, its job and its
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

/**
 * What differs between two looks at a bot's files. Where one couldn't see all, only what both saw
 * is told apart, and that there is too much to see of what it goes by is itself a change of the
 * instructions.
 */
function changedIn(before: OwnFiles, after: OwnFiles): Change[] {
  const unseen = new Set([...before.unseen, ...after.unseen]);
  const isUnseen = (path: string): boolean =>
    unseen.has(path) || (path.includes("/") && isUnseen(path.slice(0, path.lastIndexOf("/"))));
  const parts = new Set<string>();
  for (const path of new Set([...before.files.keys(), ...after.files.keys()])) {
    const [was, now] = [before.files.get(path), after.files.get(path)];
    if (stateOf(was) === stateOf(now) || isUnseen(path)) continue;
    if (was === undefined || now === undefined || !sameUnread(was, now))
      parts.add((now ?? was)!.part);
  }
  const states = new Map([...parts].map((part) => [part, [] as string[]]));
  for (const [path, file] of after.files) {
    const state = stateOf(file);
    if (state !== undefined) states.get(file.part)?.push(`${path}:${state}`);
  }
  const changes = [...parts].map((part): Change => {
    const now = states.get(part)!;
    return { ...partOf(part), state: now.length === 0 ? null : hashText(now.join("\n")) };
  });
  const [wasCut, cut] = [before, after].map((look) => look.unseen.some((path) => path !== BELOW));
  if (cut && !wasCut && !parts.has(keyOf({ what: "instructions" })))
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

/** A look as its turn's row keeps it, through a restart: each path's part and state, never a text. */
export const lookKept = (look: ReturnType<typeof lookAt>): string | null =>
  look === undefined
    ? null
    : JSON.stringify({ ...look, files: { ...look.files, files: [...look.files.files] } });

const lookRead = (kept: string): NonNullable<ReturnType<typeof lookAt>> => {
  const { botId, files } = JSON.parse(kept);
  return { botId, files: { files: new Map(files.files), unseen: files.unseen } };
};

/**
 * As the engine starts: keeps what each turn that a restart cut off had changed until then, whether
 * it goes on or not. One that does is looked at anew as it goes on.
 */
export function keepCutOff(record: EngineRecord, root: string): void {
  const cut = record.looksKept().map(({ turnId, look }) => ({ turnId, before: lookRead(look) }));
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

/** Keeps the look as the bot's last, which what changes outside its runs is told by. */
function keepLast(record: EngineRecord, look: ReturnType<typeof lookAt>): void {
  if (look === undefined) return;
  const { files, unseen } = forOutside(look.files);
  const kept = JSON.stringify({ of: LOOKED_AT, files: [...files], unseen });
  if (kept !== record.lastLook(look.botId)) record.keepLastLook(look.botId, kept);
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
  const found = lookAt(record, root, botId);
  if (found === undefined || record.runsWithLook(found.botId)) return found;
  let look = found;
  const last = JSON.parse(record.lastLook(look.botId) ?? "{}");
  const here = record.view((state) => state.bot(look.botId)?.worksOn) === null;
  const any = [...look.files.files.values()].some((file) => stateOf(file) !== undefined);
  if (here && last.of === LOOKED_AT && any) {
    const before = { files: new Map(last.files), unseen: last.unseen } as OwnFiles;
    look = { ...look, files: withRead(before, look.files) };
    // Only what was seen is said.
    const changes = changedIn(before, forOutside(look.files)).filter(
      ({ state }) => state !== "cut",
    );
    const payload = { botId: look.botId, changes, outside: true };
    const id = `bot-changed:${randomUUID()}`;
    if (changes.length > 0) record.commit({ id, kind: "bot.files.changed", payload, at });
  }
  if (here) keepLast(record, look);
  else record.keepLastLook(look.botId, null);
  return look;
}

/** The look a turn's change is told by, kept with the turn (`lookKept`) and as the bot's last. */
export function keepBefore(
  record: EngineRecord,
  turnId: string,
  look: ReturnType<typeof lookAt>,
): ReturnType<typeof lookAt> {
  record.keepLook(turnId, lookKept(look));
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
 */
export function keepChanges(
  record: EngineRecord,
  root: string,
  before: ReturnType<typeof lookAt>,
  by: By,
  at = Date.now(),
  sure?: { name: string; removed: boolean },
): void {
  if (before === undefined) return;
  const { botId } = before;
  const found = lookAt(record, root, botId);
  const now = found && { ...found, files: withRead(before.files, found.files) };
  keepLast(record, now);
  const changes = now === undefined ? [] : changedIn(before.files, now.files);
  const unseen =
    sure !== undefined && !changes.some(({ what, name }) => what === "skill" && name === sure.name);
  if (unseen) {
    const state = sure.removed ? null : `unseen:${randomUUID()}`;
    changes.push({ what: "skill", name: sure.name, state });
  }
  if (changes.length === 0) return;
  const { from, ...turn } = "from" in by ? by : { ...by, from: undefined };
  const payload = { botId, changes, ...turn, ...(unseen && { sure: sure.name }) };
  const id = `bot-changed:${randomUUID()}`;
  record.commit({ id, kind: "bot.files.changed", payload, at, ...(from && { from }) });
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
 * its own. Only the owner's devices are sent them.
 */
export function ownerTold(
  state: StateView,
  turn: Turn,
  now: number,
  newId: () => string,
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
  const ordinal = (state.messages(turn.taskId).at(-1)?.ordinal ?? 0) + 1;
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
  return JSON.stringify(lead === botId ? { goal, others } : { goal, lead, role: own.role });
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
