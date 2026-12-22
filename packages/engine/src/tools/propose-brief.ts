import { z } from "zod";
import type { StateView } from "../types.ts";
import { askedIn, defineTool, madeBefore, nextAskId, refuse } from "./tool.ts";

const TOOL = "propose-brief";
const SHOWN =
  "The card is in this chat. Nothing is set up until the person turns it on there. End your " +
  "turn with at most one short sentence, without repeating the card.";
/** Told a retry of a card its earlier attempt showed, which the person may have cancelled since. */
const ALREADY = "You already showed this card in this chat.";
/** Told a retry when the person has confirmed its earlier attempt's card since. */
const CONFIRMED = "The person has already confirmed the card in this chat. Don't propose it again.";

export const proposeBrief = defineTool({
  name: "propose_brief",
  description:
    "Shows the person a card in this chat proposing their brief on a schedule, when they ask you " +
    "for a brief at set times, or for a new time for the brief this chat already has. Nothing is " +
    "scheduled: the person checks the card, changes what they like, and turns it on or cancels " +
    "it. Give the days, the time and the time zone. When this chat already has a brief routine, " +
    "the card proposes this as the change to it. Only the Clawtrate app on the person's computer " +
    "can turn one on; the iPhone app can't yet, so never ask them to confirm it on their phone. " +
    "Never use schedule_check_in for a brief.",
  input: {
    days: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .describe("The days it comes, 0 for Sunday to 6 for Saturday: [1, 2, 3, 4, 5] for weekdays."),
    time: z.string().describe("The time of day, 24-hour HH:MM, such as 08:00."),
    time_zone: z.string().describe("The person's IANA time zone, such as America/New_York."),
    phone_notification: z
      .boolean()
      .optional()
      .describe("Whether their phone is told too; leave it out unless they said."),
  },
  run(input, context) {
    const { botId, taskId, record } = context;
    const { days, time, time_zone: timeZone, phone_notification: phone } = input;
    // A turn that retries one stopped on a usage limit shows no second card for the same proposal.
    const same = [[...new Set(days)].sort(), time, timeZone, phone ?? null];
    const confirmed = (state: StateView, messageId: string): boolean => {
      const line = state.message(messageId)?.line;
      return line?.kind === "brief-proposed" && line.receipt != null;
    };
    // Only the chat's newest proposal is a card to press: one not confirmed is found only while the
    // newest says the same.
    const before = madeBefore(context, (state, earlier) => {
      const newest = state
        .messages(taskId)
        .findLast((message) => message.line?.kind === "brief-proposed")?.line;
      const open =
        newest?.kind === "brief-proposed" &&
        JSON.stringify([newest.days, newest.time, newest.timeZone, newest.phone]) ===
          JSON.stringify(same);
      // The command made the proposal's id, then its message's.
      return askedIn(state, TOOL, earlier, same)
        .made.map((made) => ({ id: made[1]! }))
        .filter(({ id }) => open || confirmed(state, id));
    });
    if (before !== undefined) {
      const done = record.view((state) => confirmed(state, before.id));
      return { text: done ? CONFIRMED : ALREADY, existed: true };
    }
    const result = context.commit(
      "brief.propose",
      { botId, taskId, days, time, timeZone, ...(phone === undefined ? {} : { phone }) },
      nextAskId(context, TOOL, same),
    );
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    return SHOWN;
  },
});
