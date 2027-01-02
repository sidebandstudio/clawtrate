// The Linux beta build's check of an installed package (.github/workflows/linux-beta.yml), before
// anything attests the packages. Run only on a disposable GitHub-hosted Linux runner of the
// package's architecture, under Xvfb: it installs the exact package with apt, as root, and starts
// the app as the package's menu entry starts it, with its sandbox, a data folder of its own and a
// debugging port. The menu entry must start the installed program and turn off no sandbox. A start
// with a debugging port is automated, so its engine runs the scripted agent
// (apps/desktop/src/engine/mode.ts): no agent program runs. The app must say it is on Beta, reading
// the Linux Beta feed's host alone, at <version> and built from <commit>, with its engine at the
// same version. dpkg must list the package for <arch>, with the program and the menu entry. The
// kernel must show each of the app's renderers in Chromium's sandbox. It writes what the app said
// to <out> as JSON, and to the step's outputs as `facts`.
//
//   xvfb-run -a node e2e-packaged/linux-beta/installed.ts --package <deb> --arch <amd64|arm64> \
//     --version <version> --commit <commit> --out <file>

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  ARCHITECTURES,
  LINUX_BETA_FEED_URL,
  PACKAGE,
  type Architecture,
  type InstalledFacts,
} from "../../apps/desktop/packaging/linux-beta.ts";
import { attach, ending, facts, stoppable, UPDATES, type Page } from "../windows-beta/app.ts";

/** The program the package installs, which its desktop entry starts. */
export const INSTALLED_APP = "/opt/Clawtrate/clawtrate";
/** The menu entry the package installs, which starts the app as a person does. */
export const DESKTOP_ENTRY = "/usr/share/applications/clawtrate.desktop";

/**
 * The words of the `Exec` line in a desktop entry's `[Desktop Entry]` group, or null when it has
 * none. The package's entry quotes nothing, so the words are split at spaces.
 */
export function desktopExec(text: string): string[] | null {
  let group = "";
  for (const line of text.split("\n")) {
    const header = /^\[(.+)\][ \t]*$/.exec(line);
    if (header) group = header[1]!;
    else if (group === "Desktop Entry" && /^Exec[ \t]*=/.test(line))
      return line
        .replace(/^Exec[ \t]*=[ \t]*/, "")
        .trim()
        .split(/[ \t]+/)
        .filter(Boolean);
  }
  return null;
}

/**
 * What makes the desktop entry start anything but the installed app with its sandbox, if anything:
 * it must start INSTALLED_APP, turn off no sandbox, and pass a link only after `--`.
 */
export function desktopProblems(exec: readonly string[] | null): string[] {
  if (!exec) return [`its menu entry has no Exec line`];
  const end = exec.indexOf("--");
  const flags = end === -1 ? exec.slice(1) : exec.slice(1, end);
  return [
    exec[0] !== INSTALLED_APP && `its menu entry starts ${exec[0] ?? "nothing"}`,
    ...flags
      .filter((word) =>
        /^--(no-sandbox|disable-setuid-sandbox|disable-seccomp-filter-sandbox)(=|$)/.test(word),
      )
      .map((word) => `its menu entry starts the app with ${word}`),
    flags.some((word) => word.startsWith("%")) && "its menu entry passes a link before --",
  ].filter((problem): problem is string => typeof problem === "string");
}

/** The words the desktop entry gives the app, without its program and with no link in place of %u. */
export function desktopArguments(exec: readonly string[]): string[] {
  return exec.slice(1).filter((word) => !/^%[a-zA-Z]$/.test(word));
}

/**
 * Why this computer is not a disposable GitHub-hosted Linux runner, in fixed words, or null when it
 * is. The check installs a package as root, so it runs nowhere else.
 */
export function runnerRefusal(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string | null {
  if (platform !== "linux") return "not Linux";
  if (env.GITHUB_ACTIONS !== "true") return "not GitHub Actions";
  if (env.RUNNER_ENVIRONMENT !== "github-hosted") return "not a GitHub-hosted runner";
  if (env.RUNNER_OS !== "Linux") return "not a Linux runner";
  return null;
}

/** The fields `dpkg-query` gives for the installed package, one line, separated by tabs. */
export const LISTED_FORMAT = "${Package}\\t${Version}\\t${Architecture}\\t${Status}\\n";

/** dpkg's record of an installed package. */
export interface Listed {
  package: string;
  version: string;
  arch: string;
  status: string;
}

/** `dpkg-query`'s line in LISTED_FORMAT, or null for anything else. */
export function parseListed(text: string): Listed | null {
  const fields = text.replace(/\n$/, "").split("\t");
  if (fields.length !== 4 || fields.some((field) => !field || field.includes("\n"))) return null;
  const [name, version, arch, status] = fields as [string, string, string, string];
  return { package: name, version, arch, status };
}

/** What the running app said of itself, as `facts` and its update snapshot give it. */
export interface Said {
  version: string | null;
  engineVersion: string;
  track: string | null;
  feedHost: string;
  commit: string | null;
}

/** What makes the installed app another than Beta <version> from <commit> for <arch>, if anything. */
export function installedProblems(
  expected: { version: string; arch: Architecture; commit: string },
  listed: Listed | null,
  said: Said,
): string[] {
  const feedHost = new URL(LINUX_BETA_FEED_URL).hostname;
  return [
    (listed?.package !== PACKAGE ||
      listed.version !== expected.version ||
      listed.arch !== expected.arch ||
      listed.status !== "install ok installed") &&
      (listed
        ? `dpkg lists ${listed.package} ${listed.version} for ${listed.arch} as "${listed.status}"`
        : `dpkg lists no ${PACKAGE}`),
    said.version !== expected.version && `it runs ${said.version}`,
    said.engineVersion !== expected.version && `its engine runs ${said.engineVersion}`,
    (said.track !== "nightly" || said.feedHost !== feedHost) &&
      `it reads ${said.feedHost || "no feed"} on ${said.track ?? "no one track"}, not Beta at ${feedHost} alone`,
    said.commit !== expected.commit && `it was built from ${said.commit ?? "no commit it names"}`,
  ].filter((problem): problem is string => typeof problem === "string");
}

/** What the check reads of a process in /proc: one of its files, or null once it is gone. */
export interface Proc {
  pids(): number[];
  read(pid: number, file: "stat" | "cmdline" | "status"): string | null;
}

const PROC: Proc = {
  pids: () =>
    readdirSync("/proc")
      .filter((name) => /^\d+$/.test(name))
      .map(Number),
  read: (pid, file) => {
    try {
      return readFileSync(`/proc/${pid}/${file}`, "utf8");
    } catch {
      return null;
    }
  },
};

/**
 * The parent's PID in /proc/<pid>/stat, or null. The process's name, in parentheses, may hold
 * spaces and parentheses, so the fields are those after the last ")": the state, then the parent.
 */
export function parentIn(stat: string): number | null {
  const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  return Number.isSafeInteger(ppid) && ppid >= 0 ? ppid : null;
}

/**
 * How the kernel confines a process, from /proc/<pid>/status: its seccomp mode (0 for none, 2 for a
 * filter) and its PID in each PID namespace from this one inward, two or more in a namespace of its
 * own.
 */
export function confinementIn(status: string): { seccomp: number | null; nspid: number[] } {
  const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(status)?.[1];
  const seccomp = field("Seccomp");
  return {
    seccomp: seccomp === undefined || !/^\d+$/.test(seccomp) ? null : Number(seccomp),
    nspid: (field("NSpid") ?? "").split(/\s+/).filter(Boolean).map(Number),
  };
}

/** A process under the app: its PID, its command line, and how the kernel confines it. */
export interface Confined {
  pid: number;
  command: string;
  seccomp: number | null;
  nspid: number[];
}

/**
 * `root` and every process under it, at any depth, as the kernel has them. Chromium starts its
 * renderers under its zygotes, not under the app.
 */
export function processTree(root: number, proc: Proc = PROC): Confined[] {
  const parents = new Map<number, number>();
  for (const pid of proc.pids()) {
    const stat = proc.read(pid, "stat");
    const ppid = stat === null ? null : parentIn(stat);
    if (ppid !== null) parents.set(pid, ppid);
  }
  const tree: Confined[] = [];
  const seen = new Set<number>();
  let level = parents.has(root) ? [root] : [];
  while (level.length) {
    for (const pid of level) {
      seen.add(pid);
      const command = proc.read(pid, "cmdline");
      const status = proc.read(pid, "status");
      if (command !== null && status !== null)
        tree.push({
          pid,
          command: command.replace(/\0+$/, "").replaceAll("\0", " "),
          ...confinementIn(status),
        });
    }
    const current = new Set(level);
    level = [...parents]
      .filter(([pid, ppid]) => current.has(ppid) && !seen.has(pid))
      .map(([pid]) => pid);
  }
  return tree;
}

/**
 * What says the app's renderers are not in Chromium's sandbox, if anything. Chromium confines each
 * renderer with a seccomp filter in a PID namespace of its own, whether user namespaces or the
 * setuid chrome-sandbox made it. So the app must have a renderer, no process of it may run with
 * --no-sandbox, and each renderer must have a filter and two PIDs or more. The main process, which
 * no sandbox holds, must read as neither, so the reading tells the two apart.
 */
export function sandboxProblems(tree: readonly Confined[], main: number): string[] {
  const renderers = tree.filter(({ command }) => /\s--type=renderer(\s|$)/.test(command));
  const app = tree.find(({ pid }) => pid === main);
  return [
    !renderers.length && "it has no renderer process",
    ...tree
      .filter(({ command }) => /\s--no-sandbox(\s|$)/.test(command))
      .map(({ pid }) => `its process ${pid} runs with --no-sandbox`),
    ...renderers
      .filter(({ seccomp, nspid }) => seccomp !== 2 || nspid.length < 2)
      .map(
        ({ pid, seccomp, nspid }) =>
          `its renderer ${pid} is not in the sandbox (seccomp ${seccomp ?? "unknown"}, ${nspid.length} PID namespaces)`,
      ),
    (app?.seccomp !== 0 || app.nspid.length !== 1) &&
      "its main process does not read as unconfined, so the reading can't tell a sandboxed renderer apart",
  ].filter((problem): problem is string => typeof problem === "string");
}

/**
 * Installs `deb` with apt, as root, as a person installs it: with what it depends on and what it
 * recommends. Then lists it as dpkg has it, with the files dpkg says it installed.
 */
function install(deb: string): { listed: Listed | null; files: string[] } {
  const ran = spawnSync(
    "sudo",
    ["env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "--yes", resolve(deb)],
    { stdio: "inherit", timeout: 900_000 },
  );
  if (ran.status !== 0)
    throw new Error(`apt-get did not install the package (${ran.status ?? ran.signal}).`);
  const query = (args: string[]) => {
    const answer = spawnSync("dpkg-query", args, { encoding: "utf8" });
    return answer.status === 0 ? answer.stdout : null;
  };
  const listed = query(["--show", `--showformat=${LISTED_FORMAT}`, PACKAGE]);
  const files = query(["--listfiles", PACKAGE]);
  return {
    listed: listed === null ? null : parseListed(listed),
    files: files === null ? [] : files.split("\n").filter(Boolean),
  };
}

interface Running {
  child: ChildProcess;
  page: Page;
}

/**
 * Starts the installed app with `userData` as its data folder and a debugging port, its output in
 * `log`, in a process group of its own, and opens its window's page once its bridge is there.
 */
async function launch(userData: string, log: string, entry: readonly string[]): Promise<Running> {
  const out = openSync(log, "w");
  let child: ChildProcess;
  try {
    // The check's own switches first, then the menu entry's words, which end with `--`.
    const args = [
      `--user-data-dir=${userData}`,
      "--remote-debugging-port=0",
      ...desktopArguments(entry),
    ];
    child = spawn(INSTALLED_APP, args, {
      stdio: ["ignore", out, out],
      detached: true,
    });
  } finally {
    closeSync(out);
  }
  // A start that fails says why in an event of its own, just after.
  const failed = new Promise<Error>((resolve) => child.once("error", resolve));
  if (child.pid === undefined)
    throw new Error(`The installed app did not start: ${(await failed).message}`);
  try {
    return { child, page: await attach(child, userData) };
  } catch (error) {
    await stop({ child, page: null });
    throw error;
  }
}

/**
 * Stops the app this run started, by the process group its start leads, while that start's ID is
 * still its: until Node has seen it end, it holds the process, so its ID names it alone.
 */
async function stop(running: { child: ChildProcess; page: Page | null }): Promise<void> {
  running.page?.close();
  const { child } = running;
  const signal = (name: NodeJS.Signals) => {
    if (!stoppable(child)) return;
    try {
      process.kill(-child.pid!, name);
    } catch {
      // Already gone.
    }
  };
  signal("SIGTERM");
  if ((await ending(child, 20_000)) !== null) return;
  signal("SIGKILL");
  if ((await ending(child, 5_000)) === null)
    console.error(`The installed app's process ${child.pid} did not end.`);
}

/** What the running app says of itself: `facts`, and the commit its update snapshot names. */
async function said(page: Page): Promise<Said> {
  const base = await facts(page);
  const commit = await page.evaluate<string | null>(
    `${UPDATES}.get().then((snapshot) => snapshot.build?.commit ?? null)`,
  );
  return { ...base, commit };
}

/** The last lines of the app's own output, for a start or a check that failed. */
function tail(log: string): string {
  try {
    return readFileSync(log, "utf8").split("\n").slice(-40).join("\n");
  } catch {
    return "";
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      package: { type: "string" },
      arch: { type: "string" },
      version: { type: "string" },
      commit: { type: "string" },
      out: { type: "string" },
    },
  });
  const arch = ARCHITECTURES.find((each) => each === values.arch);
  if (!values.package || !arch || !values.version || !values.commit || !values.out)
    throw new Error(
      "--package, --arch (amd64 or arm64), --version, --commit and --out are required",
    );
  const refusal = runnerRefusal(process.platform, process.env);
  if (refusal)
    throw new Error(
      `This check installs a package as root, so it runs only on a disposable GitHub-hosted Linux runner, and this is ${refusal}.`,
    );
  const expected = { version: values.version, arch, commit: values.commit };
  const { listed, files } = install(values.package);
  console.log(`dpkg lists ${JSON.stringify(listed)}`);
  if (!files.includes(INSTALLED_APP))
    throw new Error(`dpkg lists no ${INSTALLED_APP} among ${PACKAGE}'s files, so nothing starts.`);
  if (!files.includes(DESKTOP_ENTRY))
    throw new Error(
      `dpkg lists no ${DESKTOP_ENTRY} among ${PACKAGE}'s files, so the menu can't start it.`,
    );
  const entry = desktopExec(readFileSync(DESKTOP_ENTRY, "utf8"));
  const entryProblems = desktopProblems(entry);
  if (entryProblems.length)
    throw new Error(
      `The app installed for ${arch} can't start as it should: ${entryProblems.join("; ")}.`,
    );
  const folder = mkdtempSync(join(tmpdir(), "clawtrate-installed-"));
  const log = join(folder, "app.log");
  let running: Running;
  try {
    running = await launch(join(folder, "data"), log, entry!);
  } catch (error) {
    console.error(`The installed app's output:\n${tail(log)}`);
    throw error;
  }
  let seen: Said;
  let tree: Confined[];
  try {
    seen = await said(running.page);
    tree = processTree(running.child.pid!);
  } catch (error) {
    console.error(`The installed app's output:\n${tail(log)}`);
    throw error;
  } finally {
    await stop(running);
  }
  console.log(`the installed app says ${JSON.stringify(seen)}`);
  const renderers = tree.filter(({ command }) => /\s--type=renderer(\s|$)/.test(command));
  console.log(
    `its renderers: ${JSON.stringify(renderers.map(({ pid, seccomp, nspid }) => ({ pid, seccomp, nspid })))}`,
  );
  writeFileSync(
    values.out,
    JSON.stringify({ ...seen, listed, renderers: renderers.length }, null, 2) + "\n",
  );
  const problems = [
    ...installedProblems(expected, listed, seen),
    ...sandboxProblems(tree, running.child.pid!),
  ];
  if (problems.length)
    throw new Error(
      `The app installed for ${arch} is not Beta ${expected.version}: ${problems.join("; ")}.`,
    );
  const recorded: InstalledFacts = {
    version: seen.version!,
    engineVersion: seen.engineVersion,
    track: seen.track!,
    feedHost: seen.feedHost,
    commit: seen.commit!,
  };
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `facts=${JSON.stringify(recorded)}\n`);
}

if (import.meta.main) await main();
