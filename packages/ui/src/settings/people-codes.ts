// The codes this window made for people, while each is still good: Settings › People shows an open
// one again, and says who joined with it once the engine's list has them. In memory alone, as the
// engine keeps a code, and never in the state every window is sent.
import type { PeopleRead, Person, PersonCode, PersonInvite, PersonRole } from "@clawtrate/core";

export type MadeCode = Extract<PersonCode, { kind: "made" }>;
/** An open code and whom it is for. */
export type OpenCode = {
  codeId: string;
  personId: string;
  expiresAt: number;
  /** Whom it is for, by name: someone new with their role, or someone here with those they have. */
  name: string;
  joins?: PersonRole;
  /** The devices that person had as it was made. */
  had: readonly string[];
  /** When it was known to be open, as `step` counts. */
  since: number;
  /** The code itself, which only the window that made it has. */
  made?: MadeCode;
};
export type HeldCode = OpenCode & { made: MadeCode };
/** The engine's list, and when it was asked for, as `step` counts. */
export type ListRead = { read: PeopleRead; asked: number };

let steps = 0;
/** The next step: which of a code and a list came first. */
export const step = () => ++steps;

const held = new Map<string, HeldCode[]>();
/** The codes this window saw the end of, which a list read before that still has. */
const ended = new Map<string, Set<string>>();

export const heldCodes = (engine: string): readonly HeldCode[] => held.get(engine) ?? [];

/** Keeps a code, in place of any before it for the same person or name. */
export function holdCode(engine: string, made: HeldCode): void {
  const same = ({ personId, name, joins }: HeldCode) =>
    personId === made.personId || (joins !== undefined && name === made.name);
  held.set(engine, [...heldCodes(engine).filter((each) => !same(each)), made]);
}

export function dropCode(engine: string, { codeId }: OpenCode): void {
  ended.set(engine, (ended.get(engine) ?? new Set()).add(codeId));
  held.set(
    engine,
    heldCodes(engine).filter((each) => each.codeId !== codeId),
  );
}

/** The codes the list has open that the one who asks made, but for those that ended since. */
export const ownInvites = (engine: string, read: PeopleRead | undefined): PersonInvite[] =>
  read?.kind === "listed"
    ? read.invites.filter(({ mine, codeId }) => mine === true && !ended.get(engine)?.has(codeId))
    : [];

/** The engine ended the code, or it was used: a list asked for after it was made is without it. */
export const isOver = (list: ListRead | null, { codeId, since }: OpenCode): boolean =>
  list?.read.kind === "listed" &&
  list.asked > since &&
  !list.read.invites.some((each) => each.codeId === codeId);

/** Who joined with a code, and on which device, once the engine's list says so; null before. */
export function joinedWith(
  read: PeopleRead | undefined,
  { personId, joins, had }: OpenCode,
): { person: Person; device: string | undefined } | null {
  if (read?.kind !== "listed") return null;
  const person = read.people.find(({ id }) => id === personId);
  const device = person?.devices.find(({ id }) => !had.includes(id));
  return person !== undefined && (joins !== undefined || device !== undefined)
    ? { person, device: device?.name }
    : null;
}
