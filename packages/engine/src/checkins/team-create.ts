// A person may schedule plain text directly in a bot team's chat. A review never grants access.
import { isDeepStrictEqual } from "node:util";
import { hashText } from "../bots/files.ts";
import { writesIn } from "../devices/writes.ts";
import type { From } from "../turns/speaker.ts";
import type { Command, Payload, StateView } from "../types.ts";
import { isOffered, MAX_MESSAGE_COMMAND_ID_CHARS } from "../wire/frames.ts";
import { teamChatRefusal } from "./team-target.ts";

const REVIEW = "Check the team and its chat again before scheduling this message.";

// The original owner has no person row. Their local account id may not even exist yet.
const viewer = (from: From | undefined) =>
  from?.owner ? ["owner"] : from?.person ? ["person", from.person] : ["device", from?.device];

export function reviewTeam(
  state: StateView,
  selection: Payload,
  from: From | undefined,
): { value: { guard: string } } | { refused: string } {
  const { taskId, botId, teamId, teamRevision } = selection;
  if (
    Object.keys(selection).length !== 4 ||
    typeof taskId !== "string" ||
    typeof botId !== "string" ||
    typeof teamId !== "string" ||
    typeof teamRevision !== "number" ||
    !Number.isSafeInteger(teamRevision) ||
    teamRevision < 1 ||
    !from ||
    (!from.owner && !from.person && !from.device) ||
    (from.allowed !== "manage" && from.allowed !== "owner") ||
    !writesIn(state, from, taskId)
  )
    return { refused: REVIEW };
  if (from.person !== undefined) {
    const person = state.person(from.person);
    if (!person || person.removed || person.role === "member") return { refused: REVIEW };
  }
  const task = state.task(taskId);
  if (
    !task ||
    task.id !== taskId ||
    task.startedBy !== null ||
    task.botId !== botId ||
    !isOffered(state.bot(botId)?.agent) ||
    state.teamChatRevision(taskId, teamId) !== teamRevision
  )
    return { refused: REVIEW };
  const destination = state.teamDestination(taskId);
  if (!destination || teamChatRefusal(state, taskId)) return { refused: REVIEW };
  const guard = hashText(
    JSON.stringify([
      state.engineId,
      viewer(from),
      taskId,
      botId,
      teamId,
      teamRevision,
      destination,
    ]),
  );
  return { value: { guard } };
}

/** Refuse anything the normal field parser would discard or change. */
export function verifyTeamCreate(
  state: StateView,
  command: Command,
  fields: Payload,
): string | undefined {
  const { name, text, schedule, target, guard, ...selection } = command.payload;
  if (
    !command.id ||
    command.id.length > MAX_MESSAGE_COMMAND_ID_CHARS ||
    !command.id.isWellFormed() ||
    command.id.includes("\0") ||
    target !== "one-task" ||
    typeof name !== "string" ||
    !name.isWellFormed() ||
    typeof text !== "string" ||
    !text.isWellFormed() ||
    !isDeepStrictEqual({ name, text, schedule, target }, fields)
  )
    return "Check the routine's name, message and schedule.";
  const checked = reviewTeam(state, selection, command.from);
  if ("refused" in checked || checked.value.guard !== guard) return REVIEW;
}

/** A lost reply can be retried, but a different message or review must never inherit its success. */
export function teamCreateHash({ kind, from, payload }: Command): string {
  const sorted = (value: Payload) =>
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]);
  const { schedule, ...rest } = payload;
  const when =
    schedule && typeof schedule === "object" && !Array.isArray(schedule)
      ? Object.fromEntries(sorted(schedule as Payload))
      : schedule;
  return hashText(JSON.stringify([kind, viewer(from), sorted(rest), when]));
}
