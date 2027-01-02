// Whether macOS lets the bots read the Desktop, Documents or Downloads (#9607). After a no to its
// question, each file there fails with words a locked file could give too, and macOS never asks
// again. The engine runs inside the app, whose yes or no is the bots' as well, so it looks itself.
// What is in the folder is never said. A first look would bring up macOS's question, so it only looks
// where a call of the same run was refused already.
import { opendir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { THIS_COMPUTER } from "../computer-requests.ts";
import { defineTool, type Tool, type ToolContext } from "./tool.ts";

const NAMES = { desktop: "Desktop", documents: "Documents", downloads: "Downloads" } as const;
export type PersonFolder = keyof typeof NAMES;
/** Where this Mac has each of them, as macOS names them. */
export type PersonFolders = Readonly<Record<PersonFolder, string>>;
type Found = "blocked" | "readable" | "unknown";

/** A look can wait as long as a question of macOS's is open. */
const LOOK_MS = 5_000;

export const FOLDER_WORDS = {
  /** `computer`: for a person who isn't at it. */
  blocked: (folder: PersonFolder, computer?: string) =>
    `macOS doesn't let me read your ${NAMES[folder]}. ` +
    (computer === undefined
      ? "Turn on"
      : `On ${computer}, open System Settings › Privacy & Security › Files & Folders and turn on`) +
    ` ${NAMES[folder]} Folder under Clawtrate.`,
  say:
    "Tell the person exactly that. Don't name another reason or look for a way around it. Once it " +
    "is on, the same request works.",
  readable: (folder: PersonFolder) =>
    `macOS lets you read ${NAMES[folder]}. What failed there has another reason.`,
  unknown: (folder: PersonFolder) =>
    `I can't tell whether macOS lets you read ${NAMES[folder]}. Tell the person what failed, and ` +
    "that you don't know why.",
};

/**
 * What an agent is told of it, where it has it: an agent may see only the tools' names until it
 * looks for one.
 */
export const FOLDER_RULES =
  "When something on the person's Desktop, in Documents or in Downloads fails with “Operation not " +
  "permitted”, call check_folder before you say why.";

/** macOS's own no is EPERM. Missing file rights are EACCES, and a locked folder can be read. */
async function lookAt(path: string): Promise<Found> {
  try {
    const folder = await opendir(path, { bufferSize: 1 });
    await folder.read().finally(() => folder.close());
    return "readable";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? "blocked" : "unknown";
  }
}

/**
 * Whether a command or a read of this run named the folder and was refused there: macOS has answered
 * by then, so a look brings up no question of its own.
 */
function refusedThere({ turnId, record }: ToolContext, name: string, path: string): boolean {
  if (turnId === undefined) return false;
  const exact = path.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const named = new RegExp(`(?:${exact}|(?:~|\\$HOME|\\$\\{HOME\\})/${name})(?![\\w.-])`, "i");
  return record
    .view((state) => state.failedCalls(turnId))
    .some((call) => /operation not permitted/i.test(call) && named.test(call));
}

/** Whether the person wrote from the app on this Mac: the page is opened there. */
function askedHere({ turnId, ownWords, computers }: ToolContext): boolean {
  const ids = turnId === undefined ? [] : (ownWords?.(turnId)?.ids ?? []);
  return ids.length > 0 && ids.every((id) => computers?.cameFrom([id]) === THIS_COMPUTER);
}

export function checkFolder(
  folders: PersonFolders,
  { look = lookAt, waitMs = LOOK_MS }: { look?: typeof lookAt; waitMs?: number } = {},
): Tool {
  // One at a time: each that waits for macOS's question holds one of the process's few threads.
  let last: Promise<unknown> = Promise.resolve();
  return defineTool({
    name: "check_folder",
    description:
      "Says whether macOS lets you read the person's Desktop, Documents or Downloads folder. Call it " +
      "when something there failed with “Operation not permitted”, before you tell the person why. " +
      "It looks only after a command or a read of yours failed that way in this run, so let a command " +
      "fail by itself. It changes nothing and doesn't say what is in the folder.",
    input: {
      folder: z.enum(["desktop", "documents", "downloads"]).describe("The folder it failed in."),
    },
    async run({ folder }, context) {
      if (!refusedThere(context, NAMES[folder], folders[folder]))
        return FOLDER_WORDS.unknown(folder);
      const over = new AbortController();
      const signal = AbortSignal.any([over.signal, context.signal]);
      const found = last.then(() => (signal.aborted ? "unknown" : look(folders[folder])));
      last = found;
      const late = sleep(waitMs, "unknown" as const, { signal }).catch(() => "unknown" as const);
      const answer = await Promise.race([found, late]);
      over.abort();
      if (answer !== "blocked") return FOLDER_WORDS[answer](folder);
      if (askedHere(context))
        return {
          text: `${FOLDER_WORDS.blocked(folder)}\n${FOLDER_WORDS.say}`,
          setting: { place: "folder-access" },
        };
      const computer = context.computerName?.()?.trim() || "the Mac I work on";
      return `${FOLDER_WORDS.blocked(folder, computer)}\n${FOLDER_WORDS.say}`;
    },
  });
}
