import { TURN_OVER } from "../briefs/commands.ts";
import {
  briefRunText,
  handedBrief,
  readMaterial,
  handPayload,
  NOT_A_BRIEF_RUN,
  type BriefMaterial,
} from "../briefs/state.ts";
import { usableTimeZone } from "../situation.ts";
import { askedFrom } from "./asked.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { BRIEF_KEPT, publishedBefore } from "./publish-brief.ts";
import { defineTool, refuse, runningTurn } from "./tool.ts";

/** Said to a bot that calls `start_brief` in a task another bot's call started. */
export const ASKED_HERE =
  "You can't start the owner's brief in a task another bot started. Answer the message you were sent.";

export const startBrief = defineTool({
  name: "start_brief",
  description:
    "Starts the person's brief in this turn, when they ask you for one: hands this turn the list " +
    "a brief may be written from (the bots' work since the last brief in this task, questions " +
    "waiting on the person, tasks that need them and routines due later today) and returns it, " +
    "with the rules a brief follows. Then write the brief from that list and publish it with " +
    "publish_brief, once. Calling it again only returns sources this turn can still read from " +
    "its first list.",
  input: {},
  run(_input, context) {
    const { botId, taskId, record } = context;
    // Never in a task another bot's call started, or any task under one: a brief gathers work from
    // bots open to this one, its asker's task among them, and only the message it sent travels.
    // A chain the record can't tell all of is never taken for one no bot asked.
    const above = record.view((state) => askedFrom(state, botId, taskId));
    if (above.asked.size > 0 || above.unknown) refuse(ASKED_HERE);
    // Held to the turn this call was made in: a call of a turn that has ended starts nothing.
    const turnId = runningTurn(context);
    if (context.turnId !== undefined && context.turnId !== turnId) refuse(TURN_OVER);
    if (publishedBefore(context, turnId)) return { text: BRIEF_KEPT, existed: true };
    const ids = { botId, taskId, turnId, asksChanges: context.asksChanges ?? false };
    // A turn keeps the first list it is handed: a brief routine's run its own, already handed.
    if (record.view((state) => state.briefHandoff(turnId)) === undefined) {
      // Its day in this computer's time zone, as the bot is told the time.
      const askedIn = usableTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
      const read = readMaterial(record, { ...ids, askedIn });
      if (read === undefined || !("value" in read)) return refuse(TURN_OVER);
      const material = read.value as BriefMaterial;
      context.turnReads?.readBrief(context, material);
      const result = context.commit("brief.hand", { ...handPayload(material, turnId), botId });
      if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    }
    // What the record holds now of what was handed: never more; nothing for a routine's run whose
    // routine an edit since made no brief's.
    const handed = handedBrief(record, ids);
    if (handed === undefined) return refuse(NOT_A_BRIEF_RUN);
    const text = briefRunText(handed, MAX_TOOL_RESULT_CHARS);
    if (text.length > MAX_TOOL_RESULT_CHARS) return refuse("The brief's list is too long.");
    return text;
  },
});
