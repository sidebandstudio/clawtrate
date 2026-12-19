import { basename, sep } from "node:path";
import { z } from "zod";
import { readBotBytes } from "../bots/index.ts";
import { MAX_SENT_FILE_BYTES, MAX_TASK_FILE_BYTES } from "../wire/frames.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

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

/** Keep every component for readBotBytes to check and use the same slash path for the record. */
export function readToolFile(
  context: Pick<ToolContext, "botsRoot" | "botId">,
  input: string,
  max: number,
) {
  const path = input.replaceAll(sep, "/");
  return { path, bytes: readBotBytes(context.botsRoot, context.botId, path, max) };
}

export const sendFile = defineTool({
  name: "send_file",
  description:
    "Hands the person a file or a picture from your own folder: it appears in this task as a " +
    `message with the file, which the person can open or save. At most ${MAX_SENT_FILE_BYTES / MB} ` +
    `MB a file and ${MAX_TASK_FILE_BYTES / MB} MB in one task. Returns the file's name, type and ` +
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
  run({ path: input, caption, document }, context) {
    const { path, bytes } = readToolFile(context, input, MAX_SENT_FILE_BYTES);
    const name = basename(path);
    return deliver(context, name, bytes, typeOf(bytes, name), caption, path, document);
  },
});

/** Only a successful commit makes a delivery, whether it is a file or an inline page. */
export function deliver(
  context: ToolContext,
  name: string,
  bytes: Uint8Array,
  type: string,
  caption?: string,
  path?: string,
  document?: string,
) {
  const hash = context.files.hold(bytes);
  const sent = `Sent ${name} (${type}, ${bytes.byteLength} bytes).`;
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
    });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    const file = result.events.find((event) => event.kind === "file.sent")?.payload.file;
    // The name the task's file was recorded with; a page by its title, without its extension.
    const recorded =
      file && typeof file === "object" && "name" in file && typeof file.name === "string"
        ? file.name
        : undefined;
    const page = type === "application/vnd.clawtrate.page";
    const title = page ? recorded?.replace(/\.html?$/i, "") : recorded;
    const titled = (text: string) => (title === undefined ? text : { text, title });
    if (page)
      return titled(
        "Published " + name + " in the conversation. No extra link or attachment is needed.",
      );
    // A picture already opens in its own viewer. A document link names only the handoff
    // this task recorded. It carries no path, download ticket or authority to read a file.
    if (
      type.startsWith("image/") ||
      !file ||
      typeof file !== "object" ||
      !("id" in file) ||
      typeof file.id !== "string"
    )
      return titled(sent);
    const link = [context.record.engineId, context.taskId, file.id]
      .map(encodeURIComponent)
      .join("/");
    return titled(`${sent}\nLink in this task: clawtrate://file/${link}`);
  } finally {
    context.files.release(hash);
    // A refused file is not kept.
    context.sweepFiles();
  }
}
