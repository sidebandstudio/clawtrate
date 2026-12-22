import { z } from "zod";
import { defineTool, refuse } from "./tool.ts";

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
    const { botId, taskId } = context;
    const result = context.commit("brief.propose", {
      botId,
      taskId,
      days: input.days,
      time: input.time,
      timeZone: input.time_zone,
      ...(input.phone_notification === undefined ? {} : { phone: input.phone_notification }),
    });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    return (
      "The card is in this chat. Nothing is set up until the person turns it on there. End your " +
      "turn with at most one short sentence, without repeating the card."
    );
  },
});
