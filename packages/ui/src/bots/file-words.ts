// The words of Export <Bot> and Import a bot (docs/design/bots.md section 26, F-049, F-265): what
// the file will hold and never holds, how a save ended as the host reported it, why a file is
// refused, and the review of what Add Bot will create. Every sentence a person reads is here.

import {
  megabytes,
  shownExactly,
  type BotExportRead,
  type BotFile,
  type BotFileGiven,
  type ConnectionState,
  type ExportFile,
  type GatewayAccount,
  type ImportModelCheck,
  type PictureLost,
  type SaveResult,
} from "@clawtrate/core";
import { otherInside } from "../computer-title.ts";
import { accountName, type CopyOffer } from "./copy-words.ts";
import { EFFORT_LABEL, ENGINE_AGENT_NAMES } from "./words.ts";
import { agentWord } from "./works-on-words.ts";

export const EXPORT_INTRO =
  "A Clawtrate file: this app's own JSON format, for another Clawtrate to read. The gateway doesn't know it.";
export const HOLDS_HEADING = "The file will hold exactly this";
/** The Job row when the file holds none: the bot has none, or its Personality is longer than one. */
export function jobLeftOut(read: Pick<BotExportRead, "defaultModel" | "files">, chosen: boolean) {
  const personality = read.files["SOUL.md"];
  // On a gateway the job is in another file.
  const none =
    read.defaultModel === undefined ||
    personality.state === "missing" ||
    (personality.state === "present" && personality.text.trim() === "");
  if (none) return "None";
  if (personality.state !== "present") return "Not included.";
  return chosen ? "Included with Personality." : "Not included. Tick Personality to include it.";
}
export const CHOOSE_HEADING = "Instructions, if you choose them";
export const EXPORT_WARNING =
  "The file leaves out accounts and sign-ins. Check the text for private details, passwords, keys or file paths before saving.";
export const NEVER_HEADING = "Never in a Clawtrate file";
export const NEVER_LINES = [
  "Tool permissions and skills",
  "Memory, notes and what the bot knows about you",
  "Tasks and their messages",
  "Routines",
  "Approvals and rules",
  "Which messages go to the bot",
  "Other files in the bot's folder",
];
export const CHANGED_SINCE =
  "The bot changed on the gateway since this was read. Review the new values before saving.";
/** On the engine, Export's intro and its changed line: no gateway is named. */
export const ENGINE_EXPORT_INTRO =
  "A Clawtrate file: this app's own format, for another Clawtrate to read.";
export const engineChangedSince = (bot: string) =>
  `${bot} changed since this was read. Review the new values before saving.`;
export const WAITING_SAVE = "Waiting for the save dialog…";

/** Why a bot's picture isn't in its file, or isn't taken from one. */
const PICTURE_LOST: Record<PictureLost, string> = {
  unread: "Its picture can't be read",
  "too-large": "Its picture is too large",
};
const pictureNotInFile = (why: PictureLost) => `${PICTURE_LOST[why]}, so it isn't in the file.`;

/** The facts Export shows, as they will be written. */
export function exportFacts(
  read: BotExportRead,
  accounts: GatewayAccount[],
  picture: { type: string; width: number; height: number } | null,
): Array<[string, string]> {
  const kinds: Record<string, string> = {
    "image/png": "PNG",
    "image/jpeg": "JPEG",
    "image/webp": "WebP",
    "image/gif": "GIF",
  };
  return [
    ["Name", read.name],
    ["Label", read.label ?? "None"],
    [
      "Picture",
      read.picture === null
        ? "None"
        : read.picture.kind === "outside"
          ? "Left out: it's an outside address"
          : read.picture.kind === "unfit"
            ? pictureNotInFile(read.picture.tooLarge ? "too-large" : "unread")
            : picture
              ? `${kinds[picture.type] ?? "Picture"}, ${picture.width} by ${picture.height}`
              : pictureNotInFile("unread"),
    ],
    [
      "Model",
      read.model === null
        ? read.defaultModel === undefined
          ? "None: the gateway's default"
          : "The other computer chooses a ready agent and its default model."
        : read.account
          ? `${read.model} · its account, ${accountName(read.account, accounts)}, left out`
          : read.model,
    ],
    [EFFORT_LABEL, read.effort ?? "None"],
  ];
}

/** A file's line under its box. */
/** What a person calls each instruction file. */
export const INSTRUCTION_NAMES = {
  "AGENTS.md": "How it works",
  "SOUL.md": "Personality",
} as const satisfies Record<InstructionName, string>;
export type InstructionName = "AGENTS.md" | "SOUL.md";
/** What a person calls each of a bot's two memory files, as its Memory page does. */
export const knowsHeading = (name: string) => `What ${name} knows about you`;
export const remembersHeading = (name: string) => `What ${name} remembers`;
/** Behind the "i", or one level down: the file that holds it, by its name, on purpose. */
export const instructionFileLine = (name: string) => `Kept in the bot's workspace as ${name}.`;
export const SHOW = "Show";
export const HIDE = "Hide";

export function exportFileLine(name: InstructionName, file: ExportFile, engine = false): string {
  const what = INSTRUCTION_NAMES[name];
  switch (file.state) {
    case "present":
      return `${what} · ${file.lines === 1 ? "1 line" : `${file.lines} lines`}`;
    case "unshown":
      return `${what} · too large to show in this window`;
    case "too-large":
      return `${what} · larger than a Clawtrate file holds`;
    case "missing":
      return `${what} · ${engine ? "none" : "not on the gateway"}`;
  }
}

/** The values the file is made of, as shown: a change in any of them is a change to review. */
export const shownBytesKey = (
  read: BotExportRead,
  chosen: string[],
  given: readonly BotFileGiven[] = [],
) =>
  JSON.stringify([
    given,
    read.name,
    read.label,
    read.picture?.kind === "inline" ? read.picture.url : null,
    read.model,
    read.effort,
    read.job,
    chosen.map((name) => {
      const file = read.files[name as keyof typeof read.files];
      return file.state === "present" ? file.text : null;
    }),
  ]);

/** "820 bytes", "14 KB", "2.1 MB". */
export const sizeWords = (bytes: number): string =>
  bytes < 1000
    ? `${bytes} bytes`
    : bytes < 1_000_000
      ? `${Math.round(bytes / 1000)} KB`
      : megabytes(bytes);

export type SaveView = { title: string; line: string | null; done: boolean };

/** How Export file… ended, as the host reported it; only `saved` names a file. */
export function saveView(result: SaveResult | "download", size: number): SaveView {
  const shown = sizeWords(size);
  if (result === "download")
    return {
      title: "Download requested",
      line: "Your browser decides where the file goes and whether it keeps it.",
      done: true,
    };
  if (result.status === "saved")
    return { title: `Saved ${result.name}, ${shown}`, line: null, done: true };
  if (result.status === "cancelled")
    return {
      title: "Not saved",
      line: "You closed the save dialog. Nothing was written.",
      done: false,
    };
  const message = result.message.replace(/\.$/, "");
  switch (result.target) {
    case "unchanged":
      return {
        title: "Couldn't save",
        line: `${message}. The selected file still contains its previous bytes.`,
        done: false,
      };
    case "absent":
      return {
        title: "Couldn't save",
        line: `${message}. The selected file isn't there.`,
        done: false,
      };
    case "saved-anyway":
      return {
        title: `Export saved, ${shown}`,
        line: "The save reported an error, but the selected file contains the export.",
        done: true,
      };
    default:
      return {
        title: "Couldn't save",
        line: `${message}. Clawtrate couldn't tell what the selected file holds now.`,
        done: false,
      };
  }
}

export const IMPORT_TITLE = "Import a bot";
export const IMPORT_INTRO =
  "Choose a Clawtrate file. Review the settings and instructions the file would add before creating the bot.";
export const DROP_LINE = "Drop a .clawtrate-bot.json file here";
export const DROP_LIMIT = "At most 5 MB. Reading it changes nothing on the gateway.";
export const ENGINE_DROP_LIMIT = "At most 5 MB. Reading it changes nothing here.";
/** The engine's longest label, as a person sees it (its `BOT_LABEL_MAX_CHARS`). */
const ENGINE_LABEL_MAX_CHARS = 40;
export const LABEL_CUT = `Its label is cut to ${ENGINE_LABEL_MAX_CHARS} characters.`;
/** Whether the engine cuts a file's label: longer than it keeps, as a person counts it. */
export const labelCut = (label: string | null): boolean =>
  label !== null &&
  Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(label)).length >
    ENGINE_LABEL_MAX_CHARS;
export const readingLine = (fileName: string) => `Reading ${fileName}…`;
export const REFUSED_LEAD = "Clawtrate can't read this file.";
export const refusedRest = (reason: string) => `${reason} Nothing in it was used.`;
export const pictureLeftOut = (why: PictureLost) => `${PICTURE_LOST[why]}, so it's left out.`;
/** Of a dropped folder, and of a file that isn't where it was chosen or dropped from. */
export const FOLDER_REFUSAL = "It is a folder.";
export const UNREAD_REFUSAL = "It may have moved.";
export const sizeRefusal = (bytes: number) =>
  `It is ${megabytes(bytes)}, and a Clawtrate bot file holds at most 5 MB.`;

/** At most this many characters of a bot's name in a sentence of the review; its field has it all. */
const SHOWN_NAME_CHARS = 40;
/**
 * A name from a file as a sentence of the review shows it: each character that wouldn't show, or
 * that changes the order of the rest, as its code (`shownExactly`), and cut short, never in a code.
 */
export function shownBot(name: string): string {
  const shown = shownExactly(name);
  if (shown.length <= SHOWN_NAME_CHARS) return shown;
  const cut = shown.slice(0, SHOWN_NAME_CHARS - 1);
  return `${cut.replace(/\[(?:U(?:\+[0-9A-F]*)?)?$|[\ud800-\udbff]$/, "")}…`;
}

export const reviewTitle = (name: string) => `Add ${shownBot(name)}?`;
export function reviewLine(file: BotFile, fileName: string): string {
  return shownExactly(
    `${file.label ? `Label: ${file.label} · ` : ""}${fileName}.${file.writtenBy ? ` The file says it was written by ${file.writtenBy}.` : ""}`,
  );
}
const reviewNote = (texts: string) =>
  `${texts} will become instructions the new bot may follow when it runs. Read them first: Clawtrate shows them and doesn't run them, and nothing is created until Add Bot.`;
export const REVIEW_NOTE = reviewNote("How it works and Personality");
/** On the engine what a bot is for is its Personality, from the file or typed in the review. */
export const ENGINE_REVIEW_NOTE = reviewNote("What it's for and How it works");

const lines = (text: string) => {
  const count = text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
  return count === 1 ? "1 line" : `${count} lines`;
};

/** The two files' rows: in full when the file has them, or what happens without them. */
export function fileRows(
  file: BotFile,
): Array<{ name: InstructionName; title: string; text: string | null }> {
  return (["AGENTS.md", "SOUL.md"] as const).map((name) => {
    const what = INSTRUCTION_NAMES[name];
    const text = file.instructions[name];
    return text === undefined
      ? {
          name,
          title: `${what} · Not in the file. Nothing is written; the new bot keeps what it starts with.`,
          text: null,
        }
      : { name, title: `${what} · ${lines(text)}`, text };
  });
}

/** Above the settings, so the agent is visible before Add Bot even when the file names none. */
export function importAgentLine(check: ImportModelCheck, model: string | null): string {
  if (!check.runsOn) {
    const provider = model?.split("/")[0];
    const name =
      provider && Object.hasOwn(ENGINE_AGENT_NAMES, provider) && ENGINE_AGENT_NAMES[provider];
    return name ? `${name} isn't ready for this bot.` : "This bot needs an agent.";
  }
  const agent = agentWord(check.runsOn.agent);
  return check.runsOn.model === null
    ? `This bot will run on ${agent} with its default model.`
    : `This bot will run on ${agent}.`;
}

export type SettingLine = { what: string; word: string };

/** The settings row: what will be written, and what is left out and why. */
export function settingsRow(
  file: BotFile,
  check: ImportModelCheck | null,
  engine = false,
): { title: string; lines: SettingLine[]; after: string | null } {
  const out: SettingLine[] = [];
  let after: string | null = null;
  // As the file has them, but for what wouldn't show: written as its code.
  const model = file.model === null ? null : shownExactly(file.model);
  const bot = shownBot(file.name);
  if (model !== null) {
    if (check === null) out.push({ what: `Model: ${model}`, word: "Checking…" });
    else if (check.model === "listed") {
      out.push({ what: `Model: ${model}`, word: "Will be written" });
    } else {
      out.push({
        what: `Model: ${model}`,
        word:
          check.model === "unknown"
            ? "Can't be checked now, left out"
            : "Not available here, left out",
      });
      if (!engine || check.defaultModel !== null)
        after = engine
          ? `With its model left out, ${check.defaultModel} ${bot}'s model${check.today ? ` (${check.today} today)` : ""} until you choose one, and how hard it thinks is left out with it.`
          : `With its model left out, ${bot} uses the gateway's default model, ${check.defaultModel ?? "none"}, until you choose one, and how hard it thinks is left out with it.`;
    }
  }
  if (file.effort !== null) {
    const word =
      check === null
        ? "Checking…"
        : model === null || check.model !== "listed"
          ? "Left out with the model"
          : check.effort === "offered"
            ? "Will be written"
            : check.effort === "refused"
              ? engine
                ? `${model} doesn't offer that level here, so it's left out.`
                : `This gateway does not list that level for ${model}. Left out.`
              : "Couldn't check this level. Left out.";
    out.push({ what: `${EFFORT_LABEL}: ${shownExactly(file.effort)}`, word });
  }
  const writes = out.filter((line) => line.word === "Will be written").length;
  const title =
    model !== null && check === null
      ? `Settings · ${engine ? ENGINE_MODELS_READING : MODELS_READING}`
      : `Settings · ${writes} to write`;
  return { title, lines: out, after };
}

export const MODELS_READING = "Reading this gateway's models…";
export const ENGINE_MODELS_READING = "Reading the models…";

export const NOT_CREATED_TITLE = "Not created · a Clawtrate file never carries these";
export const NO_ACCOUNT_LINE =
  "Nor any account binding or sign-in store: the gateway chooses one of the provider's accounts for each run.";
export const engineNoAccountLine = (name: string) =>
  `Nor any sign-in: ${shownBot(name)} runs on the subscription new bots start on.`;

/**
 * Why Import a bot… isn't offered, in the menu's note: it adds a bot, so it needs admin. On the
 * engine, offline names the other computer the app works with, by the name it reports.
 */
export function importUnavailable(
  offer: CopyOffer,
  connection?: Pick<ConnectionState, "engine" | "computer" | "otherComputer">,
): string | null {
  if (offer === "offline") {
    if (connection?.engine !== true)
      return "Not connected to the gateway. Importing a bot needs the connection.";
    const other = connection.otherComputer?.current
      ? otherInside(connection.otherComputer, connection.computer).name
      : null;
    return `Not connected${other === null ? "" : ` to ${other}`}. Importing a bot needs the connection.`;
  }
  if (offer === "needs-admin") return "Importing a bot needs admin access.";
  return null;
}
export const IMPORT_FROM = "the bot the file came from";
