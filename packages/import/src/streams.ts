// Reading a file a line at a time, as its bytes arrive, through one descriptor that never follows
// a link; and taking a few items from a source read forward, restarting it only when asked for
// one behind where it is.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { WHY, findInside, isFile } from "./files.ts";
import { MAX_LINE_CHARS } from "./limits.ts";
import type { Skipped } from "./types.ts";

/** Thrown by a source that can't be read, with the reason. */
export class Refused extends Error {
  readonly why: string;
  constructor(why: string) {
    super(why);
    this.why = why;
  }
}

export const whyOf = (error: unknown) => (error instanceof Refused ? error.why : WHY.unreadable);

/** A read of a chat's database that failed part way, with the reason. */
export class ReadFailed extends Refused {}

/**
 * Ends a chat's read on a failure. One that may pass, the database still mid-write or busy, is
 * thrown: the chat is cut short, and the next import reads it again. Any other is counted under
 * `unreadableChats` and the read ends there: the chat ends with what was read, as reading it again
 * would fail the same way.
 */
export function failedRead(skipped: Skipped[], where: string, why: string, shown = why): void {
  if (why === WHY.notClosed) {
    skipped.push({ what: "messages", where, why: shown });
    throw new Refused(why);
  }
  skipped.push({ what: "messages", where, why: shown, left: "unreadableChats", count: 1 });
}

export type OpenFile = { fd: number; path: string; size: number };

/**
 * Opens the plain file `rel` inside `root` for reading, never through a link and never a file
 * with a second name elsewhere, or says why it can't.
 */
export function openInside(root: string, rel: string): OpenFile | { why: string } {
  const found = findInside(root, rel);
  if (!isFile(found)) return { why: "why" in found ? found.why : WHY.notFile };
  let fd: number;
  try {
    // No link at the last step either, and no wait on something that is not a file.
    fd = openSync(found.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { why: code === "ENOENT" ? WHY.missing : code === "ELOOP" ? WHY.link : WHY.unreadable };
  }
  const stat = fstatSync(fd);
  const why = !stat.isFile() ? WHY.notFile : stat.nlink > 1 ? WHY.hardLink : undefined;
  if (why) {
    closeSync(fd);
    return { why };
  }
  return { fd, path: found.path, size: stat.size };
}

/** The first bytes of an open file, at most `max`. */
export function readStart(fd: number, max: number): Buffer {
  const block = Buffer.alloc(max);
  return block.subarray(0, readSync(fd, block, 0, max, 0));
}

/**
 * The lines of `source` that are not blank, each with its number from 1, as its bytes arrive.
 * Each chunk is scanned once; a line longer than `MAX_LINE_CHARS` ends the source.
 */
export async function* lines(source: AsyncIterable<Buffer>): AsyncGenerator<[number, string]> {
  const decoder = new StringDecoder("utf8");
  const pending: string[] = [];
  let pendingLength = 0;
  let number = 0;
  const line = (tail: string) => {
    const whole = pending.length > 0 ? pending.join("") + tail : tail;
    pending.length = 0;
    pendingLength = 0;
    if (whole.length > MAX_LINE_CHARS) throw new Refused(WHY.tooLong);
    return whole;
  };
  const keep = (rest: string) => {
    if (!rest) return;
    pending.push(rest);
    pendingLength += rest.length;
    if (pendingLength > MAX_LINE_CHARS) throw new Refused(WHY.tooLong);
  };
  for await (const chunk of source) {
    const piece = decoder.write(chunk);
    let start = 0;
    for (let end = piece.indexOf("\n"); end >= 0; end = piece.indexOf("\n", start)) {
      number += 1;
      const each = line(piece.slice(start, end));
      if (each.trim()) yield [number, each];
      start = end + 1;
    }
    keep(piece.slice(start));
  }
  const last = line(decoder.end());
  if (last.trim()) yield [number + 1, last];
}

/** Items of a source of `[position, item]` in rising positions, kept only for the positions asked for. */
export class Forward<T> {
  readonly #open: () => AsyncGenerator<[number, T]>;
  #source: AsyncGenerator<[number, T]> | undefined;
  #at = -Infinity;
  #done = false;

  constructor(open: () => AsyncGenerator<[number, T]>) {
    this.#open = open;
  }

  /** The items at `wanted`; a source that fails throws, and the next call starts it again. */
  async take(wanted: number[]): Promise<Map<number, T>> {
    const found = new Map<number, T>();
    if (wanted.length === 0) return found;
    const first = Math.min(...wanted);
    const last = Math.max(...wanted);
    if (!this.#source || first <= this.#at) {
      await this.close();
      this.#source = this.#open();
    }
    const want = new Set(wanted);
    try {
      while (!this.#done && this.#at < last) {
        const next = await this.#source.next();
        if (next.done) this.#done = true;
        else {
          const [position, item] = next.value;
          this.#at = position;
          if (want.has(position)) found.set(position, item);
        }
      }
    } catch (error) {
      await this.close();
      throw error;
    }
    return found;
  }

  async close(): Promise<void> {
    const source = this.#source;
    this.#source = undefined;
    this.#at = -Infinity;
    this.#done = false;
    await source?.return(undefined);
  }
}
