// The settings Clawtrate keeps on the device it runs on, as a bot the person asked from that device
// changes them (#3873). The host takes the engine's request, holds it to its own list, and hands
// one of the page's own settings to the page, which makes the change its control makes.

/** The settings the page keeps itself: the appearance and what the chat shows. */
export const PAGE_SETTINGS = [
  "appearance",
  "theme",
  "your_messages",
  "sidebar_pictures",
  "show_commands",
  "show_thinking",
] as const;
export type PageSetting = (typeof PAGE_SETTINGS)[number];

/** What is asked: every setting read, one set to what the bot gave, or put back while `was` stands. */
export type AppSettingAsk<Name extends string = string> =
  | { do: "read" }
  | { do: "set"; setting: Name; value: string }
  | { do: "put-back"; setting: Name; value: string; was: string };

/** A setting's value: as the app keeps it, to put it back, and as its control names it. */
export type AppSettingValue = { value: string; name: string };

export type AppSettingAnswer =
  /** `choices`: the names it has, for one whose names are the person's own. */
  | { settings: { setting: string; name: string; choices?: string[] }[] }
  /** What it was, and what it is now; the same where there was nothing to change. */
  | { set: { from: AppSettingValue; to: AppSettingValue } }
  /**
   * Nothing was changed, but for `no-answer`, where that isn't known. `changed`: `was` stands no
   * more. `busy`: a theme is being edited. `not-saved`: this device didn't keep it.
   */
  | {
      refused:
        | "not-allowed"
        | "not-found"
        | "changed"
        | "busy"
        | "not-saved"
        | "no-window"
        | "no-answer";
      choices?: string[];
    };

/**
 * One setting's read, write and put-back, the same way for each: `set` answers false where this
 * device didn't keep it. A value put back already is an Undo that is done.
 */
export async function changeAppSetting(
  now: () => AppSettingValue,
  set: (value: string) => boolean | Promise<boolean>,
  value: string,
  was?: string,
): Promise<AppSettingAnswer> {
  const from = now();
  if (from.value === value) return { set: { from, to: from } };
  if (was !== undefined && from.value !== was) return { refused: "changed" };
  if (!(await set(value))) return { refused: "not-saved" };
  return { set: { from, to: now() } };
}
