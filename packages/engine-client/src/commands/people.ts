// Settings › People: who uses the engine, what each may do, and the routines that are nobody's. The
// engine decides who may ask for any of it, and its own words come through for a refusal. A code for
// a person lets a device in, so the desktop host makes it (`personCode`), never a window's session.
import {
  PERSON_ROLES,
  type PeopleRead,
  type Person,
  type PersonChange,
  type PersonInvite,
  type PersonRole,
  type UnclaimedRoutine,
} from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { scheduleOf } from "../schedule.ts";
import type { CheckIn, Cursor, Page } from "./routines.ts";

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const roleOf = (value: unknown): PersonRole | undefined =>
  PERSON_ROLES.find((role) => role === value);
const listOf = <T>(value: unknown, as: (each: Fields) => T | null): T[] =>
  Array.isArray(value)
    ? value.map((each) => as(fieldsOf(each))).filter((each): each is T => each !== null)
    : [];

/** Someone as the list gives them; null for one whose role this app doesn't know. */
function personOf({ id, name, owner, role, you, devices, addsDevice }: Fields): Person | null {
  const known = roleOf(role);
  if (known === undefined || (owner !== true && !(isText(id) && isText(name)))) return null;
  return {
    ...(owner === true ? { owner } : { id: id as string }),
    ...(isText(name) && { name }),
    role: known,
    ...(you === true && { you }),
    ...(addsDevice === true && { addsDevice }),
    devices: listOf(devices, (device) =>
      isText(device.id) && isText(device.name) ? { id: device.id, name: device.name } : null,
    ),
  };
}

function inviteOf({ codeId, expiresAt, personId, name, role, mine }: Fields): PersonInvite | null {
  if (!isText(codeId) || !isText(personId) || typeof expiresAt !== "number") return null;
  const known = roleOf(role);
  return {
    codeId,
    expiresAt,
    personId,
    ...(isText(name) && known !== undefined && { name, role: known }),
    ...(mine === true && { mine }),
  };
}

function readOf(value: unknown): PeopleRead {
  const { people, invites, may, unmarked } = fieldsOf(value);
  const known = listOf(people, personOf);
  if (known.length === 0) return { kind: "failed" };
  const { invites: whom, change } = fieldsOf(may);
  return {
    kind: "listed",
    people: known,
    invites: listOf(invites, inviteOf),
    may: {
      invites: PERSON_ROLES.filter((role) => Array.isArray(whom) && whom.includes(role)),
      change: change === true,
    },
    ...(typeof unmarked === "number" && unmarked > 0 && { unmarked }),
  };
}

/** What became of a change, once it was answered. */
const changed = (answer: Promise<unknown>): Promise<PersonChange> =>
  answer.then(
    () => ({ kind: "done" }),
    (error: unknown) =>
      error instanceof EngineRefusal
        ? { kind: "refused", reason: error.reason }
        : { kind: "failed" },
  );

/** To the original owner alone the engine says which routines aren't known to be theirs. */
async function unclaimed(client: EngineClient): Promise<UnclaimedRoutine[]> {
  const found: UnclaimedRoutine[] = [];
  let after: Cursor | null = null;
  do {
    const page = (await client.read("checkins.list", {
      limit: 200,
      ...(after === null ? {} : { after }),
    })) as Page<"checkIns", CheckIn & { nobodys?: true; mark?: string }>;
    for (const { id, botId, name, schedule, nobodys, mark, pausedReason } of page.checkIns)
      if (nobodys === true && isText(mark) && pausedReason !== "bot-removed")
        found.push({ id, botId, name, schedule: scheduleOf(schedule), mark });
    after = page.next;
  } while (after !== null);
  return found;
}

export const PEOPLE_COMMANDS = {
  async listPeople(_command, { client }) {
    return client.read("people.list", {}).then(readOf, () => ({ kind: "failed" }));
  },
  async cancelPersonCode({ codeId }, { client }) {
    return changed(client.call("person.invite.cancel", { codeId }));
  },
  async setPersonRole({ personId, role }, { client }) {
    return changed(client.command("person.role.set", { personId, role }));
  },
  async removePerson({ personId }, { client }) {
    return changed(client.command("person.remove", { personId }));
  },
  async setOwnerName({ name }, { client }) {
    return changed(client.command("owner.name.set", { name }));
  },
  async listUnclaimedRoutines(_command, { client }) {
    return unclaimed(client).then(
      (routines) => ({ kind: "listed", routines }),
      () => ({ kind: "failed" }),
    );
  },
  async claimRoutine({ routineId, mark }, { client }) {
    return changed(client.command("checkin.claim", { checkInId: routineId, mark }));
  },
} satisfies Handlers;
