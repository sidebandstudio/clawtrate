// Whose a chat and a message are, with a team, and what each request may do with them: the one place
// that decides it. Each person writes only in the chats that are theirs, whatever their role
// (`writes.ts`). A Member also changes only their own chats and their own messages, removes only
// their own files from what is still to be sent, and may stop any run. The engine refuses the rest,
// and marks a chat and a message, so an app hides it without knowing a role.
import { ANOTHER_COMPUTER, forOthers } from "../bots/ask-words.ts";
import { takenBack } from "../bots/team-stop.ts";
import { FOLDER_HELD_LINE } from "../tasks/shown.ts";
import { waitsFor } from "../tools/put.ts";
import type { StateView, StoredEvent } from "../types.ts";
import { routineMark, type ShownCheckIn } from "../checkins/state.ts";
import { wordsPutBack } from "../checkins/bot-changes.ts";
import type { UnreadRoutine } from "../checkins/unread.ts";
import { reworded } from "../checkins/words.ts";
import {
  broughtMarks,
  labelShown,
  withoutComputer,
  writerLabel,
  type KeptWriter,
} from "../moved-writer.ts";
import { isSendersOwn } from "../turns/speaker.ts";
import type { Message, Payload, PersonShown, Task, TaskLine } from "../wire/frames.ts";
import type { Devices } from "./devices.ts";
import { REMOVED_WITH, routineOf } from "./people-commands.ts";
import { NOBODYS_KINDS } from "./roles.ts";
import { shown, theOwner, type Viewer } from "./people.ts";
import {
  chatPerson,
  isTheirs,
  notTheirChat,
  notTheirRoutine,
  routinePerson,
  stillHere,
  unmarkedChanges,
  unmarkedWrites,
  writesIn,
} from "./writes.ts";

type AccountsEnded = Extract<TaskLine, { kind: "accounts-ended" }>;
/** A line about what one person did, which says so to their own devices. */
type Did = Extract<TaskLine, { kind: "run-stopped" | "main-started" }>;

/** Why a Member's change of someone else's message is refused. */
export const MESSAGE_REFUSED = "Only a Manager or the owner can change this message.";
/** Why a Member's removal of a file someone else is about to send is refused. */
export const FILE_REFUSED = "Only a Manager or the owner can remove this file.";
const only = (what: string): string => `Only a Manager or the owner can ${what}.`;

/** What a Member may do only in a chat of their own, in the words of its refusal. */
const CHAT_KINDS: Readonly<Record<string, (payload: Payload) => string>> = {
  "task.archive": () => "archive this chat",
  "task.restore": () => "bring back this chat",
  "task.rename": () => "rename this chat",
  "task.name.again": () => "rename this chat",
  "task.pin": ({ pinned }) => `${pinned === false ? "unpin" : "pin"} this chat`,
  "task.model.set": () => "change this chat's model",
};
/** What does one of those to many chats. */
const MANY_CHATS: Readonly<Record<string, string>> = {
  "tasks.archive": "task.archive",
  "tasks.restore": "task.restore",
};
/** What a Member may do only with a message of their own. */
const MESSAGE_KINDS: ReadonlySet<string> = new Set([
  "queued.cancel",
  "queued.take-back",
  "queued.send-now",
  "queued.send-with",
  "message.delete",
  "message.unlink",
]);

/** What puts words or files into a chat that is there, or sends on what waits there. */
export const WRITES: ReadonlySet<string> = new Set([
  "message.send",
  "task.suggestions.dismiss",
  "message.settle",
  "message.at-reset",
  "task.branch",
  "task.handTo",
  "queued.send-now",
  "queued.send-with",
  "queued.take-back",
  "call.start",
  "file.put.begin",
  "app.save-page",
  "app.restore",
  "app.purge",
]);
/** What starts a chat, or a routine with words of its own: anyone's but a device's that is nobody's. */
export const STARTS: ReadonlySet<string> = new Set([
  "task.create",
  "task.main.new",
  "botTeam.chat",
  "checkin.create",
  "checkin.team.create",
]);

/** Someone, null for the original owner, as `viewer` is shown them. */
const shownAs = (state: StateView, person: string | null, viewer: Viewer) =>
  person === null ? theOwner(state, viewer) : shown(state, person, viewer);

/** A device nobody marked and no person has. */
const isNobodys = ({ owner, person }: Viewer): boolean => !owner && person === null;

/** Why `viewer`'s words are refused in the chat; undefined where they may write. */
export function cantWrite(
  state: StateView,
  viewer: Viewer,
  taskId: string,
  computer: string | undefined,
): string | undefined {
  if (state.task(taskId) === undefined || writesIn(state, viewer, taskId)) return undefined;
  if (isNobodys(viewer)) return unmarkedWrites(computer);
  return notTheirChat(shownAs(state, chatPerson(state, taskId), viewer));
}

/**
 * With a team, why what a request would write is refused, for every role: words, files and work in a
 * chat that isn't theirs, and what a routine that isn't theirs says, also by Undo of a bot's change
 * to it, or Run now or Keep of it. A device that is nobody's is refused any other change too
 * (`nobodysChange`). `computer` is the bots' own, for such a device. Undefined for any other, and
 * for what isn't there.
 */
export function notWritten(
  state: StateView,
  viewer: Viewer,
  kind: string,
  payload: Payload,
  computer: string | undefined,
): string | undefined {
  if (!state.team()) return undefined;
  if (STARTS.has(kind)) {
    if (isNobodys(viewer)) return unmarkedWrites(computer);
    if (typeof payload.taskId !== "string") return undefined;
    return cantWrite(state, viewer, payload.taskId, computer);
  }
  if (kind === "app.purge" || kind === "app.restore") {
    const app = state.removedApp(payload.appId);
    if (app?.fileId && app.taskId) return cantWrite(state, viewer, app.taskId, computer);
  } else if (WRITES.has(kind)) {
    const taskId = MESSAGE_KINDS.has(kind)
      ? state.message(String(payload.messageId))?.taskId
      : String(payload.taskId);
    return taskId === undefined ? undefined : cantWrite(state, viewer, taskId, computer);
  }
  const other =
    isNobodys(viewer) && nobodysChange(state, kind, payload)
      ? unmarkedChanges(computer)
      : undefined;
  const given = kind === "checkin.line.undo" ? wordsPutBack(state, payload.messageId) : payload;
  // Its unread runs are its person's alone, and so is keeping it on all the same.
  const runs =
    kind === "checkin.run" ||
    kind === "checkin.run.reviewed" ||
    kind === "checkin.confirmTeam" ||
    kind === "checkin.keep";
  if (given === undefined || (!runs && kind !== "checkin.update" && given === payload))
    return other;
  const checkIn = state.checkIn(String(given.checkInId));
  if (checkIn === undefined) return other;
  // What its runs are given to read is said by the routine, as its words are.
  if (!runs && given.files === undefined && reworded(checkIn, given).length === 0) return other;
  const whose = routinePerson(state, checkIn);
  if (isTheirs(viewer, whose)) return undefined;
  return isNobodys(viewer)
    ? unmarkedWrites(computer)
    : notTheirRoutine(shownAs(state, whose, viewer));
}

/** Whether a message is the person's own, by the rule its mark goes by (`whoseMessages`). */
const isOwn = (state: StateView, messageId: string, person: string | null): boolean =>
  person !== null && state.writersOf([messageId]).get(messageId)?.person === person;

/**
 * The message a request would change: after a Stop of a turn that waits, its message never runs, and
 * a retry that waits is of its message too.
 */
function messageOf(state: StateView, kind: string, payload: Payload): string | undefined {
  if (MESSAGE_KINDS.has(kind)) return String(payload.messageId);
  if (kind !== "turn.stop" && kind !== "turn.retry.cancel" && kind !== "message.at-reset")
    return undefined;
  const turn = state.turn(String(payload.turnId));
  if (turn === undefined) return undefined;
  if (kind === "message.at-reset") return turn.messageId;
  if (kind === "turn.stop" && turn.status === "queued") return turn.messageId;
  // Or of a failed turn whose retry waits, for its time or its turn to begin.
  const waits = state.pendingRetries({ messageId: turn.messageId });
  return waits.some((retry) => retry.turnId === turn.id) ? turn.messageId : undefined;
}

/**
 * Why a Member's request is refused for whose chat, message or file it is; undefined for any other,
 * and for what isn't there, which the request's own refusal says.
 */
export function notTheirs(
  state: StateView,
  person: string | null,
  kind: string,
  payload: Payload,
): string | undefined {
  const messageId = messageOf(state, kind, payload);
  if (messageId !== undefined)
    return state.message(messageId) === undefined || isOwn(state, messageId, person)
      ? undefined
      : MESSAGE_REFUSED;
  if (kind === "file.drop") {
    const file = state.storedFile(String(payload.fileId));
    // One sent since, or an email card's, is refused as for anyone.
    if (file === undefined || file.messageId !== null || file.requestId !== null) return undefined;
    return file.person !== null && file.person === person ? undefined : FILE_REFUSED;
  }
  if (kind === "botTeam.stop") {
    // It stops what is under way, as anyone may, and takes back what waits. One no person sent,
    // as a bot's or a routine's, is nobody's to keep.
    const writers = state.writersOf(takenBack(state, String(payload.taskId)));
    const all = [...writers.values()];
    return all.every((each) => each.sender === undefined || each.person === person)
      ? undefined
      : MESSAGE_REFUSED;
  }
  if (Object.hasOwn(MANY_CHATS, kind)) {
    const { taskIds } = payload;
    for (const taskId of Array.isArray(taskIds) ? taskIds : []) {
      const reason = notTheirs(state, person, MANY_CHATS[kind]!, { taskId });
      if (reason !== undefined) return reason;
    }
    return undefined;
  }
  if (!Object.hasOwn(CHAT_KINDS, kind)) return undefined;
  const taskId = String(payload.taskId);
  if (state.task(taskId) === undefined || chatPerson(state, taskId) === person) return undefined;
  return only(CHAT_KINDS[kind]!(payload));
}

/**
 * Whether a request would change something a device that is nobody's may not: it reads, may stop what
 * is under way, as anyone may, and is left `NOBODYS_KINDS`. A Stop that would take back someone's
 * waiting message is one, as for a Member. A card's answer is the server's to refuse (`maySettle`).
 */
function nobodysChange(state: StateView, kind: string, payload: Payload): boolean {
  if (kind === "turn.stop" || kind === "botTeam.stop")
    return notTheirs(state, null, kind, payload) !== undefined;
  return kind !== "request.answer" && kind !== "request.skip" && !NOBODYS_KINDS.has(kind);
}

/** A routine as `viewer` is told of it, with a team: whose it is when its words aren't theirs. */
export function routineFor<T extends { id: string }>(
  state: StateView,
  routine: T,
  viewer: Viewer,
): T {
  const person = routinePerson(state, routine);
  if (isTheirs(viewer, person)) return routine;
  const whose = isNobodys(viewer) ? undefined : shownAs(state, person, viewer);
  return { ...routine, cantReword: true as const, ...(whose && { whose }) };
}

/** Whether a file that waits to be sent is the viewer's to see (`waitsFor`). */
const seesWaiting = (state: StateView, file: string | null, viewer: Viewer): boolean => {
  const { standing, owner, person } = viewer;
  return waitsFor(state, file, { member: standing === "member", owner, person });
};

/**
 * With a team, whether a file waits to be sent by someone else than the viewer. An email card's
 * waits for nobody: it goes with its card.
 */
export function waitsElsewhere(state: StateView, fileId: unknown, viewer: Viewer): boolean {
  const file = state.team() ? state.storedFile(String(fileId)) : undefined;
  if (file === undefined || file.messageId !== null || file.requestId !== null) return false;
  return !seesWaiting(state, file.person, viewer);
}

/** With a team, a `file.put` event as the viewer is told it: nothing of a file that isn't theirs. */
export function putFor(state: StateView, given: StoredEvent, viewer: Viewer): Payload {
  const { speaker, ...payload } = given.payload;
  if (payload.requestId !== undefined) return payload;
  const { owner, person = null } = (speaker ?? {}) as { owner?: true; person?: string };
  return seesWaiting(state, owner ? state.ownerPerson() : person, viewer) ? payload : {};
}

const isLine = <K extends TaskLine["kind"]>(
  line: unknown,
  kind: K,
): line is Extract<TaskLine, { kind: K }> => (line as TaskLine | null | undefined)?.kind === kind;

const isDid = (line: unknown): line is Did =>
  isLine(line, "run-stopped") || isLine(line, "main-started");

/** Whether a message's line is told apart for whoever it is sent to (`lineFor`). */
export const isToldApart = (line: unknown): line is AccountsEnded | Did =>
  isLine(line, "accounts-ended") || isDid(line);

/**
 * Whose a routine is, to someone who may change it: the person's of the team it is from, and to the
 * owner, that it is nobody's the engine knows; and whose removal turned it off. To the owner also
 * the mark of one they may take as theirs.
 */
export function whoseRoutine(
  state: StateView,
  { id, enabled, changeId }: Pick<ShownCheckIn, "id" | "enabled" | "changeId">,
  viewer: Viewer,
): Pick<ShownCheckIn, "person" | "nobodys" | "mark" | "offWith"> {
  const person = state.checkInFrom(id);
  const routine =
    viewer.owner && routineOf(state, id) === undefined ? state.checkIn(id) : undefined;
  const mark = routine === undefined ? {} : { mark: routineMark(routine) };
  if (person === null) return viewer.owner ? { nobodys: true, ...mark } : {};
  if (person === state.ownerPerson()) return mark;
  const theirs = shown(state, person, viewer);
  const off = !enabled && changeId?.startsWith(REMOVED_WITH) === true;
  return {
    ...(theirs !== undefined && { person: theirs }),
    ...mark,
    ...(off && theirs?.name !== undefined && { offWith: theirs.name }),
  };
}

/**
 * Such a line as the viewer is told it. Who stopped a run, or started a main chat, is told it was
 * them (`you`), by whose the line is and never by its name, which can change.
 *
 * That the owner's accounts ended comes with the device it names as it is now (`markOf`): its name,
 * and whether the owner marked it since or can mark it. For one that can't be marked yet, also where
 * a new chat has the accounts (`works`): with the viewer, or with a marked device, if there is one,
 * which isn't named. Only the owner and that device itself are told which it is, so to anyone else,
 * another device nobody marked too, it was someone else who wrote, as to everyone once that device
 * is removed. Empty for any other line,
 * which stays as kept.
 */
export function lineFor(
  state: StateView,
  id: string,
  line: unknown,
  { owner, nobodys, person }: Viewer,
  devices: Pick<Devices, "markOf" | "hasOwners">,
): { line?: AccountsEnded | Did } {
  if (isDid(line)) {
    const own = line.owner ? owner : person !== null && state.speakerOf(id).person === person;
    return own ? { line: { ...line, you: true } } : {};
  }
  if (!isLine(line, "accounts-ended") || line.device === undefined) return {};
  const from = state.speakerOf(id).person ?? "";
  const now = owner || nobodys === from ? devices.markOf(from) : undefined;
  const { device: _, ...rest } = line;
  if (now === undefined) return { line: rest };
  const { name, mark } = now;
  if (mark !== undefined) return { line: { ...rest, device: name, mark } };
  const works = owner ? "here" : devices.hasOwners() ? "marked" : undefined;
  return { line: { ...rest, device: name, ...(works && { works }) } };
}

/** Whether a message's line names a computer, which goes by who it is sent to (`movedLineFor`). */
export const namesComputer = (line: unknown): boolean => isLine(line, "bot-moved");

/**
 * A message as told where a moved bot's line names its computer only if they see the computers. To
 * anyone else it says whom to ask, where the bot's runs don't start yet: they can't change the bot.
 */
export const movedLineFor = <T extends { line?: unknown }>(said: T, seesComputers: boolean): T =>
  !seesComputers &&
  isLine(said.line, "bot-moved") &&
  (said.line.from !== undefined || said.line.notYet !== undefined)
    ? {
        ...said,
        line: {
          ...said.line,
          ...(said.line.from !== undefined && { from: ANOTHER_COMPUTER }),
          ...(said.line.notYet !== undefined && { others: true }),
        },
      }
    : said;

/** Whether the line says that a run went without its bot's accounts (`turn.notice`). */
export const isAccountsOff = (line: unknown): boolean =>
  (line as { kind?: unknown } | null | undefined)?.kind === FOLDER_HELD_LINE;

/** What a chat says after that its bot's settings file couldn't be opened, to who may know of it. */
const ACCOUNTS_OFF =
  "This run went without its connected accounts. They come back once the file can be opened.";

/**
 * A message as anyone is sent it: what its line keeps for the engine's own Undo stays here, and so
 * does a mark that only says who is sent it.
 */
export function sentLineFor<T extends { line?: unknown; text?: unknown }>(said: T): T {
  if (isAccountsOff(said.line))
    return { ...said, text: `${String(said.text)} ${ACCOUNTS_OFF}`, line: null };
  if (!isLine(said.line, "runs-on-changed") || said.line.chats === undefined) return said;
  const { chats: _, ...line } = said.line;
  return { ...said, line };
}

/**
 * A turn, or the event of its end, with why it failed as they read it (`forOthers`): also where the
 * same line stands beside it (`Turn.failureDetail`).
 */
export function failureFor<T extends object>(turn: T, seesComputers: boolean): T {
  if (seesComputers) return turn;
  const said = Object.entries(turn).flatMap(([key, line]) => {
    if ((key !== "failureMessage" && key !== "failureDetail") || typeof line !== "string")
      return [];
    const told = forOthers(line);
    return told === line ? [] : [[key, told]];
  });
  return said.length === 0 ? turn : { ...turn, ...Object.fromEntries(said) };
}

/** A Member, or a device that is nobody's, changes no chat but their own. */
const changesNot = (viewer: Viewer, person: string | null): boolean =>
  (viewer.standing === "member" || isNobodys(viewer)) && !isTheirs(viewer, person);

/**
 * The messages a search found as the viewer is told them: who sent each person's, and with a team,
 * in an archived chat, whether they can't restore it. `from`: who started each chat.
 */
export function hitsFor<T extends { messageId: string; taskId: string; archived?: true }>(
  state: StateView,
  hits: readonly T[],
  viewer: Viewer,
  from: () => ReadonlyMap<string, string>,
): (T & Pick<Message, "from" | "cantChange">)[] {
  const ids = hits.map(({ messageId }) => messageId);
  // Each stands alone here.
  const whose = whoseMessages(state, ids, viewer, writerLabel);
  return hits.map((hit) => {
    const sender = whose.get(hit.messageId)?.from;
    const shut =
      hit.archived && state.team() && changesNot(viewer, stillHere(state, from().get(hit.taskId)));
    return { ...hit, ...(sender && { from: sender }), ...(shut && { cantChange: true as const }) };
  });
}

/** Saved answers as the viewer is told them: with a team, which settled chats they can't restore. */
export const answersFor = <T extends { taskId: string; archivedTitle?: string }>(
  state: StateView,
  answers: readonly T[],
  viewer: Viewer,
): (T & { cantChange?: true })[] =>
  answers.map((answer) =>
    answer.archivedTitle !== undefined &&
    state.team() &&
    changesNot(viewer, chatPerson(state, answer.taskId))
      ? { ...answer, cantChange: true as const }
      : answer,
  );

/**
 * A chat as `viewer` is told of it, with a team: whose it is when they can't write there, and what a
 * Member, or a device that is nobody's, can't do with it. `from` is who started each chat
 * (`StateView.chatsFrom`), and `marked` gives it the viewer's own marks (`marksFor`).
 */
export function chatFor<T extends Task>(
  state: StateView,
  task: T,
  viewer: Viewer,
  from: ReadonlyMap<string, string>,
  marked: (task: T) => T,
): T {
  const person = stillHere(state, from.get(task.id));
  const own = isTheirs(viewer, person);
  const nobodys = isNobodys(viewer);
  const member = viewer.standing === "member";
  const shut = changesNot(viewer, person);
  const whose = own || nobodys ? undefined : shownAs(state, person, viewer);
  return {
    ...marked(task),
    ...(!own && { cantWrite: true as const, ...(whose && { whose }) }),
    ...(shut && { cantChange: true as const }),
    ...((member || nobodys) && { cantDelete: true as const }),
  };
}

/** Of these chats, those the viewer may archive. */
export const archivable = (state: StateView, taskIds: string[], viewer: Viewer): string[] =>
  !state.team() || (viewer.standing !== "member" && !isNobodys(viewer))
    ? taskIds
    : taskIds.filter(
        (taskId) =>
          !isNobodys(viewer) &&
          notTheirs(state, viewer.person, "task.archive", { taskId }) === undefined,
      );

/**
 * Of the routines whose runs were left unread, the viewer's own, whose chats are theirs too: whether
 * someone else read theirs is told to nobody.
 */
export const unreadFor = (
  state: StateView,
  routines: UnreadRoutine[],
  viewer: Viewer,
): Omit<UnreadRoutine, "person">[] =>
  routines.flatMap(({ person, ...routine }) =>
    !state.team() ||
    (isTheirs(viewer, person) && isTheirs(viewer, routinePerson(state, { id: routine.checkInId })))
      ? [routine]
      : [],
  );

/** A page of a moved chat as the viewer is told it: who sent each person's message. */
export function movedFor(state: StateView, payload: Payload, viewer: Viewer): Payload {
  const { others: _, ...page } = payload;
  const messages = page.messages as { id: string; role: string; writer?: KeptWriter }[];
  const ids = messages.flatMap(({ id, writer }) => (writer === undefined ? [] : [id]));
  const whose = whoseMessages(state, ids, viewer);
  return {
    ...page,
    messages: messages.map(({ writer, ...each }) => ({
      ...each,
      ...whose.get(each.id),
      ...(each.role === "person" && broughtMarks(writer)),
    })),
  };
}

/**
 * With a team, whose each of these messages of people is, by its id, and to a Member, or a device
 * that is nobody's, whether they can't change it. With or without a team, the writer alone
 * gets the mark on a direct instruction. A moved chat keeps its writer label.
 * That one's computer is named only to whoever may see the computers here, as in `movedLineFor`.
 * One the viewer can't have sent again at a plan's reset says so, by the rule that refuses it.
 */
export function whoseMessages(
  state: StateView,
  messageIds: readonly string[],
  viewer: Viewer,
  label = labelShown,
): ReadonlyMap<string, Pick<Message, "from" | "notAtReset" | "cantChange" | "directInstruction">> {
  if (messageIds.length === 0) return new Map();
  const writers = state.writersOf(messageIds);
  const again = state.repeatsAnswer(
    messageIds.filter((id) => writers.get(id)?.directInstruction === true),
  );
  const team = state.team();
  const senders = new Set(team ? [...writers.values()].map(({ sender }) => sender) : []);
  const names = new Map<string | null | undefined, PersonShown | undefined>();
  for (const sender of senders)
    if (sender !== undefined) names.set(sender, shown(state, sender, viewer));
  // One from nobody's device is no one's own while there are others it could be of.
  if (names.has(null) && state.severalPeople()) names.set(null, { unknown: true });
  const sees = viewer.scopes.includes("manage");
  const owner = viewer.owner || !team ? "Your" : `${state.ownerName() ?? "The owner"}'s`;
  return new Map(
    messageIds.map((id) => {
      const { person = null, sender, moved, owners, directInstruction } = writers.get(id) ?? {};
      const name = moved && label(sees ? moved : withoutComputer(moved), owner);
      const from = name === undefined ? names.get(sender) : { name };
      const cant =
        team &&
        (isNobodys(viewer) ||
          (viewer.standing === "member" && (person === null || person !== viewer.person)));
      const direct =
        directInstruction && !again.has(id) && (viewer.owner ? owners : person === viewer.person);
      return [
        id,
        {
          ...(from && { from }),
          ...(team &&
            (isNobodys(viewer) || !isSendersOwn(state, viewer, id)) && { notAtReset: true }),
          ...(cant && { cantChange: true }),
          ...(direct && { directInstruction: true }),
        },
      ];
    }),
  );
}
