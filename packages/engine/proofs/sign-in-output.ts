// What `clean-runner.ts` holds a sign-in on this computer to: of all its program prints, the engine
// takes the page's link alone, and gives it once, to who asked. It starts nothing itself, so a test
// can read it on any computer. Nothing here gives back a line, a link or a code: only a place, a
// count, or a host and a path.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";

/** Fewer characters than this say nothing of where they came from. */
const TELLING = 8;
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

/** What must be nowhere: each line long enough to tell, and each long value of an address's query. */
export function telling(lines: readonly string[]): string[] {
  const values = addressesIn(lines).flatMap(({ at }) => [
    ...(at.split("?")[1] ?? "").split("&").map((each) => each.slice(each.indexOf("=") + 1)),
    ...(URL.parse(at)?.searchParams.values() ?? []),
  ]);
  return [
    ...new Set([
      ...lines.filter((line) => line.length >= TELLING),
      ...values.filter((value) => value.length >= OWN_VALUE),
    ]),
  ];
}

/** `text` as it is, and as it stands inside JSON. */
const written = (text: string): string[] => [
  ...new Set([text, JSON.stringify(text).slice(1, -1), encodeURIComponent(text)]),
];

/** How many of `said` are in `where`. */
export const heldIn = (where: string | Buffer, said: readonly string[]): number =>
  said.filter((each) => written(each).some((form) => where.includes(form))).length;

/** Each file under `folder` that holds some of `said`, by its path from there. */
export function filesHolding(folder: string, said: readonly string[]): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) => {
    const file = join(folder, path);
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

/** `url`'s host and path, never what follows; a long part of the path could be a code. */
export function placeOf(url: URL): string {
  const path = url.pathname.split("/").map((part) => (part.length > 24 ? "(long)" : part));
  return `${url.hostname}${path.join("/")}`;
}

/** Whether `url` is the page its maker signs people in on; else the first thing that isn't so. */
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
  const back = URL.parse(url.searchParams.get("redirect_uri") ?? "");
  if (back === null) return "has no way back";
  if (back.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(back.hostname))
    return "doesn't lead back to this computer";
  return back.pathname === "/auth/callback" ? undefined : "leads back to another path";
}

/** With no link given: what the program printed of addresses, and why none of them was taken. */
export function whyNoLink(agent: "codex" | "claude", lines: readonly string[]): string {
  const why = addressesIn(lines).map(({ at, line }) => {
    const url = URL.parse(at);
    if (url === null) return "an address that is none";
    const alone = line === at ? "" : ", with other words on its line";
    return `${placeOf(url)} ${notThePage(agent, url) ?? "is the page, but wasn't taken"}${alone}`;
  });
  const printed = `it printed ${lines.length} lines`;
  return why.length === 0
    ? `${printed}, none with an address`
    : `${printed}, with ${[...new Set(why)].join("; ")}`;
}
