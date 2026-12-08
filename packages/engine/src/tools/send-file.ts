import { basename } from "node:path";
import { z } from "zod";
import { readBotBytes } from "../bots/index.ts";
import { MAX_TASK_FILE_BYTES } from "./record.ts";
import { defineTool, refuse } from "./tool.ts";

/** One file handed over is at most this many bytes. */
export const MAX_SENT_FILE_BYTES = 32 * 1024 * 1024;

const MB = 1024 * 1024;

/**
 * Every type the engine gives a file. A picture's or a PDF's comes only from its bytes; a text kind
 * is plain text and anything else plain bytes, so nothing is ever run as a page or shown as a
 * picture from its name.
 */
export const FILE_TYPES = [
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
    `MB a file and ${MAX_TASK_FILE_BYTES / MB} MB in one task. Returns the file's name, type and ` +
    "size once it is in the task, or why it was refused.",
  input: {
    path: z
      .string()
      .min(1)
      .max(1024)
      .describe("The file's path inside your folder, such as out/report.pdf."),
    caption: z.string().max(4000).optional().describe("A line to go with the file."),
  },
  run({ path, caption }, context) {
    const bytes = readBotBytes(context.botsRoot, context.botId, path, MAX_SENT_FILE_BYTES);
    const name = basename(path);
    const type = typeOf(bytes, name);
    const hash = context.files.hold(bytes);
    try {
      const result = context.commit("file.send", {
        taskId: context.taskId,
        name,
        type,
        size: bytes.byteLength,
        hash,
        ...(caption === undefined ? {} : { caption }),
      });
      if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    } finally {
      context.files.release(hash);
      // A refused file is not kept.
      context.sweepFiles();
    }
    return `Sent ${name} (${type}, ${bytes.byteLength} bytes).`;
  },
});
