// Settings › People on the engine in use: who uses its bots, the codes open for more of them, and
// what the person who asks may change. Only the engine knows any of it: `ClawtrateState.people`
// says when to read it again, and is there only while this device may read it at all.
import type { PhoneWifiCode } from "./phone-wifi.ts";
import type { RoutineSchedule } from "./routines.ts";

export const PERSON_ROLES = ["owner", "manager", "member"] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

/** Someone who uses the engine: its original owner has no `id`, and no name until they gave one. */
export type Person = {
  id?: string;
  name?: string;
  /** The original owner, whose role never changes. */
  owner?: true;
  role: PersonRole;
  /** The person who asks. */
  you?: true;
  /** The person who asks may make a code for another device of theirs. */
  addsDevice?: true;
  devices: { id: string; name: string }[];
};

/** A code still open, for someone new (`name` and `role`) or for another device of someone here. */
export type PersonInvite = {
  codeId: string;
  expiresAt: number;
  /** Someone new is in the list by this id once they joined. */
  personId: string;
  name?: string;
  role?: PersonRole;
  /** Made by the person who asks. */
  mine?: true;
};

export type PeopleRead =
  | {
      kind: "listed";
      /** The original owner first. */
      people: Person[];
      invites: PersonInvite[];
      /** Whom the person who asks may invite, and whether they change the people here. */
      may: { invites: PersonRole[]; change: boolean };
      /** To the original owner: how many devices from before anyone joined aren't marked theirs. */
      unmarked?: number;
    }
  | { kind: "failed" };

/** What a change came to: the engine's own words for a refusal, else failed. */
export type PersonChange =
  | { kind: "done" }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };

/** Whom a code is for: someone new, or another device of someone here. */
export type CodeFor = { name: string; role: PersonRole } | { personId: string };

/** A code for a person, as a link, and where it works; or why there is none. */
export type PersonCode =
  | {
      kind: "made";
      link: string;
      expiresAtMs: number;
      codeId: string;
      personId: string;
      /** The address it leads to; none for one that works on the engine's own network. */
      host?: string;
    }
  | Exclude<PhoneWifiCode, { kind: "made" }>
  /** The engine has no address another device could use. */
  | { kind: "no-way-in" }
  | { kind: "refused"; reason: string };

/** A routine that isn't known to be the owner's, so it runs without their connected accounts. */
export type UnclaimedRoutine = {
  id: string;
  botId: string;
  name: string;
  schedule: RoutineSchedule;
  /** The engine's mark of the routine as it was read: it is taken only while it is still that. */
  mark: string;
};
export type UnclaimedRoutines =
  | { kind: "listed"; routines: UnclaimedRoutine[] }
  | { kind: "failed" };

/** The longest name the field takes. */
export const MAX_PERSON_NAME_CHARS = 40;
