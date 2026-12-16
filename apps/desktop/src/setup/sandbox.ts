// The sandbox of the look on this computer (docs/development/setup.md).
//
// A run that must be sandboxed (`mustSandbox`) is given a description,
// `sandbox.json`, in a private folder of the account's under a temporary root
// fixed in code, reached without links and outside the account's home. The description selects a development instance, that
// instance's run, and a fixture scenario from a closed set, and nothing else:
// no program, no folder, no port. Every path is computed here from the
// description's own folder; inside the account's home the only one is the
// exact state folder of the named instance, proven to be this run's with the
// dev-gateway tool's own marker, this checkout's run record and the gateway
// process's identity, before anything in it is used.
//
// The look's programs are answered by the stand-in in this file, chosen here
// in host code: version and auth mode from fixtures, the gateway's status
// from the proven run's records. It starts no program of OpenClaw's, loads no
// OpenClaw config and opens no socket. Only the `pairing` scenario opens one:
// the host's own synthetic gateway on loopback (`synthetic-gateway.ts`),
// whose one-time codes come from the stand-in's fixture mint.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";
import { validateInstanceName } from "../../../../tools/dev-gateway/src/instance.ts";
import { mustSandbox, SetupRefusedError } from "./world.ts";

/** The description's name in its run folder. */
export const SANDBOX_FILE = "sandbox.json";

/**
 * What a sandbox's stand-in answers. `recorded`: the instance as its run
 * recorded it. `untested-version`: the same, with a version this build isn't
 * tested with. `not-found` and `program-missing`: no program, without and
 * with signs of an installation. `pairing`: the host's synthetic gateway,
 * which Connect pairs with through the fixture mint.
 */
export const SCENARIOS = [
  "recorded",
  "untested-version",
  "not-found",
  "program-missing",
  "pairing",
] as const;
export type Scenario = (typeof SCENARIOS)[number];

/** The version the `untested-version` scenario reports. */
export const UNTESTED_VERSION = "2026.9.37";

/** The program a sandboxed look "runs": the stand-in in this file, never a file on disk. */
export const STAND_IN_PROGRAM = "/clawtrate-stand-in/openclaw";

/** Development instances a sandbox may never name: other work's own. */
const FORBIDDEN_INSTANCES = new Set(["preview-accounts"]);
const RUN_ID = /^[0-9a-f]{48}$/;
const MAX_DESCRIPTION_BYTES = 1024;

export type SandboxDescription = { instance: string; run: string; scenario: Scenario };

/** A description that passed, and the folders computed from its place. */
export type ValidatedSandbox = {
  description: SandboxDescription;
  /** The launch's private folder, which holds the description. */
  root: string;
  file: string;
  /** The look's home and working folder, and the web host's data folder. */
  home: string;
  cwd: string;
  appData: string;
};

type Entry = {
  isDirectory(): boolean;
  isFile(): boolean;
  uid: number;
  mode: number;
  nlink: number;
};

/** The only file system calls the boundary makes, so a test can count them. */
export type SandboxFiles = {
  /** An entry's metadata, never following a link; null when it isn't there. */
  lstat(path: string): Entry | null;
  realpath(path: string): string | null;
  /**
   * A small regular file's text, opened without following a link and checked
   * on the same descriptor: one link, this account's, within `maxBytes`.
   * Null otherwise.
   */
  read(path: string, maxBytes: number, uid: number | null): string | null;
};

export const nodeFiles: SandboxFiles = {
  lstat(path) {
    try {
      return lstatSync(path);
    } catch (error) {
      // Only "not there" is an answer; any other failure is not, and refuses.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  },
  realpath(path) {
    try {
      return realpathSync(path);
    } catch {
      return null;
    }
  },
  read(path, maxBytes, uid) {
    let fd: number;
    try {
      // Never through a link, and never waiting on something that isn't a regular file.
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
      return null;
    }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) return null;
      if (uid !== null && stat.uid !== uid) return null;
      const buffer = Buffer.alloc(Math.max(1, stat.size));
      const length = readSync(fd, buffer, 0, buffer.length, 0);
      return buffer.subarray(0, length).toString("utf8");
    } catch {
      return null;
    } finally {
      closeSync(fd);
    }
  },
};

/** A temporary root of the system's, by the names it goes by and its own canonical path. */
type TempRoot = { canonical: string; names: string[] };

/**
 * The system's temporary roots, whatever TMPDIR says: TMPDIR only chooses a
 * place inside one of them.
 */
export function systemTempRoots(platform: NodeJS.Platform): TempRoot[] {
  if (platform === "darwin")
    return [
      { canonical: "/private/tmp", names: ["/tmp", "/private/tmp"] },
      { canonical: "/private/var/folders", names: ["/var/folders", "/private/var/folders"] },
    ];
  if (platform === "linux")
    return [
      { canonical: "/tmp", names: ["/tmp"] },
      { canonical: "/var/tmp", names: ["/var/tmp"] },
    ];
  return [];
}

export type SandboxContext = {
  platform: NodeJS.Platform;
  /** The account's home, from the account (`accountHome`); null refuses. */
  home: string | null;
  /** This process's user, whose folders and files the run's must be. */
  uid: number | null;
  files?: SandboxFiles;
  roots?: TempRoot[];
};

export const within = (inner: string, outer: string) =>
  inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);

/** The folders from `top` (included) down to `path`'s parent. */
export function ancestorsBelow(top: string, path: string): string[] {
  const chain: string[] = [];
  for (let at = dirname(path); within(at, top); at = dirname(at)) {
    chain.unshift(at);
    if (at === top || dirname(at) === at) break;
  }
  return chain;
}

/**
 * A folder another account can't use to swap what lies below it: a real
 * folder, owned by this account or the system, and writable by its group or
 * others only when sticky (then only an entry's owner may rename or remove it).
 */
export function protectedAncestor(entry: Entry | null, uid: number | null): boolean {
  if (entry === null || !entry.isDirectory()) return false;
  if (uid === null) return true;
  if (entry.uid !== uid && entry.uid !== 0) return false;
  return (entry.mode & 0o022) === 0 || (entry.mode & 0o1000) !== 0;
}

/** A folder of this account's that only it can enter, not a link (its `lstat`). */
export const privateFolder = (entry: Entry | null, uid: number | null) =>
  entry !== null &&
  entry.isDirectory() &&
  (uid === null || (entry.uid === uid && (entry.mode & 0o077) === 0));

/**
 * The description at `path`, checked before anything in it is used: the
 * path absolute and normal, named `sandbox.json`, in a folder that is a real,
 * private folder of this account's below one of the system's temporary
 * roots, with no link on the way down from that root, outside the account's
 * home; the file a small regular file of this account's with one link, read
 * without following a link; its value exactly an instance, its run and a
 * scenario. Its `home` and `work` folders must be real private folders too.
 */
export function validateSandbox(path: string, context: SandboxContext): ValidatedSandbox {
  const files = context.files ?? nodeFiles;
  const home = context.home;
  if (home === null) throw new SetupRefusedError("home");
  if (!isAbsolute(path) || normalize(path) !== path || basename(path) !== SANDBOX_FILE)
    throw new SetupRefusedError("file");
  const root = dirname(path);
  const roots = context.roots ?? systemTempRoots(context.platform);
  // The folder's own path from the temporary root down, which must be its
  // canonical path: no link anywhere below the root, no "." or "..".
  let canonical: string | null = null;
  let tempRoot: string | null = null;
  for (const temp of roots) {
    const name = temp.names.find((candidate) => root.startsWith(candidate + sep));
    if (name === undefined) continue;
    if (files.realpath(temp.canonical) === temp.canonical) {
      canonical = temp.canonical + root.slice(name.length);
      tempRoot = temp.canonical;
    }
    break;
  }
  if (canonical === null || tempRoot === null || files.realpath(root) !== canonical)
    throw new SetupRefusedError("file");
  // Every folder from the temporary root down to the run folder's parent is one no other
  // account can replace a child of: owned by this account or the system, and writable by
  // neither its group nor others, unless sticky (as the temporary root itself is), where
  // only an entry's owner may rename it.
  for (const ancestor of ancestorsBelow(tempRoot, canonical)) {
    if (!protectedAncestor(files.lstat(ancestor), context.uid)) throw new SetupRefusedError("file");
  }
  const realHome = files.realpath(home) ?? home;
  if (within(canonical, realHome) || within(realHome, canonical) || within(canonical, home))
    throw new SetupRefusedError("home");
  if (!privateFolder(files.lstat(canonical), context.uid)) throw new SetupRefusedError("file");
  const folders = {
    home: join(canonical, "home"),
    cwd: join(canonical, "work"),
    appData: join(canonical, "app-data"),
  };
  for (const folder of Object.values(folders)) {
    if (!privateFolder(files.lstat(folder), context.uid)) throw new SetupRefusedError("file");
  }
  const text = files.read(join(canonical, SANDBOX_FILE), MAX_DESCRIPTION_BYTES, context.uid);
  if (text === null) throw new SetupRefusedError("file");
  return {
    description: parseDescription(text),
    root: canonical,
    file: join(canonical, SANDBOX_FILE),
    ...folders,
  };
}

/** Exactly `{ instance, run, scenario? }`, each of its shape; anything else refuses. */
export function parseDescription(text: string): SandboxDescription {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SetupRefusedError("file");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new SetupRefusedError("file");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => !["instance", "run", "scenario"].includes(key)))
    throw new SetupRefusedError("file");
  let instance: string;
  try {
    instance = validateInstanceName(record.instance);
  } catch {
    throw new SetupRefusedError("file");
  }
  if (FORBIDDEN_INSTANCES.has(instance)) throw new SetupRefusedError("file");
  if (typeof record.run !== "string" || !RUN_ID.test(record.run))
    throw new SetupRefusedError("file");
  // Left out means recorded; anything given, an explicit null too, must be one of the five.
  const scenario = Object.hasOwn(record, "scenario") ? record.scenario : "recorded";
  if (!SCENARIOS.includes(scenario as Scenario)) throw new SetupRefusedError("file");
  return { instance, run: record.run, scenario: scenario as Scenario };
}

/**
 * How this launch sets up on this computer, resolved before anything else
 * starts: a packaged app nothing automates looks at the real computer; a run
 * that must be sandboxed looks only in the description it names, checked
 * here, or nowhere; on Windows the look starts nothing at all. The
 * description is named by `--clawtrate-setup-sandbox=<file>`, or when that
 * switch has no value, by CLAWTRATE_SETUP_SANDBOX.
 */
export type SetupLaunch =
  | { kind: "production" }
  | { kind: "windows" }
  | { kind: "sandbox"; file: string; sandbox: ValidatedSandbox }
  | { kind: "refused"; error: SetupRefusedError };

export function resolveSetupLaunch(options: {
  packaged: boolean;
  env: NodeJS.ProcessEnv;
  switches: (name: string) => boolean;
  switchValue: (name: string) => string;
  context: SandboxContext;
}): SetupLaunch {
  if (!mustSandbox(options)) return { kind: "production" };
  if (options.context.platform === "win32") return { kind: "windows" };
  const file =
    options.switchValue("clawtrate-setup-sandbox") || options.env.CLAWTRATE_SETUP_SANDBOX || "";
  if (file === "") return { kind: "refused", error: new SetupRefusedError("missing") };
  try {
    return { kind: "sandbox", file, sandbox: validateSandbox(file, options.context) };
  } catch (error) {
    return {
      kind: "refused",
      error: error instanceof SetupRefusedError ? error : new SetupRefusedError("file"),
    };
  }
}
