// What `clean-runner.ts` holds a sign-in on this computer to: of all its program prints, the engine
// takes the page's link alone, and gives it once, to who asked. It starts nothing itself, so a test
// can read it on any computer. The run's log is public, so nothing here gives back anything a
// program printed, not a link's host or path either: only a count or a reason in fixed words.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";

/** Fewer characters than this say nothing of where they came from: they stand in any text. */
const TELLING = 4;
/** A line this short can also be a word of the engine's own; a longer one never is. */
const LONG = 8;
/** A value in the link's query at least this long is one of its own, such as its state. */
const OWN_VALUE = 16;

/** Each line a program printed, split as the engine's reader splits it, without color codes. */
export const linesOf = (outputs: readonly string[]): string[] =>
  outputs.flatMap((output) =>
    output
      .split("\n")
      .map((line) => stripVTControlCharacters(line).trim())
      .filter((line) => line !== ""),
  );

/** The addresses in `lines`, each with the line it stood on. */
const addressesIn = (lines: readonly string[]) =>
  lines.flatMap((line) => (line.match(/https?:\/\/\S+/gu) ?? []).map((at) => ({ at, line })));

/**
 * What must be nowhere: each line, and each long value of an address's query. `before` is what the
 * engine had said before any sign-in: a short line that is a word there tells nothing, as one
 * under `TELLING` characters does, and `untold` counts both. Any other counts, a code too.
 */
export function telling(
  lines: readonly string[],
  before: string,
): { hidden: string[]; untold: number } {
  const values = addressesIn(lines).flatMap(({ at }) => [
    ...(at.split("?")[1] ?? "").split("&").map((each) => each.slice(each.indexOf("=") + 1)),
    ...(URL.parse(at)?.searchParams.values() ?? []),
  ]);
  const words = new Set(before.split(/[^\p{L}\p{N}-]+/u));
  const told = lines.filter(
    (line) => line.length >= LONG || (line.length >= TELLING && !words.has(line)),
  );
  return {
    hidden: [...new Set([...told, ...values.filter((value) => value.length >= OWN_VALUE)])],
    untold: lines.length - told.length,
  };
}

/** `text` as it is, and as it stands inside JSON. */
const written = (text: string): string[] => [
  ...new Set([text, JSON.stringify(text).slice(1, -1), encodeURIComponent(text)]),
];

/** How many of `said` are in `where`. */
export const heldIn = (where: string | Buffer, said: readonly string[]): number =>
  said.filter((each) => written(each).some((form) => where.includes(form))).length;

/** The same for what came in pieces: in one of them, or across them as they follow each other. */
export const heldAcross = (pieces: readonly string[], said: readonly string[]): boolean =>
  heldIn(pieces.join(""), said) > 0 || pieces.some((piece) => heldIn(piece, said) > 0);

/**
 * The frames an app was sent, but for the link in the one that answers `id`: that link only, taken
 * out once, where that answer came once. Else none, as the link came more than once or not there.
 */
export function withoutLink(
  frames: readonly string[],
  id: string,
  link: string | undefined,
): string[] | undefined {
  const given = JSON.stringify(link ?? "");
  let answers = 0;
  let taken = true;
  const rest = frames.map((text) => {
    const frame = JSON.parse(text) as { t?: unknown; id?: unknown; value?: { link?: unknown } };
    if (frame.id !== id) return text;
    answers += 1;
    taken &&= frame.t === "answer" && frame.value?.link === link;
    return link === undefined ? text : text.replace(`"link":${given}`, '"link":""');
  });
  return answers === 1 && taken ? rest : undefined;
}

/** What is written to `stream` from now on, kept and never printed, until `release`. */
export function holdBack(stream: NodeJS.WriteStream) {
  const write = stream.write;
  const kept: Buffer[] = [];
  stream.write = (
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error?: Error | null) => void),
    done?: (error?: Error | null) => void,
  ): boolean => {
    const as = typeof encoding === "string" ? encoding : "utf8";
    kept.push(typeof chunk === "string" ? Buffer.from(chunk, as) : Buffer.from(chunk));
    const then = typeof encoding === "function" ? encoding : done;
    if (then) queueMicrotask(() => then());
    return true;
  };
  return {
    /** All of it as one text, however it was cut into writes. */
    text: () => Buffer.concat(kept).toString(),
    /** The script's own words, past it. */
    print: (line: string) => void write.call(stream, `${line}\n`),
    release: () => void (stream.write = write),
  };
}

/** Each file under `folder` that holds some of `said`, in it or in its name, by its path from there. */
export function filesHolding(folder: string, said: readonly string[]): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) => {
    const file = join(folder, path);
    if (heldIn(path, said) > 0) return true;
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return false;
    try {
      return heldIn(readFileSync(file), said) > 0;
    } catch (error) {
      // Gone since: a running engine takes its own short-lived files away.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  });
}

/** Each column of the record at `path` that holds some of `said`: a long value lies in pieces in the file. */
export function columnsHolding(path: string, said: readonly string[]): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  const found = new Set<string>();
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    for (const { name } of tables)
      for (const row of db.prepare(`SELECT * FROM "${String(name)}"`).iterate())
        for (const [column, value] of Object.entries(row)) {
          const text = value instanceof Uint8Array ? Buffer.from(value) : String(value);
          if (heldIn(text, said) > 0) found.add(`${String(name)}.${column}`);
        }
  } finally {
    db.close();
  }
  return [...found];
}

/** Whether `url` is the page its maker signs people in on; else the first thing that isn't so, in fixed words. */
export function notThePage(agent: "codex" | "claude", url: URL): string | undefined {
  if (url.protocol !== "https:") return "isn't https";
  if (url.username !== "" || url.password !== "") return "names a user";
  if (url.port !== "") return "names a port";
  if (agent === "claude") {
    if (!/(?:^|\.)(?:claude\.ai|claude\.com|anthropic\.com)$/u.test(url.hostname))
      return "isn't on its maker's site";
    return url.pathname.endsWith("/oauth/authorize") ? undefined : "is another page there";
  }
  if (url.hostname !== "auth.openai.com") return "isn't on its maker's site";
  if (url.pathname !== "/oauth/authorize") return "is another page there";
  const ways = url.searchParams.getAll("redirect_uri");
  if (ways.length > 1) return "has more than one way back";
  const back = URL.parse(ways[0] ?? "");
  if (back === null) return "has no way back";
  if (back.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(back.hostname))
    return "doesn't lead back to this computer";
  return back.pathname === "/auth/callback" ? undefined : "leads back to another path";
}

/** With no link given: how much the program printed, and why no address in it was taken. */
export function whyNoLink(agent: "codex" | "claude", lines: readonly string[]): string {
  const found = addressesIn(lines);
  const why = found.map(({ at, line }) => {
    const url = URL.parse(at);
    if (url === null) return "can't be read";
    const alone = line === at ? "" : ", with other words on its line";
    return `${notThePage(agent, url) ?? "is its maker's page, but wasn't taken"}${alone}`;
  });
  const printed = `it printed ${lines.length} lines and ${found.length} addresses`;
  return why.length === 0 ? printed : `${printed}: one ${[...new Set(why)].join("; one ")}`;
}
