// A file a bot on another computer sends the person with `send_file`. That computer (`work.ts`)
// finds the file in the bot's folder and offers it with the call: its name, size and hash, under a
// number it makes for this offer alone. The home (`remote.ts`) checks the call as any other, and
// then asks for that number, a part at a time. No path goes from the home to the other computer.
import { createHash, randomUUID } from "node:crypto";
import { BotError, hashText, openInside, type OpenedInside } from "./bots/files.ts";
import {
  CARRY_PART_BYTES,
  type CarriedFile,
  carriedFilesOf,
  type NotCarried,
  NotCarriedError,
} from "./carry.ts";
import { nameRefusal } from "./tools/put.ts";
import { MAX_SENT_FILE_BYTES } from "./wire/frames.ts";

const MB = 1024 * 1024;

const NOT_OFFERED = ["not-there", "too-large", "not-plain"] as const;
/** Why a call names no file its computer can offer. */
export type NotOffered = (typeof NOT_OFFERED)[number];

/** A file on offer, on the computer that has it. */
export interface Offer {
  readonly file: CarriedFile;
  /**
   * The next part of the file: `offset` is where the last one ended. The file is found again for
   * each, and must still be the one offered. Throws `NotCarriedError` for anything else, and once
   * every byte was given.
   */
  part(offset: unknown): Uint8Array;
}

/**
 * Offers the file at `names` below `base`: a plain file at most `MAX_SENT_FILE_BYTES` long, with no
 * link and no second name anywhere on the way. Throws a `BotError` when there is none to offer.
 */
export function offerFile(base: string, names: readonly string[]): Offer {
  const name = names.at(-1)!;
  if (nameRefusal(name) !== undefined) throw new BotError("invalid", "not a name a file can have");
  const id = randomUUID();
  const made = openInside(base, names, (opened) => {
    const { size } = opened;
    if (size > MAX_SENT_FILE_BYTES) throw new BotError("too-large", "the file is too large");
    const hash = createHash("sha256");
    for (let at = 0; at < size; at += CARRY_PART_BYTES)
      hash.update(opened.read(at, partOf(size, at)));
    return { write: opened.write, size, hash: hash.digest("hex") };
  });
  if (made === undefined) throw new BotError("not-found", "no such file");
  const { size, hash, write } = made;
  // The home works a file's type out from its bytes.
  const file = { id, name, type: "application/octet-stream", size, hash };
  let next = 0;
  let used = false;
  const bytesOf = (opened: OpenedInside) =>
    opened.write === write ? opened.read(next, partOf(size, next)) : undefined;
  return {
    file,
    part(offset) {
      if (used || offset !== next) throw new NotCarriedError("not-whole", id);
      let bytes: Uint8Array | undefined;
      try {
        bytes = openInside(base, names, bytesOf);
      } catch {
        // Not there as a plain file any more.
      }
      if (bytes?.byteLength !== partOf(size, next)) throw new NotCarriedError("changed", id);
      next += bytes.byteLength;
      used = next === size;
      return bytes;
    },
  };
}

/** How many bytes the part at `offset` of a file of `size` has. */
const partOf = (size: number, offset: number) => Math.min(CARRY_PART_BYTES, size - offset);

/** Why no file is offered, as the home is told it. */
export const notOffered = (error: unknown): NotOffered => {
  const code = error instanceof BotError ? error.code : undefined;
  return code === "not-found" ? "not-there" : code === "too-large" ? "too-large" : "not-plain";
};

/** What another computer said of the file its call names; undefined for nothing this side takes. */
export function offeredOf(said: unknown): CarriedFile | NotOffered | undefined {
  const why = typeof said === "object" && said !== null && "why" in said ? said.why : undefined;
  return NOT_OFFERED.find((each) => each === why) ?? carriedFilesOf([said])?.[0];
}

/** The file a call from another computer names, as the call's tool reads it. */
export interface OfferedFile {
  /** The name of the computer it is on. */
  readonly from: string;
  readonly file: CarriedFile | NotOffered;
  /** Throws a `NotTakenError` where this engine has no room for it now, and asks for nothing. */
  look(): void;
  /** Asks for its bytes, once: every one it was offered with, or a `NotTakenError`. */
  take(signal: AbortSignal): Promise<Uint8Array>;
}

/** A file that didn't come from the computer it is on; its message is what the bot is told. */
export class NotTakenError extends Error {
  constructor(why: NotCarried | "too-many" | "too-slow", name: string, from: string) {
    super(
      `${WHY[why](name, from)} ${why === "too-many" ? "Try again later." : "Nothing was sent."}`,
    );
  }
}
const notWhole = (name: string, from: string) => `${name} didn't arrive whole from ${from}.`;
const WHY: Record<ConstructorParameters<typeof NotTakenError>[0], typeof notWhole> = {
  "not-whole": notWhole,
  "not-placed": notWhole,
  changed: (name) => `${name} changed or was moved before all of it was sent.`,
  "no-room": (name) =>
    `There isn't enough free space for ${name} on the computer this chat is kept on.`,
  "too-many": (_, from) => `${from} has sent as many files as it can in 24 hours.`,
  "too-slow": (name, from) => `${name} took too long to come from ${from}.`,
};

/** A file is given this long to come, however slowly its parts do. */
export const TAKE_MS = 10 * 60_000;
/**
 * The most one computer sends in 24 hours from its first file, in all its bots' chats: what was
 * asked for counts.
 */
export const FILES_A_DAY = 500;
export const BYTES_A_DAY = 1024 * MB;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Counts what each computer is asked for; false once `size` more is past what a day takes. Without
 * `count` it only looks.
 */
export function dailyCount(now: () => number = Date.now) {
  const days = new Map<string, { since: number; files: number; bytes: number }>();
  return (machineId: string, size: number, count = true): boolean => {
    let day = days.get(machineId);
    if (day === undefined || now() - day.since >= DAY_MS) {
      days.set(machineId, (day = { since: now(), files: 0, bytes: 0 }));
    }
    if (day.files >= FILES_A_DAY || day.bytes + size > BYTES_A_DAY) return false;
    if (!count) return true;
    day.files += 1;
    day.bytes += size;
    return true;
  };
}

/**
 * The bytes of `file`, asked for with `part`, each once the last has come. They are held in memory
 * alone until they are whole: every byte of the size and hash the file was offered with. An empty
 * file is asked for too, as its computer looks at it again then.
 */
export async function takeParts(
  file: CarriedFile,
  part: (offset: number) => Promise<unknown>,
): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let offset = 0;
  do {
    const said = (await part(offset)) as { bytes?: unknown } | undefined;
    const bytes = Buffer.from(typeof said?.bytes === "string" ? said.bytes : "", "base64");
    if (bytes.byteLength !== partOf(file.size, offset)) {
      throw new NotCarriedError("not-whole", file.id);
    }
    parts.push(bytes);
    offset += bytes.byteLength;
  } while (offset < file.size);
  const whole = Buffer.concat(parts);
  if (hashText(whole) !== file.hash) throw new NotCarriedError("not-whole", file.id);
  return whole;
}
