// Reading a file a line at a time, as its bytes arrive, through one descriptor that never follows
// a link; and taking a few items from a source read forward, restarting it only when asked for
// one behind where it is.
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { WHY, findInside, isFile } from "./files.ts";

export type OpenFile = { fd: number; path: string; size: number };

/** Opens the plain file `rel` inside `root` for reading, never through a link, or says why it can't. */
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
  if (!stat.isFile()) {
    closeSync(fd);
    return { why: WHY.notFile };
  }
  return { fd, path: found.path, size: stat.size };
}

/** The lines of `source` as its bytes arrive; never more than one line and one chunk held. */
export async function* lines(source: AsyncIterable<Buffer>): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  for await (const chunk of source) {
    rest += decoder.write(chunk);
    let start = 0;
    for (let end = rest.indexOf("\n"); end >= 0; end = rest.indexOf("\n", start)) {
      yield rest.slice(start, end);
      start = end + 1;
    }
    rest = rest.slice(start);
  }
  rest += decoder.end();
  if (rest) yield rest;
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
