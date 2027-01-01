// The people of a team by name: the name the original owner gives themselves, and what a card says
// of who answered it and who can. Names are worked out as each is sent, never kept with a card.
import { noDeviceMarkWords } from "@clawtrate/core";
import { readMeta, writeMeta } from "../schema.ts";
import { handOverMarks } from "../tasks/marks.ts";
import type { AgentRequest, Decider, Projector, StateView } from "../types.ts";
import { isDeviceName, type MailSend, type PersonShown, type Scope } from "../wire/frames.ts";
import { mailNotYours } from "../connections/record.ts";
import { chatUsesOwners } from "../turns/speaker.ts";
import { cardAsked, isAsked } from "./accounts.ts";
import type { Role, Standing } from "./roles.ts";

/** Where the original owner's name is, beside their reference (`LOCAL_PERSON`). */
export const OWNER_NAME = "owner_name";
const NOT_A_NAME = "That name can't be used. Try another.";
export const NAME_TAKEN = "Someone here already has that name.";

/** Characters that draw nothing, or a gap no space makes. */
const UNSEEN =
  /\p{Default_Ignorable_Code_Point}|[\u2800\uFFF9-\uFFFB\u{13441}\u{13442}\u{1D159}]|\u{16FE4}/gu;
/** Of those, the ones letters and emoji are joined or told apart by, which a name keeps. */
const JOINS = /\u200C|\u200D|\uFE0E|\uFE0F/;
/** What a card says in place of a name, so no name reads as one of them. */
const NOT_NAMES = new Set(["you", "owner", "the owner", "someone else"]);

/**
 * A name as another is compared with it: by its letters, not its spacing, case, width or hidden
 * characters. Those go first, so none keeps a letter from its accent, and again after, as what a
 * character stands for can hold one.
 */
const alike = (name: string): string =>
  name
    .replace(UNSEEN, "")
    .normalize("NFKC")
    .replace(UNSEEN, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

/** Whether two names read as one. */
export const sameName = (a: string, b: string): boolean => alike(a) === alike(b);

/**
 * A person's name as it is kept, trimmed, with no character that doesn't show, and held to a device
 * name's limits, or why it is refused. No two people here have the same name by `alike`; one no
 * longer in the team has none. The one place a name is taken, the owner's and everyone else's.
 * `of` is the person it is for, null for the original owner.
 */
export function nameFor(
  state: StateView,
  given: unknown,
  of: string | null,
): { name: string } | { refused: string } {
  const name =
    typeof given === "string"
      ? given
          .normalize("NFC")
          .replace(UNSEEN, (each) => (JOINS.test(each) ? each : ""))
          .trim()
      : "";
  if (!isDeviceName(name) || !isDeviceName(alike(name)) || NOT_NAMES.has(alike(name)))
    return { refused: NOT_A_NAME };
  const others = [
    ...(of === null ? [] : [state.ownerName()]),
    ...state.people().flatMap((each) => (each.id === of ? [] : [each.name])),
  ];
  const same = (other: string | undefined) => other !== undefined && alike(other) === alike(name);
  return others.some(same) ? { refused: NAME_TAKEN } : { name };
}

export const PEOPLE_DECIDERS: Record<string, Decider> = {
  /** The original owner's name for themselves: no name is ever taken from their computer. */
  "owner.name.set"(state, command) {
    const named = nameFor(state, command.payload.name, null);
    if ("refused" in named) return named;
    if (named.name === state.ownerName()) return { events: [], effects: [] };
    return { events: [{ kind: "owner.named", payload: named }], effects: [] };
  },
};

export const PEOPLE_PROJECTORS: Record<string, Projector> = {
  "owner.named"(db, event) {
    writeMeta(db, OWNER_NAME, String(event.payload.name));
  },
  "person.joined"(db, { payload, occurredAt }) {
    db.prepare("INSERT INTO people (id, name, role, added_at) VALUES (?, ?, ?, ?)").run(
      String(payload.personId),
      String(payload.name),
      String(payload.role),
      occurredAt,
    );
  },
  "person.role.changed"(db, { payload }) {
    db.prepare("UPDATE people SET role = ? WHERE id = ?").run(
      String(payload.role),
      String(payload.personId),
    );
  },
  /** Their row stays, so what they wrote and reacted keeps their name. */
  "person.removed"(db, { payload, occurredAt }) {
    db.prepare("UPDATE people SET removed_at = ? WHERE id = ? AND removed_at IS NULL").run(
      occurredAt,
      String(payload.personId),
    );
    handOverMarks(db, String(payload.personId));
    db.prepare("DELETE FROM saved_answers WHERE person_id = ?").run(String(payload.personId));
  },
};

export const ownerName = (db: Parameters<typeof readMeta>[0]): string | undefined =>
  readMeta(db, OWNER_NAME);

/** Whose the device a card is sent to is. */
export interface Viewer {
  standing: Standing | undefined;
  /** What its role leaves of the device's own. */
  scopes: readonly Scope[];
  /** The original owner's: their app, or a device they marked. */
  owner: boolean;
  person: string | null;
  /** Its device, while nobody marked it and it is nobody's: it is told no other's name. */
  nobodys?: string;
  noDeviceMark?: true;
  /** Its app said it shows emails (`connection.understands`), so it is sent them whole. */
  mail: boolean;
  /** Its app said it shows an email's files too (`mailFiles`), so it is sent such an email whole. */
  mailFiles: boolean;
  /** Its app said it shows the engine's cards for T3 Code whole (`t3Code`). */
  t3Code: boolean;
}

/** Whether `viewer` is sent `mail` whole, with its files: only then may it send it. */
export const seesMail = (viewer: Viewer, mail: Pick<MailSend, "files">): boolean =>
  viewer.mail && (viewer.mailFiles || mail.files === undefined);

/** Whose eyes a person is shown to. */
type Eyes = Pick<Viewer, "owner" | "person">;

/** A person as `viewer` is shown them; undefined for one the record doesn't know. */
export function shown(
  state: StateView,
  person: string | null,
  viewer: Eyes,
): PersonShown | undefined {
  if (person === null) return undefined;
  if (person === state.ownerPerson()) return theOwner(state, viewer);
  const name = state.person(person)?.name;
  return name === undefined
    ? undefined
    : { name, ...(viewer.person === person && { you: true as const }) };
}

/** The person whose device `viewer`'s is, with a team. */
export const viewerShown = (state: StateView, viewer: Viewer): PersonShown | undefined =>
  !state.team()
    ? undefined
    : viewer.owner
      ? theOwner(state, viewer)
      : shown(state, viewer.person, viewer);

export function theOwner(state: StateView, viewer: Pick<Viewer, "owner">): PersonShown {
  const name = state.ownerName();
  return {
    owner: true,
    ...(name !== undefined && { name }),
    ...(viewer.owner && { you: true as const }),
  };
}

/** Who may do what with one open request: `viewer`'s own, and whether another could answer now. */
export interface Rights {
  viewer(): { answer: boolean; decline: boolean };
  /** The original owner: always, but in real work of someone else's. */
  owner(): boolean;
  /** By role, and by having a device to do it from. */
  other(role: Role, person: string): boolean;
}

/** Whether the device is known to be someone's: the owner's, or a person's of the team. */
const claimed = (viewer: Viewer) => viewer.owner || viewer.person !== null;

/** What a Send is told on an app that wasn't sent the whole email. */
export const MAIL_UNSEEN =
  "Update Clawtrate on this device to see the whole email before you send it.";

/**
 * Why `viewer` can't send an email from `address`, on the engine on `machine`: who can, or on a
 * device that is nobody's, how its own person could. The owner's own device is told so only for an
 * account that isn't known as theirs, which only that computer sends from. With a team, no one else
 * is told the address.
 */
export function mailRefused(
  state: StateView,
  viewer: Viewer,
  address: string,
  machine: string | undefined,
): string {
  if (viewer.owner) return mailNotYours(address, machine);
  if (claimed(viewer)) return `Only ${state.ownerName() ?? "the owner"} can send this email.`;
  const yours = `If that's you, use Clawtrate on ${machine?.trim() || "this bot's computer"}, or mark this device as yours there.`;
  const why = state.team()
    ? isAsked(state, "send_gmail", true)
    : `Only the person who connected ${address} can send this email.`;
  return `${why} ${viewer.noDeviceMark ? noDeviceMarkWords(machine) : yours}`;
}

/**
 * With a team, what a request says of people to `viewer`: who answered it; or, while it is open,
 * what they may do with it, and when that isn't to answer it, who could now, the owner first. An
 * open email, or card for the owner alone (`byOwner`), says it without a team too, as it isn't
 * everyone's to allow then either. To a device that is nobody's neither of those says who can, nor
 * any card about a connected account, as that may be the person holding it. `you.team` tells the two
 * apart: with no team a card waits for the one person on each of their devices.
 */
export function peopleOn(
  state: StateView,
  request: AgentRequest,
  viewer: Viewer,
  may: Rights,
): Pick<AgentRequest, "answeredBy" | "you" | "endsAccountsOf" | "canAnswer"> {
  const theirs = request.action?.mail !== undefined || request.byOwner === true;
  if (!state.team() && !(theirs && request.status === "open")) return {};
  if (request.status === "answered") {
    const answeredBy = shown(state, state.answeredBy(request.turnId, request.id), viewer);
    return answeredBy === undefined ? {} : { answeredBy };
  }
  if (request.status !== "open") return {};
  const you = { ...may.viewer(), ...(state.team() && { team: true as const }) };
  if (you.answer) {
    const ends =
      request.kind === "question" && !viewer.owner && chatUsesOwners(state, request.taskId);
    return { you, ...(ends && { endsAccountsOf: theOwner(state, viewer) }) };
  }
  if ((theirs || cardAsked(state, request) !== undefined) && !claimed(viewer)) return { you };
  const others = state
    .people()
    .filter((each) => each.id !== viewer.person && may.other(each.role, each.id))
    .map((each) => ({ name: each.name }));
  return { you, canAnswer: [...(may.owner() ? [theOwner(state, viewer)] : []), ...others] };
}
