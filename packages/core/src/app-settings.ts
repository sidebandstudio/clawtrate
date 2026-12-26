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

/**
 * What this device's clock shows, named among the settings a read gives: a bot goes by it for a time
 * the person means, wherever its engine runs.
 */
export const DEVICE_TIME = "device_time";

/** What is asked: every setting read, one set to what the bot gave, or put back while `was` stands. */
export type AppSettingAsk<Name extends string = string> =
  /** `of`: the chat the bot was asked in; or the bot or chat whose setting it is, by its id. */
  | { do: "read"; of?: string }
  | { do: "set"; setting: Name; value: string; of?: string }
  | { do: "put-back"; setting: Name; value: string; was: string; of?: string };

/** What the host is asked of the app's own update: to look for one, or to download it as well. */
export type AppUpdateAsk = { do: "check" } | { do: "download" };
export type AppUpdateAct = AppUpdateAsk["do"];
/** What there is of one. `failed`: Settings › Updates there says why. `busy`: it is looking already. */
export interface AppUpdateAnswer {
  state: "none" | "offered" | "downloading" | "ready" | "failed" | "busy";
  /** The version it is of, as Settings writes it; with `none`, the one that is running. */
  version?: string;
  /** This request began the download. */
  started?: true;
  /** With a download begun or ready: this Mac installs it by itself once idle, as the person set it. */
  byItself?: true;
}

/**
 * The key of a speech service, as the setting an app names when a bot may have its page offered
 * there (#5132). Nothing reads or sets it: only the person adds one, on that page.
 */
export const SPEECH_KEY = "speech_key";
/** What the host is asked: to offer the page of one service's key in the chat `of`. */
export type SpeechKeyAsk = { do: "open"; setting: typeof SPEECH_KEY; value: string; of: string };
/**
 * What came of the person's yes to a service on its page, and all a bot is ever told of a key.
 * `kept`: one kept before, which isn't tried again. After any but `refused`, Dictate uses it.
 */
export type SpeechKeyResult =
  | "works"
  | "refused"
  | "unchecked"
  | "no-credit"
  | "not-allowed"
  | "kept";
export interface SpeechKeyAnswer {
  /**
   * `in-use`: Dictate uses that service already, so no page was offered. `closed`: the person left
   * the page, and no key was taken there. `later`: they closed the line that shows the way to it.
   */
  result: SpeechKeyResult | "in-use" | "closed" | "later";
  /** Whether Show microphone is on: without it, Dictate isn't beside Send. */
  microphone: boolean;
}

/** A setting's value: as the app keeps it, to put it back, and as its control names it. */
export type AppSettingValue = { value: string; name: string };

export type AppSettingAnswer =
  /** `choices`: the names it has, for one whose names are the person's own. */
  | { settings: { setting: string; name: string; choices?: string[] }[] }
  /** What it was, and what it is now; the same where there was nothing to change. */
  | {
      set: {
        from: AppSettingValue;
        to: AppSettingValue;
        /** The Beta version that goes on running until a newer Stable one is out. */
        stays?: string;
      };
    }
  | { update: AppUpdateAnswer }
  | { key: SpeechKeyAnswer }
  /**
   * Nothing was changed, but for `no-answer`, where that isn't known. `changed`: `was` stands no
   * more. `busy`: a theme is being edited. `notifications-off`: nothing else of them can be set
   * while they are off here. `passed`: the end to put back is over. `not-here`: this copy of the app
   * doesn't show the setting now. `not-saved`: this device didn't keep it.
   */
  | {
      refused:
        | "not-allowed"
        | "not-found"
        | "changed"
        | "busy"
        | "notifications-off"
        | "passed"
        | "not-here"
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
