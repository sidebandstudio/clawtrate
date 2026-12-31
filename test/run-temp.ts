// Each unit run's own temporary folder (#866). Vitest runs this once per run, before any test
// file: it makes one folder in the system's temporary folder and points the workers' (and
// every program they start) at it through TMPDIR, TMP and TEMP. When the run ends it removes
// the folder, whatever the tests did, so nothing piles up across runs; a run that is killed
// leaves this one folder, which a run a day later removes.
//
// On Linux the folder is in memory when there is room (#5608): some tests wait for hundreds of
// flushes to the disk, one after another, and a CI runner's disk can stall for seconds. In memory a
// flush returns at once. A small shell outlives a killed run and removes the folder, so memory
// doesn't wait for a later run; when the shell was killed too, a run an hour later removes it.
// Set TMPDIR to keep the folder on a disk. One line says which it is.
//
// It is also the check that tests clean up after themselves. When every test passed, what is
// left in the folder, but for the caches tools keep there under fixed names, fails the run
// with each entry's name and the files that name its prefix. When a test failed, or the run
// ran no test (`vitest list` collects files without running their hooks), it says nothing.
// Nor does it when a name filter (`-t`) left a whole file unrun: that file's hooks never ran,
// so what it made while it was collected is still there, and the run did nothing wrong.
// A program a test starts with an environment of its own, without TMPDIR, writes outside it.
import { execFileSync, spawn } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

/** Kept by tools under the same name in every run: jiti's and Node's compile caches. */
export const TOOL_CACHES = new Set(["jiti", "node-compile-cache"]);
/**
 * The two files Windows PowerShell writes as it starts, to learn whether scripts may run from there,
 * and takes away again. One stopped in between leaves them, as an engine does that closes while its
 * folder helper still starts (`hold-windows.ts`). No test can take them away: only PowerShell knows
 * their names, the end of which it makes up.
 */
const POLICY_TEST = /^__PSScriptPolicyTest_[a-z0-9]{8}\.[a-z0-9]{3}\.psm?1$/;
/** Short, because it lengthens every temporary path and some, a Unix socket's for one, have a length limit. */
const PREFIX = "ctu-";
const ENV_NAMES = ["TMPDIR", "TMP", "TEMP"];
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Linux's memory disk, and what `statfs` calls one. */
const MEMORY_DISK = "/dev/shm";
const TMPFS = 0x01021994;
const GB = 2 ** 30;
/** Free on the memory disk, and in the machine's memory, before a run keeps its folder there. */
const ROOM = { disk: 2 * GB, memory: 4 * GB };

/** What decides whether a run's folder can be in memory. */
export interface Machine {
  platform: string;
  /** The temporary folder the environment names, if it names one. */
  chosen: string | undefined;
  /** The memory disk's kind and free bytes; nothing when it isn't there. */
  disk: { type: number; free: number } | undefined;
  /** The bytes of memory this process can still get. */
  memory: number;
}

/** Why the run's folder can't be in memory; nothing when it can. */
export function whyOnDisk({ platform, chosen, disk, memory }: Machine): string | undefined {
  if (platform !== "linux") return "only Linux has a memory disk to use";
  if (chosen) return "the environment names it";
  if (disk?.type !== TMPFS) return `${MEMORY_DISK} is not a memory disk`;
  if (disk.free < ROOM.disk) return `${MEMORY_DISK} has only ${megabytes(disk.free)} free`;
  if (memory < ROOM.memory) return `only ${megabytes(memory)} of memory is free`;
  return undefined;
}

function thisMachine(): Machine {
  const { TMPDIR, TMP, TEMP } = process.env;
  const there = process.platform === "linux" && existsSync(MEMORY_DISK);
  const found = there ? statfsSync(MEMORY_DISK) : undefined;
  return {
    platform: process.platform,
    chosen: TMPDIR || TMP || TEMP,
    disk: found && { type: found.type, free: found.bavail * found.bsize },
    memory: process.availableMemory(),
  };
}

const megabytes = (bytes: number) => `${Math.round(bytes / 2 ** 20)} MB`;

export default function setup(
  project: TestProject,
  memoryDisk = MEMORY_DISK,
  machine: () => Machine = thisMachine,
): () => void {
  const parent = tmpdir();
  pruneRuns(parent);
  // Before the look at how much room there is: a killed run's folder may be what takes it.
  // Memory is scarcer than a disk, so an hour is enough there.
  if (existsSync(memoryDisk)) pruneRuns(memoryDisk, Date.now(), HOUR_MS);
  const facts = machine();
  let why = whyOnDisk(facts);
  let root: string | undefined;
  if (why === undefined) {
    try {
      root = folderIn(memoryDisk);
    } catch (error) {
      why = `${memoryDisk} can't be used: ${String(error)}`;
    }
  }
  const inMemory = root === undefined ? undefined : heldInMemory(root, memoryDisk);
  const folder = root ?? mkdtempSync(join(parent, `${PREFIX}${process.pid}-`));
  const note = why ?? `${megabytes(facts.disk!.free)} free`;
  // On standard error, so that a report on standard output stays whole.
  console.warn(
    `The run's temporary folder is ${inMemory ? "in memory" : "on disk"}: ${folder} (${note})`,
  );
  const before = ENV_NAMES.map((name) => [name, process.env[name]] as const);
  for (const name of ENV_NAMES) process.env[name] = folder;
  return () => {
    try {
      if (inMemory)
        console.warn(`${memoryDisk} held at most ${megabytes(inMemory.most())} during the run`);
      if (passed(project)) {
        const left = leftBehind(folder);
        if (left.length) throw new Error(leftMessage(folder, left, project.config.root));
      }
    } finally {
      // Put back first: a watch session that restarts runs set-up again in this process.
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      try {
        removeFolder(folder);
        inMemory?.done();
      } catch (error) {
        // A file a process still holds (on Windows) keeps it; a run a day later removes it.
        console.warn(`The run's temporary folder ${folder} stays: ${String(error)}`);
      }
    }
  };
}

/** A run's folder on the memory disk. Throws when a program can't be written there and started. */
function folderIn(memoryDisk: string): string {
  const root = mkdtempSync(join(memoryDisk, `${PREFIX}${process.pid}-`));
  try {
    const program = join(root, "program");
    writeFileSync(program, "", { mode: 0o700 });
    // Refused on a disk mounted `noexec`, as a container's can be.
    accessSync(program, constants.X_OK);
    rmSync(program);
    return root;
  } catch (error) {
    removeFolder(root);
    throw error;
  }
}

/** Watches how much the memory disk holds, and has the run's folder removed if the run is killed. */
function heldInMemory(root: string, memoryDisk: string): { most: () => number; done: () => void } {
  const done = removeWhenGone(root);
  let most = 0;
  const look = () => {
    const { blocks, bfree, bsize } = statfsSync(memoryDisk);
    most = Math.max(most, (blocks - bfree) * bsize);
    return most;
  };
  look();
  const timer = setInterval(look, 500).unref();
  return {
    most: look,
    done: () => {
      clearInterval(timer);
      done();
    },
  };
}

/**
 * Removes `root` once this process is gone, however it ended. A shell in a session of its own waits
 * on a pipe that only this process holds. It tries for some seconds, as programs the tests started
 * can still write there. Returns the call that sends the shell away.
 */
export function removeWhenGone(root: string): () => void {
  const script =
    'read -r _; for _ in 1 2 3 4 5; do chmod -R u+rwX "$1"; rm -rf -- "$1"; sleep 1; done';
  const shell = spawn("/bin/sh", ["-c", script, "sh", root], {
    cwd: "/",
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  // Without a shell, a run a day later removes the folder.
  shell.on("error", () => {});
  shell.stdin.on("error", () => {});
  shell.unref();
  (shell.stdin as unknown as { unref: () => void }).unref();
  return () => void shell.kill("SIGKILL");
}

/** True when the run ran tests, every one of them passed, and no name filter left a file unrun. */
export function passed(project: TestProject): boolean {
  const { state } = project.vitest;
  if (state.getUnhandledErrors().length > 0 || state.getCountOfFailedTests() > 0) return false;
  const modules = state.getTestModules();
  const unrun = modules.some((each) => each.state() === "skipped");
  if (project.config.testNamePattern && unrun) return false;
  return (
    modules.every((each) => each.state() === "passed" || each.state() === "skipped") &&
    modules.some((each) => [...each.children.allTests("passed")].length > 0)
  );
}

/** What tests left in a run's folder. */
export function leftBehind(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (each) => !TOOL_CACHES.has(each.name) && !(each.isFile() && POLICY_TEST.test(each.name)),
    )
    .map(({ name }) => name)
    .sort();
}

/** The failure for entries left in `root`, by prefix, with the tracked files that name each prefix. */
export function leftMessage(root: string, left: string[], checkout: string): string {
  const byPrefix = new Map<string, string[]>();
  for (const name of left) {
    const prefix = /^(.+[-_.])[A-Za-z0-9]{6}$/.exec(name)?.[1] ?? name;
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), name]);
  }
  const lines = [...byPrefix].flatMap(([prefix, names]) => {
    const files = namedIn(checkout, prefix);
    const where = files.length ? `named in ${files.join(", ")}` : "no tracked file names it";
    const held = heldIn(join(root, names[0]!));
    return [
      `  ${names.length} × ${prefix} (${names[0]}): "${prefix}" is ${where}`,
      ...(held === null ? [] : [`    ${names[0]} holds ${held}`]),
    ];
  });
  return [
    `Tests passed but left ${left.length} ${left.length === 1 ? "entry" : "entries"} in the run's temporary folder (${root}):`,
    ...lines,
    "Remove what a test makes when the test ends, pass or fail: `tempDir` (test/temp-dir.ts) does that for a folder.",
  ].join("\n");
}

/**
 * The files a folder left behind holds, up to five, by their path inside it: when two tests use one
 * prefix, they tell which test made it. Null for anything but a folder. A link is named and never
 * opened, so nothing outside the folder is listed and a link back into it can't loop; a folder that
 * can't be read is passed over.
 */
function heldIn(dir: string): string | null {
  try {
    if (!lstatSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  const named: string[] = [];
  let more = 0;
  const walk = (at: string) => {
    let names: string[];
    try {
      names = readdirSync(join(dir, at)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(at, name);
      let folder: boolean;
      try {
        folder = lstatSync(join(dir, path)).isDirectory();
      } catch {
        continue;
      }
      if (folder) walk(path);
      else if (named.length < 5) named.push(path);
      else more += 1;
    }
  };
  walk("");
  if (named.length === 0) return "no file";
  return more > 0 ? `${named.join(", ")} and ${more} more` : named.join(", ");
}

function namedIn(checkout: string, prefix: string): string[] {
  try {
    const out = execFileSync(
      "git",
      ["grep", "-l", "-F", "-e", `"${prefix}`, "-e", `'${prefix}`, "-e", `\`${prefix}`],
      {
        cwd: checkout,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    // Not this check's own test, which names prefixes as examples.
    const files = out.split("\n").filter((file) => file && !file.startsWith("test/run-temp"));
    return files.length > 5 ? [...files.slice(0, 5), `${files.length - 5} more`] : files;
  } catch {
    return []; // git grep exits 1 when nothing matches, and there may be no git at all
  }
}

/** Removes the folders of earlier runs that are older than `age`, a day, and whose process is gone. */
export function pruneRuns(parent: string, now = Date.now(), age = DAY_MS): void {
  for (const name of readdirSync(parent)) {
    // Only what `setup` makes: a folder named by `mkdtemp`, never a file or a link of that name.
    const pid = Number(new RegExp(`^${PREFIX}(\\d+)-[A-Za-z0-9]{6}$`).exec(name)?.[1]);
    if (!pid || alive(pid)) continue;
    const dir = join(parent, name);
    try {
      const stat = lstatSync(dir);
      if (stat.isDirectory() && now - stat.mtimeMs > age) removeFolder(dir);
    } catch {
      // Removed by another run at the same moment.
    }
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Removes a folder and everything in it, also folders a test made unreadable or unwritable. */
export function removeFolder(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // A folder a test locked (`chmod 000`) stops the removal; unlock everything and try again.
    giveBack(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Makes every folder under `path` the owner's to read, enter and change again. */
function giveBack(path: string): void {
  if (!lstatSync(path).isDirectory()) return;
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) giveBack(join(path, name));
}
