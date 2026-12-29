// A stand-in for a disk that ignores capitals: `node:fs` with every path below one of `folders`
// led to the entry that has its name in other capitals, when none has it as written. For `vi.mock`.
import type * as Fs from "node:fs";
import type * as Promises from "node:fs/promises";
import { join, sep } from "node:path";
import type * as Sqlite from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

type Call = (...args: unknown[]) => unknown;

const ONE_PATH = [
  "accessSync",
  "chmodSync",
  "existsSync",
  "lstatSync",
  "mkdirSync",
  "openSync",
  "readFileSync",
  "readdirSync",
  "rmSync",
  "rmdirSync",
  "statSync",
  "unlinkSync",
  "writeFileSync",
] as const;

/** `path` as the disk has it. */
function onDisk(fs: typeof Fs, folders: readonly string[], path: unknown): unknown {
  if (typeof path !== "string") return path;
  const top = folders.find((folder) => path.startsWith(folder + sep));
  if (top === undefined) return path;
  let at = top;
  for (const part of path.slice(top.length).split(sep).filter(Boolean)) {
    const next = join(at, part);
    const named = fs.lstatSync(next, { throwIfNoEntry: false })
      ? part
      : fs.lstatSync(at, { throwIfNoEntry: false })?.isDirectory() &&
        fs.readdirSync(at).find((name) => name.toLowerCase() === part.toLowerCase());
    at = named ? join(at, named) : next;
  }
  return at;
}

export function caselessFs(fs: typeof Fs, folders: readonly string[]): typeof Fs {
  const find = (path: unknown) => onDisk(fs, folders, path);
  const wrapped: Record<string, unknown> = {};
  for (const name of ONE_PATH) {
    const call = fs[name] as Call;
    wrapped[name] = (path: unknown, ...rest: unknown[]) => call(find(path), ...rest);
  }
  wrapped.renameSync = (from: string, to: string) =>
    fs.renameSync(find(from) as string, find(to) as string);
  // As Node's own does, this gives a path back in the capitals it was asked with.
  const real = (path: string) => {
    const found = fs.realpathSync(find(path) as string);
    return found.toLowerCase() === path.toLowerCase() ? path : found;
  };
  real.native = (path: string) => fs.realpathSync.native(find(path) as string);
  wrapped.realpathSync = real;
  const mocked = { ...fs, ...wrapped } as typeof Fs;
  return { ...mocked, default: mocked } as typeof Fs;
}

export function caselessPromises(
  fs: typeof Fs,
  promises: typeof Promises,
  folders: readonly string[],
): typeof Promises {
  const open = ((path: unknown, ...rest: unknown[]) =>
    (promises.open as unknown as Call)(
      onDisk(fs, folders, path),
      ...rest,
    )) as unknown as typeof Promises.open;
  return { ...promises, open, default: { ...promises, open } } as typeof Promises;
}

/** SQLite opens a database by its path itself, so it is given the one the disk has. */
export function caselessSqlite(
  fs: typeof Fs,
  sqlite: typeof Sqlite,
  folders: readonly string[],
): typeof Sqlite {
  const find = (path: string): string => {
    if (!path.startsWith("file:")) return onDisk(fs, folders, path) as string;
    const url = new URL(path);
    return `${pathToFileURL(onDisk(fs, folders, fileURLToPath(url)) as string).href}${url.search}`;
  };
  class DatabaseSync extends sqlite.DatabaseSync {
    constructor(path: string, options?: Sqlite.DatabaseSyncOptions) {
      super(find(path), options ?? {});
    }
  }
  return { ...sqlite, DatabaseSync } as typeof Sqlite;
}
