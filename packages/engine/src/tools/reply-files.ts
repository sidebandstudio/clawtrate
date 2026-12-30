// The files a bot's saved reply links by their path in its own folder, handed to the person as
// files. A file the bot made always arrives as a file: the engine reads each linked path as
// `send_file` reads one, within the same limits, and hands it, and the reply's link points at the
// file in the task. A path it can't hand stays as the bot wrote it, and where the chat is full a line
// after the reply says so.
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { readBotBytes } from "../bots/index.ts";
import type { EngineRecord } from "../record.ts";
import type { CommitResult, Payload } from "../types.ts";
import { keyKindNow } from "../key-files/index.ts";
import { MAX_SENT_FILE_BYTES } from "../wire/frames.ts";
import type { FileStore } from "./files.ts";
import { othersGet } from "./key-review.ts";
import { NO_ROOM } from "./no-room.ts";
import { typeOf } from "./send-file.ts";

/** The most files one reply hands. */
export const MAX_LINKED_FILES = 8;

/**
 * An inline link's destination in Markdown, in angle brackets or bare, with its title kept: what
 * a link's `href` is, never its words.
 */
const LINK =
  /\]\(\s*(<[^<>\n]*>|[^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*)((?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*)\)/g;

export interface ReplyFiles {
  /**
   * The reply's words with each link to a file in the bot's folder pointing at that file in the
   * task: one the bot already handed in it, or one handed now with `commit`. `before` runs once,
   * before the first file is handed, so the reply has its place first. A link asks nobody, so a file
   * that looks like a key goes to no one but the owner by it: `heldBack` runs for each left out.
   */
  hand(
    taskId: string,
    text: string,
    commit: (kind: string, payload: Payload) => CommitResult | undefined,
    before: () => void,
    heldBack: () => void,
  ): string;
}

/** The path inside the bot's folder a link's destination names, with `/` between parts; or none. */
export function insideBot(href: string, folder: string, real: string): string | undefined {
  let path = href;
  try {
    if (/^file:/i.test(path)) path = fileURLToPath(path);
    // An agent's sandbox is the bot's folder: a path there is the folder's own.
    else if (/^sandbox:/i.test(path)) path = decodeURI(path.replace(/^sandbox:\/*/i, ""));
    else if (/^[a-z][\w+.-]*:/i.test(path) && !/^[a-z]:[/\\]/i.test(path)) return undefined;
    else path = decodeURI(path);
  } catch {
    return undefined;
  }
  path = path.split(/[?#]/, 1)[0]!;
  if (path === "" || path.startsWith("~")) return undefined;
  if (!isAbsolute(path)) path = path.replace(/^\.\//, "");
  else {
    const within = [folder, real]
      .map((root) => relative(root, path))
      .find((rel) => rel !== "" && !rel.startsWith("..") && !isAbsolute(rel));
    if (within === undefined) return undefined;
    path = within;
  }
  const parts = path.split(sep).join("/").split("/");
  // Never past the folder: `readBotBytes` refuses such a path too.
  return parts.some((part) => part === "..") ? undefined : parts.join("/");
}

export function createReplyFiles(options: {
  record: EngineRecord;
  botsRoot: string;
  files: Pick<FileStore, "hold" | "release">;
  /** Removes the stored files no task holds: one refused is not kept. */
  sweep: () => void;
}): ReplyFiles {
  const { record, botsRoot, files, sweep } = options;
  return {
    hand(taskId, text, commit, before, heldBack) {
      const botId = record.view((state) => state.task(taskId)?.botId);
      if (botId === undefined || !text.includes("](")) return text;
      const folder = join(botsRoot, botId);
      let real = folder;
      try {
        real = realpathSync(folder);
      } catch {
        // A folder that isn't there hands nothing; each read below says so.
      }
      // Each file once, by where it is: two links to one file are one file.
      const byPath = new Map<string, string | null>();
      const fileOf = (path: string): string | null => {
        const known = byPath.get(path);
        if (known !== undefined) return known;
        let found: string | null = null;
        if (byPath.size < MAX_LINKED_FILES) found = handOne(path);
        byPath.set(path, found);
        return found;
      };
      let ready = false;
      /** The files the chat, being full, didn't take, by their names. */
      const unhanded: string[] = [];
      const handOne = (path: string): string | null => {
        let bytes: Uint8Array;
        try {
          bytes = readBotBytes(botsRoot, botId, path, MAX_SENT_FILE_BYTES);
        } catch {
          return null; // Missing, outside the folder, a link, or too large: left as written.
        }
        const hash = files.hold(bytes);
        try {
          // Already handed in this task from this path with these bytes: that one, with no second
          // card. Another path's file is another file, whatever its bytes.
          const handed = record.view((state) => state.handedFile(taskId, path, hash));
          if (handed !== undefined) {
            commit("file.link", { taskId, fileId: handed, path });
            return handed;
          }
          const shared = record.view(
            (state) => othersGet(state, state.runningTurn(taskId)?.id) !== undefined,
          );
          if (shared && keyKindNow(path.split("/"), bytes) !== undefined) {
            heldBack();
            return null;
          }
          if (!ready) {
            before();
            ready = true;
          }
          const name = path.split("/").at(-1)!;
          const result = commit("file.send", {
            taskId,
            path,
            linked: true,
            name,
            type: typeOf(bytes, name),
            size: bytes.byteLength,
            hash,
          });
          if (result?.receipt.error === NO_ROOM) unhanded.push(name);
          const file = result?.events.find((event) => event.kind === "file.sent")?.payload.file;
          return typeof file === "object" &&
            file !== null &&
            "id" in file &&
            typeof file.id === "string"
            ? file.id
            : null;
        } finally {
          files.release(hash);
          sweep();
        }
      };
      const linked = text.replace(LINK, (whole, destination: string, title: string) => {
        const href = destination.startsWith("<") ? destination.slice(1, -1) : destination;
        const path = insideBot(href, folder, real);
        const id = path === undefined ? null : fileOf(path);
        if (id === null) return whole;
        const link = [record.engineId, taskId, id].map(encodeURIComponent).join("/");
        return `](clawtrate://file/${link}${title})`;
      });
      if (unhanded.length > 0) commit("files.unhanded", { taskId, names: unhanded });
      return linked;
    },
  };
}
