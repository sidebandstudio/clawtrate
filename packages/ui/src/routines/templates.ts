// The routines a person can start from: each fills the editor's form, which they change and save
// themselves. Nothing is made until they press Create.

import type { Routine } from "@clawtrate/core";
import { newDraft, type Draft, type WhenKind } from "./draft.ts";

export type RoutineTemplate = {
  /** Its picture: a sunrise, a city at dusk, or a calm sea. */
  art: "dawn" | "city" | "sea";
  title: string;
  /** One short line under its title. */
  caption: string;
  text: string;
  when: WhenKind;
  /** "08:00". */
  time: string;
  /** Cron weekdays, 0 for Sunday. */
  days: number[];
};

export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  {
    art: "dawn",
    title: "Morning briefing",
    caption: "A plan for the day ahead.",
    text: "Read today’s calendar and my open tasks. List the next meeting, any deadlines and the three things I should make time for.",
    when: "weekdays",
    time: "08:00",
    days: [1],
  },
  {
    art: "city",
    title: "Reading roundup",
    caption: "Highlights from saved articles.",
    text: "Review the articles I saved this week. Give me three key ideas, one open question and a link to each source.",
    when: "weekly",
    time: "17:00",
    days: [3],
  },
  {
    art: "sea",
    title: "Weekly review",
    caption: "What changed and what’s next.",
    text: "Summarize the work I finished this week. Call out anything blocked and suggest three priorities for Monday.",
    when: "weekly",
    time: "16:30",
    days: [5],
  },
];

/** A new routine's draft for `botId`, filled from the template; its zone is the bot's usual one. */
export function templateDraft(
  template: RoutineTemplate,
  botId: string,
  routines: Routine[],
  now: number,
  complete = true,
): Draft {
  const { title, text, when, time, days } = template;
  return { ...newDraft(botId, routines, now, complete), name: title, text, when, time, days };
}
