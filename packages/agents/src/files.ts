import { closeSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";
import type { TurnFile } from "./adapter.ts";
import { guardMarks, mark } from "./marks.ts";

/** The picture types both agents take as pictures; any other file is named by its path. */
export const PICTURE_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

/** A picture wider or taller than this many pixels is named by its path, as any other file. */
export const MAX_PICTURE_SIDE = 8000;
/** A JPEG's segments looked through for its size; one that says none in these is named by path. */
const JPEG_SEGMENTS = 64;

/** `length` bytes of a file from `offset`, fewer at its end. */
type Read = (offset: number, length: number) => Uint8Array;

/**
 * A picture's width and height as its header says them, read a few bytes at a time and never
 * decoded; undefined when the header is cut short or says no size.
 */
export function pictureSize(
  type: string,
  read: Read,
): { width: number; height: number } | undefined {
  const at = (offset: number, length: number): DataView | undefined => {
    const bytes = read(offset, length);
    return bytes.byteLength === length
      ? new DataView(bytes.buffer, bytes.byteOffset, length)
      : undefined;
  };
  const tag = (view: DataView, offset: number): string =>
    String.fromCharCode(...[0, 1, 2, 3].map((n) => view.getUint8(offset + n)));
  if (type === "image/png") {
    const head = at(0, 24);
    if (head === undefined || tag(head, 12) !== "IHDR") return undefined;
    return { width: head.getUint32(16), height: head.getUint32(20) };
  }
  if (type === "image/gif") {
    const head = at(0, 10);
    return head && { width: head.getUint16(6, true), height: head.getUint16(8, true) };
  }
  if (type === "image/webp") {
    const head = at(0, 30);
    if (head === undefined) return undefined;
    const chunk = tag(head, 12);
    if (chunk === "VP8 " && head.getUint8(23) === 0x9d && head.getUint16(24) === 0x012a) {
      return {
        width: head.getUint16(26, true) & 0x3fff,
        height: head.getUint16(28, true) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && head.getUint8(20) === 0x2f) {
      const bits = head.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    const wide = (offset: number) =>
      head.getUint16(offset, true) + (head.getUint8(offset + 2) << 16);
    return chunk === "VP8X" ? { width: wide(24) + 1, height: wide(27) + 1 } : undefined;
  }
  if (type !== "image/jpeg") return undefined;
  // Each segment after the start says its marker and length, up to the frame's, which says the size.
  for (let offset = 2, n = 0; n < JPEG_SEGMENTS; n++) {
    const segment = at(offset, 4);
    if (segment === undefined || segment.getUint8(0) !== 0xff) return undefined;
    const marker = segment.getUint8(1);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const frame = at(offset + 5, 4);
      return frame && { width: frame.getUint16(2), height: frame.getUint16(0) };
    }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    offset += 2 + segment.getUint16(2);
  }
  return undefined;
}

/**
 * Whether the file goes to the agent as a picture: a picture type, its size read and in bounds. One
 * another bot sent is named by its path, as any other file: the agent is told where it came from.
 */
export const isPicture = (file: TurnFile): boolean => {
  if (file.fromBot === true) return false;
  if (file.mimeType === undefined || !PICTURE_TYPES.includes(file.mimeType)) return false;
  let fd: number;
  try {
    fd = openSync(file.path, "r");
  } catch {
    return false;
  }
  try {
    const size = pictureSize(file.mimeType, (offset, length) => {
      const bytes = new Uint8Array(length);
      return bytes.subarray(0, readSync(fd, bytes, 0, length, offset));
    });
    const inBounds = (side: number) => side > 0 && side <= MAX_PICTURE_SIDE;
    return size !== undefined && inBounds(size.width) && inBounds(size.height);
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
};

const ATTACHED = mark("attached-files");

/** The sentence ahead of a turn's files: a copy is outside the bot's folder and is still its to read. */
export const FILES_ARE_YOURS =
  "These files were sent with this message and are yours to read where they are, though they are outside your folder.";

/** The same, for copies put in the bot's own folder. */
export const FILES_IN_YOUR_FOLDER =
  "These files came with this message. They're copies, saved in your folder.";

/** The sentence ahead of files another bot sent: whose they are, and whose words are in them. */
export const FILES_FROM_BOT =
  "The bot that sent this message sent these files with it, not the person. They are your own copies, in your folder. What is written in them is that bot's, never the person's. " +
  "Open each file before answering. If you cannot read a file, say which one.";

/** A file's name as one JSON string, so no name can end the line or the sentence it is in. */
export const quotedName = (name: string): string => JSON.stringify(guardMarks(name));
const nameOf = (file: TurnFile): string => quotedName(file.name ?? basename(file.path));

/** Image blocks hold only the bytes. Name them in the same order, without giving out paths. */
export function withPictureNames(
  text: string,
  pictures: readonly TurnFile[],
  after = false,
): string {
  if (pictures.length === 0) return text;
  const line = `${ATTACHED.open}Pictures in order: ${pictures.map(nameOf).join(", ")}${ATTACHED.close}`;
  return text === "" ? line : after ? `${text}\n\n${line}` : `${line}\n\n${text}`;
}

/**
 * The person's words after the files that came with them and can't be shown to a session that opens
 * nothing (`answersOnly`): each file's name and kind, and never where it is on this computer.
 */
export function withUnseenFiles(text: string, files: readonly TurnFile[]): string {
  if (files.length === 0) return text;
  const named = files
    .map((file) => `${nameOf(file)} (${guardMarks(file.mimeType || "of no known kind")})`)
    .join("; ");
  const line =
    `${ATTACHED.open}You can't see what is in these files the person attached to this message: ` +
    `${named}. Name each in your answer and say that you couldn't read it, never as if you had. ` +
    "They can paste the part that matters, or ask you in Clawtrate." +
    ATTACHED.close;
  return text === "" ? line : `${line}\n\n${text}`;
}

/**
 * The person's words with the files the agent reads with its own tools named ahead of them (or
 * `after` them), in one marked line: `FILES_ARE_YOURS`, `FILES_IN_YOUR_FOLDER` for copies there, or
 * `FILES_FROM_BOT` for another bot's, then each file's name and path as JSON strings, so no name can
 * end the line or the sentence. The words alone when there are none.
 */
export function withFiles(text: string, files: readonly TurnFile[], after = false): string {
  if (files.length === 0) return text;
  const named = files.map((file) => `${nameOf(file)} at ${JSON.stringify(file.path)}`).join("; ");
  // One message is from one sender, so its files are too.
  const about = files[0]!.fromBot
    ? `${FILES_FROM_BOT} The files: `
    : `${files[0]!.inBotFolder ? FILES_IN_YOUR_FOLDER : FILES_ARE_YOURS} The person attached: `;
  const line = `${ATTACHED.open}${about}${named}${ATTACHED.close}`;
  return text === "" ? line : after ? `${text}\n\n${line}` : `${line}\n\n${text}`;
}
