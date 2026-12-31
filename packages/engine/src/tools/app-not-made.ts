// What is said when a bot's app can't be made or changed. The bot reads the whole refusal, with what
// to do next. The person reads only what went wrong, on the call's row (`ToolRefusal.forPerson`):
// the engine records those words as the row's, and what the bot was told for its Raw view (#6966).
import { APP_UNPUBLISHED } from "@clawtrate/core";
import {
  APP_ICON_BAD,
  APP_NOTE_BAD,
  APP_SOURCE_BAD,
  APP_TINT_BAD,
  APP_UNNAMED,
} from "../apps/apps.ts";
import { ToolRefusal } from "./tool.ts";

/** What went wrong, in words for the person. */
export const APP_WRONG = {
  look: "Clawtrate tried the app first and found something for the bot to put right.",
  code: "The app's code has a mistake for the bot to put right.",
  size: "The app's code is empty or too long.",
  edit: "The bot's change doesn't match the app's code.",
  fields: "What the app keeps isn't set up right. That is for the bot to put right.",
  sample: "The example entries the bot tried the app with don't fit it.",
  given: "The bot left out something the app needs, or gave something that doesn't fit.",
  changed: "The app changed while the bot worked on it, so the bot's change wasn't used.",
  google:
    "This app may hold something read from a Google account, and this bot runs on a model that can't use one.",
} as const;

/** What the record refuses in words for the bot. Its other refusals are for both. */
const RECORDS = new Map<string, keyof typeof APP_WRONG>([
  [APP_UNNAMED, "given"],
  [APP_ICON_BAD, "given"],
  [APP_TINT_BAD, "given"],
  [APP_NOTE_BAD, "given"],
  [APP_SOURCE_BAD, "size"],
]);

/** Refuses a call for an app: the bot reads `told`, the person what went wrong. */
export const refuseApp = (told: string, wrong = RECORDS.get(told)): never => {
  throw new ToolRefusal(told, wrong && { forPerson: APP_WRONG[wrong] });
};

/** A refused change of an app: its row also says that nothing happened to the app. */
export function unchanged(error: unknown): never {
  if (!(error instanceof ToolRefusal) || error.forPerson === undefined) throw error;
  if (error.forPerson === APP_WRONG.changed || error.forPerson === APP_UNPUBLISHED.revise_app)
    throw error;
  const forPerson = `${error.forPerson} The app stays as it was.`;
  throw new ToolRefusal(error.message, { cause: error, forPerson });
}

// What a bot is told after the browser's reason (#6955). The person sees the effect on the app.
const NEXT = "Try once more. If it fails again, tell the person that the app couldn't be made.";
export const APP_NOT_MADE = {
  told: `There is no app yet. ${NEXT}`,
  forPerson: APP_UNPUBLISHED.make_app,
};
export const APP_NOT_CHANGED = {
  told: `The app stays as it was. ${NEXT}`,
  forPerson: APP_UNPUBLISHED.revise_app,
};
