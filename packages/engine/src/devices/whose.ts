// Whose a chat and a message are, with a team. A chat is a Member's own while they started it and
// nobody else has sent a message there, an answer to a question aside; one several people wrote in
// counts as the owner's. A Member changes only their own chats and their own messages, removes only
// their own files from what is still to be sent, and may stop any run. The engine refuses the rest,
// and marks a chat and a message, so an app hides it without knowing a role.
import { takenBack } from "../bots/team-stop.ts";
import { waitsFor } from "../tools/put.ts";
import type { StateView, StoredEvent } from "../types.ts";
import { SEVERAL } from "../turns/speaker.ts";
import type { ShownCheckIn } from "../checkins/state.ts";
import type { Message, Payload, PersonShown, Task, TaskLine } from "../wire/frames.ts";
import type { Devices } from "./devices.ts";
import { REMOVED_WITH } from "./people-commands.ts";
import { shown, type Viewer } from "./people.ts";

type AccountsEnded = Extract<TaskLine, { kind: "accounts-ended" }>;
type RunStopped = Extract<TaskLine, { kind: "run-stopped" }>;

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
/** What a Member may do only with a message of their own. */
const MESSAGE_KINDS: ReadonlySet<string> = new Set([
  "queued.cancel",
  "queued.take-back",
  "queued.send-now",
  "message.delete",
  "message.unlink",
]);

/** The events after which a chat may be another person's than before, or be there at all. */
export const CHANGES_WHOSE: ReadonlySet<string> = new Set([
  "task.created",
  "message.sent",
  "turn.cancelled",
]);

/** Whether a message is the person's own, by the rule its mark goes by (`whoseMessages`). */
const isOwn = (state: StateView, messageId: string, person: string | null): boolean =>
  person !== null && state.writersOf([messageId]).get(messageId)?.person === person;

/**
 * The message a request would change: a Stop of a turn that waits takes its message back, and a
 * retry that waits is of its message too.
 */
function messageOf(state: StateView, kind: string, payload: Payload): string | undefined {
  if (MESSAGE_KINDS.has(kind)) return String(payload.messageId);
  if (kind !== "turn.stop" && kind !== "turn.retry.cancel") return undefined;
  const turn = state.turn(String(payload.turnId));
  if (turn === undefined) return undefined;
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
  if (!Object.hasOwn(CHAT_KINDS, kind)) return undefined;
  const taskId = String(payload.taskId);
  if (state.task(taskId) === undefined || state.ownChats(person).has(taskId)) return undefined;
  return only(CHAT_KINDS[kind]!(payload));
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

/** Whether a message's line is told apart for whoever it is sent to (`lineFor`). */
export const isToldApart = (line: unknown): line is AccountsEnded | RunStopped =>
  isLine(line, "accounts-ended") || isLine(line, "run-stopped");

/**
 * Whose a routine is, to someone who may change it: the person's of the team it is from, and to the
 * owner, that it is nobody's the engine knows; and whose removal turned it off.
 */
export function whoseRoutine(
  state: StateView,
  { id, enabled, changeId }: Pick<ShownCheckIn, "id" | "enabled" | "changeId">,
  viewer: Viewer,
): Pick<ShownCheckIn, "person" | "nobodys" | "offWith"> {
  const { person } = state.checkInSpeaker(id);
  if (person === null || person === SEVERAL) return viewer.owner ? { nobodys: true } : {};
  if (person === state.ownerPerson()) return {};
  const theirs = shown(state, person, viewer);
  const off = !enabled && changeId?.startsWith(REMOVED_WITH) === true;
  return {
    ...(theirs !== undefined && { person: theirs }),
    ...(off && theirs?.name !== undefined && { offWith: theirs.name }),
  };
}

/**
 * Such a line as the viewer is told it. Who stopped a run is told it was them (`you`), by whose the
 * line is and never by its name, which can change.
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
): { line?: AccountsEnded | RunStopped } {
  if (isLine(line, "run-stopped")) {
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

/** With a team, the messages a search found as the viewer is told them: who sent each person's. */
export function hitsFor<T extends { messageId: string }>(
  state: StateView,
  hits: readonly T[],
  viewer: Viewer,
): (T & Pick<Message, "from">)[] {
  const ids = hits.map(({ messageId }) => messageId);
  const whose = whoseMessages(state, ids, viewer);
  return hits.map((hit) => {
    const from = whose.get(hit.messageId)?.from;
    return { ...hit, ...(from && { from }) };
  });
}

/** What a Member's app is told it can't do with a chat. */
export const chatFor = <T extends Task>(task: T, own: ReadonlySet<string>): T => ({
  ...task,
  ...(!own.has(task.id) && { cantChange: true as const }),
  cantDelete: true as const,
});

/**
 * With a team, whose each of these messages of people is, by its id, and to a Member whether they
 * can't change it.
 */
export function whoseMessages(
  state: StateView,
  messageIds: readonly string[],
  viewer: Viewer,
): ReadonlyMap<string, Pick<Message, "from" | "cantChange">> {
  const writers = state.writersOf(messageIds);
  const senders = new Set([...writers.values()].map(({ sender }) => sender));
  const names = new Map<string | null | undefined, PersonShown | undefined>();
  for (const sender of senders)
    if (sender !== undefined) names.set(sender, shown(state, sender, viewer));
  // One from nobody's device is no one's own while there are others it could be of.
  if (names.has(null) && state.severalPeople()) names.set(null, { unknown: true });
  return new Map(
    messageIds.map((id) => {
      const { person = null, sender } = writers.get(id) ?? {};
      const from = names.get(sender);
      const cant = viewer.standing === "member" && (person === null || person !== viewer.person);
      return [id, { ...(from && { from }), ...(cant && { cantChange: true }) }];
    }),
  );
}
