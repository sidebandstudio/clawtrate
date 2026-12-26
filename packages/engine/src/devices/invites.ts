// Bringing people onto a shared engine: who may invite whom, what a code made for a person carries,
// and the list of the people here. An invite is a pairing code for one person and one role, good
// once and for five minutes, and lives in memory with the other codes; the person is written down
// when it is used, together with their device (`person.join`).
import type { Payload, StateView } from "../types.ts";
import type { PeopleList, PersonListed } from "../wire/frames.ts";
import type { Caller, Devices } from "./devices.ts";
import { NAME_TAKEN, nameFor, sameName } from "./people.ts";
import { OWNER_DOES, type Role, type Standing } from "./roles.ts";

export const ROLES: readonly Role[] = ["owner", "manager", "member"];
const NO_ROLE = "Choose what they can do.";
const MEMBERS_ONLY = "A Manager can invite Members only.";
export const NO_PERSON = "That person isn't here any more.";
/** Why a Member gets no code for another device of theirs. */
export const OWNER_ADDS = "An Owner can add another device for you.";
const NO_INVITE = "That code isn't open any more.";

/** What a code made for a person of the engine says of them. */
export interface PersonCode {
  personId: string;
  /** For someone new, who they will be; none on a code for another device of someone here. */
  joins?: { name: string; role: Role };
  /** Who made it: a person of the engine, or null for the original owner. */
  by: string | null;
}

/** Whom someone may invite: with no team yet, only the original owner anyone. */
export const mayInvite = (standing: Standing | undefined, owners: boolean): readonly Role[] =>
  owners || standing === "original" || standing === "owner"
    ? ROLES
    : standing === "manager"
      ? ["member"]
      : [];

type Asked = Pick<Caller, "deviceId" | "owner" | "role">;
/** Who asks, as an invite keeps it. */
const askerOf = (devices: Devices, { deviceId }: Asked): string | null =>
  deviceId === undefined ? null : devices.person(deviceId);

/** What `person.invite` makes a code for, or why not. */
export function inviteFrom(
  state: StateView,
  devices: Devices,
  { name, role }: Payload,
  caller: Asked,
  personId: string,
): PersonCode | { refused: string } {
  const allowed = mayInvite(caller.role, caller.owner === true);
  if (allowed.length === 0) return { refused: OWNER_DOES };
  const wanted = ROLES.find((each) => each === role);
  if (wanted === undefined) return { refused: NO_ROLE };
  if (!allowed.includes(wanted)) return { refused: MEMBERS_ONLY };
  const named = nameFor(state, name, personId);
  if ("refused" in named) return named;
  // Whoever has an open invite holds their name too.
  if (devices.invites().some(({ joins }) => joins && sameName(joins.name, named.name)))
    return { refused: NAME_TAKEN };
  return { personId, joins: { name: named.name, role: wanted }, by: askerOf(devices, caller) };
}

/** Whether someone adds a device for a person: an Owner for anyone, a Manager for themselves. */
const addsDevice = (caller: Asked, asker: string | null, personId: string): boolean =>
  mayInvite(caller.role, caller.owner === true).length === ROLES.length ||
  (caller.role === "manager" && asker === personId);

/** What `person.device.code` makes a code for: another device of someone here, whose role stays. */
export function deviceFor(
  state: StateView,
  devices: Devices,
  { personId }: Payload,
  caller: Asked,
): PersonCode | { refused: string } {
  const by = askerOf(devices, caller);
  if (caller.role === "member" && by !== null && by === personId) return { refused: OWNER_ADDS };
  if (mayInvite(caller.role, caller.owner === true).length === 0) return { refused: OWNER_DOES };
  const person = typeof personId === "string" ? state.person(personId) : undefined;
  if (person === undefined || person.removed) return { refused: NO_PERSON };
  if (!addsDevice(caller, by, personId as string)) return { refused: OWNER_DOES };
  return { personId: personId as string, by };
}

/** Takes back an open invite, or a code for a device of someone's: a Manager only their own. */
export function cancelInvite(
  devices: Devices,
  { codeId }: Payload,
  caller: Asked,
): { value: null } | { refused: string } {
  const allowed = mayInvite(caller.role, caller.owner === true);
  if (allowed.length === 0) return { refused: OWNER_DOES };
  const invite = devices.invites().find((each) => each.codeId === codeId);
  if (invite === undefined) return { refused: NO_INVITE };
  if (allowed.length < ROLES.length && invite.by !== askerOf(devices, caller))
    return { refused: OWNER_DOES };
  devices.dropInvites((each) => each.codeId === invite.codeId);
  return { value: null };
}

/**
 * The people here with their devices, the original owner first, and the invites still open, as the
 * one who asks may know and change them. A Manager sees only the invites they made.
 */
export function peopleList(
  state: StateView,
  devices: Devices,
  caller: Asked,
): { value: PeopleList } | { refused: string } {
  const invites = mayInvite(caller.role, caller.owner === true);
  if (invites.length === 0) return { refused: OWNER_DOES };
  const all = invites.length === ROLES.length;
  const me = askerOf(devices, caller);
  const name = state.ownerName();
  const owner: PersonListed = {
    ...(name !== undefined && { name }),
    owner: true,
    role: "owner",
    ...(caller.owner === true && { you: true as const, addsDevice: true as const }),
    devices: devices.ownedBy(null),
  };
  const others = state.people().map((person): PersonListed => ({
    ...person,
    ...(person.id === me && { you: true as const }),
    ...(addsDevice(caller, me, person.id) && { addsDevice: true as const }),
    devices: devices.ownedBy(person.id),
  }));
  const open = devices
    .invites()
    .filter(({ by }) => all || by === me)
    .map(({ codeId, expiresAt, joins, personId, by }) => ({
      codeId,
      expiresAt,
      personId,
      ...joins,
      ...(by === me && { mine: true as const }),
    }));
  const unmarked = caller.owner === true ? devices.unmarked(state.teamSince()) : 0;
  return {
    value: {
      people: [owner, ...others],
      invites: open,
      may: { invites, change: all },
      ...(unmarked > 0 && { unmarked }),
    },
  };
}
