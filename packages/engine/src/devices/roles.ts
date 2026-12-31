// What the person a device belongs to may ask the engine for, once the engine has a team. A
// device's scopes stay the most it may ever do (`wire/scopes.ts`); its person's role narrows them.
// Both are read from the record at each request, never kept from the hello, so a change counts
// from the next one on a connection already open. With no team nothing here applies.
import type { StateView } from "../types.ts";
import type { AgentRequest, Scope } from "../wire/frames.ts";
import { cardAsked } from "./accounts.ts";
import { unmarkedChanges } from "./writes.ts";

/** A person's role in a team. The original owner has no row in `people`, and so none. */
export type Role = "owner" | "manager" | "member";

/**
 * Whose a device is, on an engine with a team: `original` for the original owner's, a person's by
 * their role, `unassigned` for one the owner hasn't marked and no person has, `unclaimed` for such a
 * one that joined once there was a team, or `removed` for a person who is no longer in the team.
 */
export type Standing = "original" | Role | "unassigned" | "unclaimed" | "removed";

/** Why a Member's yes to a bot's change is refused. */
export const ALLOW_REFUSED = "Only a Manager or the owner can allow this.";
/** Why a Member's delete of a chat is refused. */
export const DELETE_REFUSED = "Only a Manager or the owner can delete a chat.";
/** Why a Member's new main chat is refused: the one there is everyone's. */
export const NEW_MAIN_REFUSED = "Only a Manager or the owner can start a new main chat.";
/** Why a Member's message goes to no bot whose program the engine can't have ask first. */
export const CANT_ASK_REFUSED =
  "This bot can't ask before it makes changes, so only Managers and the owner can use it.";
/**
 * Why a bot that asks before changes doesn't run: `program` is too old where it works, `there`. The
 * computer goes by its name, since the line is read on any device.
 */
export const updateToAskLine = (program: string, there: string): string =>
  `Update ${program} on ${there} to use Ask before changes.`;
/** Why a Member can't answer, skip or decline in a turn their own words didn't start. */
export const ANSWER_REFUSED = "Only a Manager or the owner can answer this.";

/** Why a yes of anyone but the owner is refused to what is theirs alone to allow. */
export const OWNER_ALLOWS = "Only the owner can allow this.";
/** Why anyone but the owner is refused what is theirs alone. */
export const OWNER_DOES = "Only the owner can do this.";
/** Why a Member's Run now is refused. */
const RUN_REFUSED = "Only a Manager or the owner can run a routine.";
/** Why a Member is told nothing of what runs used, a bot's this week among them. */
const USAGE_REFUSED = "Only a Manager or the owner can see this.";

/** The kinds whose refusal released apps know by its exact words, and say in their own. */
const BARE: ReadonlySet<string> = new Set([
  "device.revoke",
  "device.rename",
  "engine.update.check",
  "engine.update",
]);
const ownerDoes = (kind: string): string => (BARE.has(kind) ? "not allowed" : OWNER_DOES);

/**
 * Devices, codes and the other computers bots work on: an unassigned device may not ask for these
 * either. Any device may still revoke itself, and another of the same person's (`server.ts`).
 */
export const PEOPLE_KINDS: ReadonlySet<string> = new Set([
  "device.code.create",
  "device.revoke",
  "device.rename",
  "device.join.answer",
  "machine.code.create",
  "machine.remove",
  "machine.move.allow",
  "bots.move",
  "person.role.set",
  "person.remove",
]);

/**
 * The people of the engine and codes for them: a Manager's too, for Members and for a device of their
 * own (`invites.ts`).
 */
const INVITE_KINDS: ReadonlySet<string> = new Set([
  "people.list",
  "person.invite",
  "person.invite.cancel",
  "person.device.code",
]);

/**
 * All an unclaimed device may ask for, whatever its scopes: what its app needs to show the code it is
 * marked with. It may end its own session too, as any device may.
 */
export const UNCLAIMED_KINDS: ReadonlySet<string> = new Set([
  "connection.understands",
  "device.owner.get",
  "device.owner.ask",
]);

/**
 * What a device that is nobody's may ask for besides reading and the stop of a run under way
 * (`nobodysChange` in `whose.ts` refuses it the rest): its own mark, session, place and notifications,
 * that its person read something, a fresh look at what is shown, and the end of a call it began
 * before the team.
 */
export const NOBODYS_KINDS: ReadonlySet<string> = new Set([
  "device.owner.get",
  "device.owner.ask",
  "device.owner.drop",
  // Its own session alone: `roleRefusal` refuses any other.
  "device.revoke",
  "device.here",
  "device.push.set",
  "device.activity.set",
  "device.push.clear",
  "bots.deleted.said",
  "agents.look",
  "machine.models",
  "limits.read",
  "tunnel.look",
  "agent.ask.subscriptions",
  "call.settle",
  "call.end",
  "call.heard",
]);

/**
 * These read another product's home, one person's files on this computer: the original owner's
 * alone. Another Owner doesn't get them by that role, nor a device that is nobody's. A bot from a
 * Clawtrate file is made with `bot.create`, which a Manager may.
 */
export const IMPORT_KINDS: ReadonlySet<string> = new Set([
  "import.start",
  "import.stop",
  "import.settle",
  "import.undo.bot",
  "import.undo.task",
  "import.homes",
  "import.preview",
  "import.result",
  "import.started",
]);

/**
 * What a bot adds, or changes of the owner's settings, is the original owner's to ask for and allow,
 * so its Undo is theirs too. (That of what a bot did to its own skill is judged as
 * `bot.skill.undo`: the server's `judgedAs`.) So is a routine that is nobody's, which runs with
 * their accounts once it is theirs, and the end of what Claude Code kept in a bot's folder, which
 * holds their own answers to it: to read that isn't refused, it answers everyone else that it can't
 * be told (`bots/work.ts`). And so is the mark of one of their devices, taken back from another, and
 * whether the bots of a copied engine work on this computer.
 */
export const OWNERS_KINDS: ReadonlySet<string> = new Set([
  "subscription.add.undo",
  "setting.undo",
  "checkin.claim",
  "widget.remove",
  "bot.kept-always.remove",
  "device.owner.unmark",
  "copied.answer",
]);

/**
 * The engine's computer, its programs, subscriptions and own settings: a team's owner alone, though
 * `manage` is enough without a team. An unassigned device is told to be marked first.
 */
export const COMPUTER_KINDS: ReadonlySet<string> = new Set([
  "subscription.add",
  "subscription.rename",
  "subscription.remove",
  "subscription.default.set",
  "subscription.removal",
  "agent.install",
  "agent.update",
  "agent.sign-in.away",
  "agent.sign-in.code",
  "agent.sign-in.away.stop",
  "engine.update.check",
  "engine.update",
  // Where a bot works, and the sign-in there it runs on.
  "bot.relocate",
  "computer.set",
  "computer.task.end",
  "computer.level",
  "computer.level.undo",
  "computer.settings",
  "computer.view",
  "computer.control",
  "computer.input",
  // How long any bot's reply may take.
  "settings.set",
]);

/**
 * Whose the device is now: `owners` for one the owner marked as theirs, else `person`'s, else
 * nobody's. Undefined with no team. `joinedAt` is when it joined: a code that names no person is
 * for the owner's own devices once there is a team, so one that came with it is shown nothing until
 * the owner says it is theirs.
 */
export function standingOf(
  state: StateView,
  owners: boolean,
  person: string | null,
  joinedAt: number,
): Standing | undefined {
  if (!state.team()) return undefined;
  if (owners) return "original";
  if (person === null) return joinedAt < state.teamSince()! ? "unassigned" : "unclaimed";
  const known = state.person(person);
  return known === undefined || known.removed ? "removed" : known.role;
}

/** What is left of a device's own scopes. */
export function scopesFor(
  standing: Standing | undefined,
  scopes: readonly Scope[],
): readonly Scope[] {
  if (standing === "removed" || standing === "unclaimed") return [];
  if (standing !== "member") return scopes;
  return scopes.filter((scope) => scope === "read" || scope === "operate");
}

/**
 * Why a request of `kind` is refused whatever the scopes; undefined when the role allows it.
 * `computer` is the bots' own, by its name.
 */
export function roleRefusal(
  standing: Standing | undefined,
  kind: string,
  computer?: string,
): string | undefined {
  if (standing === undefined || standing === "original") return undefined;
  if (kind === "botTeam.plan.start") {
    if (standing === "unassigned") return unmarkedChanges(computer);
    if (standing === "member") return ALLOW_REFUSED;
  }
  if (IMPORT_KINDS.has(kind) || OWNERS_KINDS.has(kind)) return OWNER_DOES;
  if (standing === "owner") return undefined;
  if (PEOPLE_KINDS.has(kind)) return ownerDoes(kind);
  if (standing === "unassigned" && INVITE_KINDS.has(kind)) return OWNER_DOES;
  if (COMPUTER_KINDS.has(kind))
    return standing === "unassigned" && !BARE.has(kind)
      ? unmarkedChanges(computer)
      : ownerDoes(kind);
  if (standing !== "member") return undefined;
  if (kind === "checkin.run" || kind === "checkin.run.reviewed") return RUN_REFUSED;
  if (kind === "usage.buckets" || kind === "bot.week") return USAGE_REFUSED;
  if (kind === "task.main.new") return NEW_MAIN_REFUSED;
  return kind === "task.delete" ? DELETE_REFUSED : undefined;
}

/**
 * What a connection's app is told of these, so it offers none of what would be refused. One answer
 * stands for all of `COMPUTER_KINDS` and `PEOPLE_KINDS`, and one for `IMPORT_KINDS` and
 * `OWNERS_KINDS`. One kind goes by both: another Owner's `device.code.create` is refused by its call
 * (`devices.ts`). A device that is nobody's is told `onlyReads`, which is more.
 */
export const runsComputer = (standing: Standing | undefined): boolean =>
  standing === "unassigned" || roleRefusal(standing, "computer.set") === undefined;
export const doesOwners = (standing: Standing | undefined): boolean =>
  roleRefusal(standing, "setting.undo") === undefined;

/**
 * Whether the approval is about this computer's use: a yes to it, an install it needs, control for a
 * bot that may only look, or one more look at a Mac that couldn't be used.
 */
const forThisMac = ({ action }: Pick<AgentRequest, "action">): boolean =>
  action?.computer !== undefined ||
  action?.installClawtrate === true ||
  action?.macControl !== undefined ||
  action?.macBlocked !== undefined;

/**
 * Whether a yes to the approval may be this person's: never a Member's or a device's that is
 * nobody's, a request about a connected account and one of the owner's alone only the original
 * owner's, and this computer's use (`forThisMac`) never a Manager's. Who may decline is the server's to say (`maySettle`).
 */
export function mayAllow(
  state: StateView,
  standing: Standing | undefined,
  request: AgentRequest,
): boolean {
  if (standing === undefined || standing === "original") return true;
  if (standing !== "owner" && standing !== "manager") return false;
  const { ownerOnly, byOwner } = request;
  if (cardAsked(state, request) !== undefined || ownerOnly === true || byOwner === true)
    return false;
  return !(standing === "manager" && forThisMac(request));
}
