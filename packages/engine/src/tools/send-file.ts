import { createHash } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import { hashText } from "../bots/files.ts";
import { MAX_SENT_FILE_BYTES, MAX_TASK_FILE_BYTES } from "../wire/frames.ts";
import { shownName } from "../bots/index.ts";
import { NotTakenError, type OfferedFile } from "../offer.ts";
import { hidesPaths, keysReviewed } from "./key-review.ts";
import {
  botFile,
  defineTool,
  FILES_ELSEWHERE,
  goesOn,
  madeBefore,
  refuse,
  type ToolContext,
  ToolRefusal,
} from "./tool.ts";

const MB = 1024 * 1024;

/** The longest name a bot may give the document a file is one format of. */
export const MAX_DOCUMENT_NAME_CHARS = 120;

/**
 * Every type the engine gives a file. A picture's or a PDF's comes only from its bytes; a text kind
 * is plain text and anything else plain bytes, so nothing is ever run as a page or shown as a
 * picture from its name.
 */
export const FILE_TYPES = [
  "application/vnd.clawtrate.page",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "application/octet-stream",
] as const;

/** Names whose ending says text: given as plain text, markup and vector pictures included. */
const TEXT_ENDINGS = new Set(["txt", "md", "csv", "json", "html", "htm", "xml", "svg", "log"]);

/** A type given before this list existed, as the engine gives it now. */
export const servedType = (type: string): string =>
  (FILE_TYPES as readonly string[]).includes(type)
    ? type
    : type.startsWith("text/") || type === "application/json"
      ? "text/plain"
      : "application/octet-stream";

/** A file's type: one of `FILE_TYPES`. */
export function typeOf(bytes: Uint8Array, name: string): string {
  const starts = (at: number, ...expected: number[]) =>
    expected.every((byte, index) => bytes[at + index] === byte);
  if (starts(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (starts(0, 0x25, 0x50, 0x44, 0x46)) return "application/pdf";
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return ending !== undefined && TEXT_ENDINGS.has(ending)
    ? "text/plain"
    : "application/octet-stream";
}

export const sendFile = defineTool({
  name: "send_file",
  description:
    "Hands the person a file or a picture from your own folder: it appears in this task as a " +
    `message with the file, which the person can open or save. At most ${MAX_SENT_FILE_BYTES / MB} ` +
    `MB a file and ${MAX_TASK_FILE_BYTES / (1024 * MB)} GB in one task. Returns the file's name, type and ` +
    `size once it is in the task, or why it was refused. For documents, use only the returned ` +
    "link if you need to refer to the file again. Never write a file's path in a reply. When you " +
    "send one document in several formats, such as a PDF and a Word file, give each the same " +
    "document name in this turn, and the person sees them as one document.",
  input: {
    path: z
      .string()
      .min(1)
      .max(1024)
      .describe("The file's path inside your folder, such as out/report.pdf."),
    caption: z.string().max(4000).optional().describe("A line to go with the file."),
    document: z
      .string()
      .min(1)
      .max(MAX_DOCUMENT_NAME_CHARS)
      .optional()
      .describe(
        "Only when this file is one format of a document you also send in another format: the " +
          "document's name, such as Trail report. Give every format of it the same name.",
      ),
  },
  // The person is told which file didn't come (#9603).
  failedTitle({ path }, record) {
    return record.view((state) => hidesPaths(state, [path]))
      ? undefined
      : shownName(path.split(/[\\/]/).at(-1)!);
  },
  outgoing({ path }, context) {
    // One on another computer is known by what that computer offers: nothing is asked for yet.
    if (context.elsewhere) {
      const { name, type, size, hash } = offeredTo(context, path).file;
      return Promise.resolve([{ name, type, size, hash }]);
    }
    const bytes = botFile(context, path, MAX_SENT_FILE_BYTES);
    const name = basename(path);
    const file = { name, type: typeOf(bytes, name), size: bytes.byteLength, hash: hashText(bytes) };
    return Promise.resolve([file]);
  },
  refusal(_, context) {
    const { size, hash } = context.approved![0]!;
    return context.refusal("file.send", { taskId: context.taskId, size, hash });
  },
  async run({ path, caption, document }, context) {
    if (context.elsewhere) {
      const { file, take } = offeredTo(context, path);
      const { name, size, hash } = file;
      const { taskId } = context;
      const refused = context.refusal("file.send", { taskId, size, hash });
      if (refused !== undefined) return refuse(refused);
      const bytes = await whileItRuns(context, take);
      await keysReviewed(context, [{ parts: path.split(/[\\/]/), bytes: () => bytes }]);
      return deliver(context, name, bytes, typeOf(bytes, name), caption, undefined, document);
    }
    const bytes = botFile(context, path, MAX_SENT_FILE_BYTES);
    const name = basename(path);
    const seen = context.approved?.[0];
    if (seen !== undefined && seen.hash !== hashText(bytes)) {
      return refuse(
        `${name} changed after the person was asked, so their yes doesn't cover it. Nothing was ` +
          "sent. Ask again if it should still go.",
      );
    }
    await keysReviewed(context, [{ parts: path.split(/[\\/]/), bytes: () => bytes }]);
    return deliver(context, name, bytes, typeOf(bytes, name), caption, path, document);
  },
});

/** The file at `path` in the bot's folder on another computer, as that computer offers it. */
function offeredTo(context: ToolContext, path: string) {
  const { offered } = context;
  if (offered === undefined) return refuse(FILES_ELSEWHERE);
  const { file, take } = offered;
  // The card says the path, so what comes is the file of that name and no other.
  const named = basename(path);
  if (typeof file !== "string" && file.name === named) {
    try {
      offered.look();
    } catch (error) {
      if (error instanceof NotTakenError) return refuse(error.message);
      throw error;
    }
    return { file, take };
  }
  const name = shownName(named);
  const why = {
    "not-there": `${name} isn't in your folder.`,
    "too-large": `${name} is larger than ${MAX_SENT_FILE_BYTES / MB} MB, the most a file can be.`,
    "not-plain":
      `${name} can't be sent. Only a plain file in your folder can, by its path there such as ` +
      "out/report.pdf.",
  };
  return refuse(`${why[typeof file === "string" ? file : "not-plain"]} Nothing was sent.`);
}

const ENDED = "This run was stopped or ended first. Nothing was sent.";

/** The bytes `take` gives, only while the call's run goes on: a Stop ends it at once. */
async function whileItRuns(context: ToolContext, take: OfferedFile["take"]): Promise<Uint8Array> {
  const stop = new AbortController();
  const unsubscribe = context.record.subscribe(({ kind, payload }) => {
    if (kind === "turn.stopping" && payload.turnId === context.turnId) stop.abort();
  });
  try {
    if (!goesOn(context)) return refuse(ENDED);
    const bytes = await take(AbortSignal.any([context.signal, stop.signal]));
    return goesOn(context) ? bytes : refuse(ENDED);
  } catch (error) {
    if (error instanceof NotTakenError) return refuse(error.message);
    return error instanceof ToolRefusal || goesOn(context) ? Promise.reject(error) : refuse(ENDED);
  } finally {
    unsubscribe();
  }
}

const PAGE = "application/vnd.clawtrate.page";

/**
 * Only a successful commit makes a delivery, whether it is a file or an inline page. A turn that
 * retries one stopped on a usage limit delivers nothing for a file an earlier attempt sent already
 * under the same name with the same bytes: it is told of that one, once for each time it was sent
 * (`madeBefore`). A page that revises another is that one only when it revises the same page.
 */
export function deliver(
  context: ToolContext,
  name: string,
  bytes: Uint8Array,
  type: string,
  caption?: string,
  path?: string,
  document?: string,
  revises?: string,
  app?: string,
) {
  const page = type === PAGE;
  const sent = `Sent ${name} (${type}, ${bytes.byteLength} bytes).`;
  const told = (fileId: string | undefined): string => {
    if (page) {
      return "Published " + name + " in the conversation. No extra link or attachment is needed.";
    }
    // A picture already opens in its own viewer. A document link names only the handoff
    // this task recorded. It carries no path, download ticket or authority to read a file.
    if (type.startsWith("image/") || fileId === undefined) return sent;
    const link = [context.record.engineId, context.taskId, fileId]
      .map(encodeURIComponent)
      .join("/");
    return `${sent}\nLink in this task: clawtrate://file/${link}`;
  };
  const before = madeBefore(context, (state, turnId) => {
    const same = createHash("sha256").update(bytes).digest("hex");
    return state
      .filesHandedIn(context.taskId, turnId)
      .filter(
        (each) =>
          each.name === name &&
          each.hash === same &&
          each.type === type &&
          (!page || (each.updates === revises && each.app === app)),
      );
  });
  // Its row names no file: the file stays shown once, where the earlier attempt sent it.
  if (before !== undefined) return { text: told(before.id), existed: true as const };
  const hash = context.files.hold(bytes);
  try {
    const result = context.commit("file.send", {
      taskId: context.taskId,
      name,
      type,
      size: bytes.byteLength,
      hash,
      ...(path === undefined ? {} : { path }),
      ...(caption === undefined ? {} : { caption }),
      ...(document === undefined ? {} : { document }),
      ...(revises === undefined ? {} : { revises }),
      ...(app === undefined ? {} : { app }),
    });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    const file = result.events.find((event) => event.kind === "file.sent")?.payload.file;
    // The name the task's file was recorded with; a page by its title, without its extension.
    const recorded =
      file && typeof file === "object" && "name" in file && typeof file.name === "string"
        ? file.name
        : undefined;
    const title = page ? recorded?.replace(/\.html?$/i, "") : recorded;
    const fileId =
      file && typeof file === "object" && "id" in file && typeof file.id === "string"
        ? file.id
        : undefined;
    const text = told(fileId);
    return title === undefined ? text : { text, title };
  } finally {
    context.files.release(hash);
    // A refused file is not kept.
    context.sweepFiles();
  }
}
