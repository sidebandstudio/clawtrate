// A press that goes again after its connection ended (#8480): the app says the last sequence it had as
// the person pressed, and a choice made after that, anywhere else, stays.
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { BotRules } from "@clawtrate/agents";
import { headSequence, prunedThrough, toEvent } from "./log.ts";
import { unseenMessages } from "./tasks/new-messages.ts";
import type { Command, Decision, NewEvent, Payload, StateView } from "./types.ts";

export const CHANGED_ELSEWHERE =
  "This was changed elsewhere. Choose again if you still want yours.";

const each = (id: unknown, fields: Payload): Payload =>
  Object.fromEntries(Object.entries(fields).map(([name, value]) => [`${id}:${name}`, value]));

/** What an event sets, each thing under a name of its own, whichever event sets it. */
const SETS: Record<string, (payload: Payload, taskId: unknown) => Payload> = {
  "bot.set"({ botId, set, same = [] }) {
    const changed = Object.entries(set as Payload).filter(
      ([name]) => !(same as string[]).includes(name),
    );
    return each(botId, Object.fromEntries(changed));
  },
  "bot.subscribed": ({ botId, subscription }) => each(botId, { subscription }),
  "bot.relocated": ({ botId, worksOn }) => each(botId, { worksOn }),
  "bot.ruled": ({ botId, rules }) =>
    each(botId, { writeOnly: (rules as BotRules | null)?.writeOnly ?? null }),
  "bot.closed": ({ botId, closedTo }) => each(botId, { closedTo }),
  "bot.limited": ({ botId, runsADay }) => each(botId, { runsADay }),
  "bot.week-limited": ({ botId, weekLimit }) => each(botId, { weekLimit }),
  "checkin.changed"({ checkInId, fields, files }) {
    // Every run moves the next time, and every change has an id of its own.
    const { nextRunAt: _next, changeId: _change, ...set } = fields as Payload;
    return each(checkInId, { ...set, ...(files !== undefined && { files }) });
  },
  "task.titled": ({ title }, taskId) => each(taskId, { title }),
  "task.pinned": ({ pinned }, taskId) => each(taskId, { pinned }),
  "task.model.set": (payload, taskId) => each(taskId, payload),
  "task.archived": (_, taskId) => each(taskId, { settled: true }),
  "task.restored": (_, taskId) => each(taskId, { settled: false }),
  "person.role.changed": ({ personId, role }) => each(personId, { role }),
  "owner.named": ({ name }) => each("owner", { name }),
  "settings.changed": ({ resetFreeModels, ...set }) =>
    each("settings", { ...set, ...(resetFreeModels === true && { freeModels: false }) }),
  "app.renamed": ({ appId, ...look }) => each(appId, look),
  "app.pinned": ({ appId, pinned }) => each(appId, { pinned }),
  "app.access.changed": ({ appId, botId, level }) => each(appId, { [`for ${botId}`]: level }),
  "app.version.used": ({ appId, n }) => each(appId, { version: n }),
  "app.removed": ({ appId }) => each(appId, { removed: true }),
  "app.restored": ({ appId }) => each(appId, { removed: false }),
  "botTeam.removed": ({ teamId }) => each(teamId, { removed: true }),
  "botTeam.restored": ({ teamId }) => each(teamId, { removed: false }),
  "subscription.renamed": ({ subscriptionId, name }) => each(subscriptionId, { name }),
  "subscription.default.set": ({ agent, subscriptionId }) => each(agent, { start: subscriptionId }),
};

const setBy = (events: readonly Pick<NewEvent, "kind" | "payload">[]): Payload =>
  Object.assign(
    {},
    ...events.map((event) =>
      SETS[event.kind]?.(event.payload, (event as { taskId?: unknown }).taskId),
    ),
  );

/**
 * Whether anyone else set something `events` would set after `since`, and it isn't already as they
 * would have it. The app's own presses don't count: they go again in their order, so the last stays.
 * A sequence the record can't answer for counts as one with a change after it.
 */
function setSince(db: DatabaseSync, { id }: Command, since: number, events: NewEvent[]): boolean {
  const ours = Object.entries(setBy(events));
  if (ours.length === 0) return false;
  if (since < prunedThrough(db) || since > headSequence(db)) return true;
  const app = id.slice(0, id.lastIndexOf(":") + 1);
  const theirs = setBy(
    db
      .prepare(
        `SELECT * FROM events WHERE sequence > ?1 AND kind IN (SELECT value FROM json_each(?2))
           AND (?3 = '' OR substr(command_id, 1, length(?3)) <> ?3) ORDER BY sequence`,
      )
      .all(since, JSON.stringify(Object.keys(SETS)), app)
      .map(toEvent),
  );
  return ours.some(([name, value]) => name in theirs && !isDeepStrictEqual(theirs[name], value));
}

/** `decided`, for a press sent again with `since`: refused once a newer choice, or word, is there. */
export function heldToSince(
  db: DatabaseSync,
  state: StateView,
  command: Command,
  decided: Decision,
): Decision {
  const { since, kind, payload } = command;
  if (since === undefined || "refused" in decided || decided.events.length === 0) return decided;
  if (setSince(db, command, since, decided.events)) return { refused: CHANGED_ELSEWHERE };
  if (kind !== "task.archive") return decided;
  const where = { taskId: String(payload.taskId) };
  return unseenMessages(state, { ...command, payload: { seen: since } }, where) ?? decided;
}
