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
    art: "city",
    title: "Reading roundup",
    caption: "This week's best writing on your work.",
    text: "Find this week's best writing on what I'm working on. List five pieces, with a line on why each is worth reading.",
    when: "weekly",
    time: "17:00",
    days: [3],
  },
  {
    art: "sea",
    title: "Weekly tidy-up",
    caption: "Your bot cleans up its memory and skills.",
    text: "Tidy up your memory and skills in this turn. Merge memories that say the same thing into one. Forget the ones that are stale or no longer true; forgetting keeps them in your archive. Then tighten your skills: cut steps that repeat or are out of date. Tell me what you changed.",
    when: "weekly",
    time: "18:00",
    days: [0],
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
