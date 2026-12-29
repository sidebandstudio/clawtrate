// A made-up Windows disk for a check of paths, looked at as Node looks at a real one: a name is
// taken as written, so one with a dot at its end is another file, though most programs reach the
// file without it. A name in another case, a short name and a stream of the file are the file.
import { normalize } from "node:path";
import type { Lookups } from "../src/paths.ts";

/**
 * The disk with these entries, a folder's path ending in `\`. `short`: names' second, short ones.
 * `links`: junctions, by where each leads.
 */
export function windowsDisk(
  paths: readonly string[],
  short: Readonly<Record<string, string>> = {},
  links: Readonly<Record<string, string>> = {},
): Lookups {
  const ids = new Map<string, bigint>();
  const folders = new Set<string>();
  for (const path of [...paths, ...Object.keys(links)]) {
    const parts = path.split("\\").filter(Boolean);
    for (const at of parts.keys()) {
      const key = parts
        .slice(0, at + 1)
        .join("\\")
        .toLowerCase();
      if (!ids.has(key)) ids.set(key, BigInt(ids.size + 1));
      if (at < parts.length - 1 || path.endsWith("\\")) folders.add(key);
    }
  }
  const longOf = new Map(Object.entries(short).map(([long, name]) => [name.toLowerCase(), long]));
  const targets = new Map(Object.entries(links).map(([at, to]) => [at.toLowerCase(), to]));
  const find = (path: string): string | undefined => {
    const plain = normalize(path).replace(/^\\\\[?.]\\/u, "");
    // One with no drive is on the engine's own, which here is not the bot's.
    const parts = (plain.startsWith("\\") ? `E:${plain}` : plain).split("\\").filter(Boolean);
    let known = "";
    for (const [index, part] of parts.entries()) {
      const colon = index === 0 ? -1 : part.indexOf(":");
      const name = colon === -1 ? part : part.slice(0, colon);
      const long = (longOf.get(name.toLowerCase()) ?? name).toLowerCase();
      known = index === 0 ? long : `${known}\\${long}`;
      if (!ids.has(known)) return undefined;
      const own = folders.has(known) ? "::$index_allocation" : "::$data";
      if (colon !== -1 && part.slice(colon).toLowerCase() !== own) return undefined;
    }
    return known;
  };
  return {
    entry: (path) => {
      const known = find(path);
      if (known === undefined) return undefined;
      return { dev: 7n, ino: ids.get(known)!, isSymbolicLink: () => targets.has(known) };
    },
    target: (path) => targets.get(find(path) ?? "") ?? path,
  };
}
