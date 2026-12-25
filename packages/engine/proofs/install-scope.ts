// What an agent's install would do on Linux if its start ran in a scope of its own, apart from the
// engine's service: answered on a computer that is thrown away after one run, a GitHub-hosted
// runner, and nowhere else. It refuses any other computer before it does anything.
// `.github/workflows/install-scope.yml` runs it. No agent is installed and none is run: the
// installers are scripts of this proof's own.
//
// The service is the engine's own unit as `service install` writes it, with a stand-in (this file,
// `--stand-in`) for the engine: it starts what it is asked to, as the engine starts an installer.
//
// 1. Where the installer runs, and which variables it gets.
// 2. Its exit codes, with and without the scope.
// 3. The service started again in the middle of an install, with and without the scope; and stopped
//    for good, as removing it does.
// 4. A person who logs out during an install, with lingering off.
//
// A line starting `proved:` held; one starting `seen:` is a fact it noticed and did not check.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import { INSTALL_LOCKS, installLaunch, LOCK_BUSY } from "../src/agents/install.ts";
import { SYSTEMD_UNIT } from "../src/service.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const BIN = join(ROOT, "packages", "engine", "src", "bin.ts");
const FLOCK = INSTALL_LOCKS.linux!;

class NotProven extends Error {}
const proved = (line: string): void => console.log(`proved: ${line}`);
const said = (line: string): void => console.log(`seen: ${line}`);
function hold(condition: unknown, why: string): asserts condition {
  if (!condition) throw new NotProven(why);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `probe`'s first answer that is not undefined, asked until `ms` have passed. */
async function until<T>(
  what: string,
  ms: number,
  probe: () => Promise<T | undefined> | T | undefined,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new NotProven(`${what} did not happen within ${ms / 1000} s`);
    await sleep(100);
  }
}

interface End {
  code: number | null;
  signal: string | null;
}
/** Runs a program to its end, with its output read. */
function run(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<End & { out: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.once("error", () => resolve({ code: null, signal: null, out: "could not be started" }));
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, out: out.trim() });
    });
  });
}

const newFolder = (name: string): string =>
  mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), `${name}-`));
/** A file written whole before it has its name. */
function put(path: string, text: string): void {
  writeFileSync(`${path}.part`, text);
  renameSync(`${path}.part`, path);
}
const text = (path: string): string | undefined =>
  existsSync(path) ? readFileSync(path, "utf8").trim() : undefined;

// ---------------------------------------------------------------------------------------------
// The engine's stand-in: each `<id>.ask` in `folder` is a start, made as the engine makes it.

async function standIn(folder: string): Promise<never> {
  for (;;) {
    for (const name of readdirSync(folder).filter((each) => each.endsWith(".ask"))) {
      const path = join(folder, name);
      const launch = JSON.parse(readFileSync(path, "utf8")) as ProgramLaunch;
      renameSync(path, `${path}ed`);
      const at = path.replace(/\.ask$/, "");
      const child = spawn(launch.command, [...launch.args], {
        cwd: launch.cwd,
        env: { ...launch.env },
        stdio: ["ignore", "ignore", "ignore"],
        detached: false,
      });
      put(`${at}.pid`, String(child.pid));
      child.once("exit", (code, signal) => put(`${at}.end`, JSON.stringify({ code, signal })));
    }
    await sleep(50);
  }
}

// ---------------------------------------------------------------------------------------------

const uid = process.getuid!();
const RUNTIME = `/run/user/${uid}`;

/** The start an install has now, for a script of this proof's own in place of an installer. */
const plain = (lockFile: string, script: string): ProgramLaunch =>
  installLaunch(
    FLOCK,
    { url: "", hosts: [], env: {}, lock: "", starts: "" },
    lockFile,
    script,
    homedir(),
    "en_US.UTF-8",
  );
/** The same start in a scope of its own, with the one variable `systemd-run` needs for it. */
const scoped = (lockFile: string, script: string): ProgramLaunch => {
  const { command, args, env, cwd } = plain(lockFile, script);
  return {
    command: "/usr/bin/systemd-run",
    args: ["--user", "--scope", "--collect", "--quiet", "--", command, ...args],
    env: { ...env, XDG_RUNTIME_DIR: RUNTIME },
    cwd,
  };
};
const WAYS = [
  ["in the service, as now", plain],
  ["in a scope of its own", scoped],
] as const;

/** The folder the stand-in is asked in. */
let asks = "";
let next = 0;

/** Has the service's program start `launch`. */
async function start(launch: ProgramLaunch) {
  const at = join(asks, String((next += 1)));
  put(`${at}.ask`, JSON.stringify(launch));
  const pid = Number(await until("the start", 10_000, () => text(`${at}.pid`)));
  return {
    pid,
    ended: (): End | undefined => {
      const end = text(`${at}.end`);
      return end === undefined ? undefined : (JSON.parse(end) as End);
    },
  };
}

/** A script in a folder of its own, with a lock file there; `body` is given the folder. */
function installer(body: (folder: string) => string) {
  const folder = newFolder("installer");
  const script = join(folder, "install.sh");
  writeFileSync(script, body(folder));
  return { folder, script, lock: join(folder, "install.lock") };
}
/** One that runs for `seconds` under the pid it writes first, then leaves `done`. */
const long = (seconds: number) => (folder: string) =>
  `echo $$ > ${folder}/pid\nfor _ in $(seq ${seconds * 10}); do sleep 0.1; done\ntouch ${folder}/done\n`;

const running = (folder: string): Promise<string> =>
  until("the installer's start", 10_000, () => text(join(folder, "pid")) || undefined);

/** What the lock answers one who tries it: 0 is free, `LOCK_BUSY` is held. */
const tried = async (lockFile: string): Promise<number | null> =>
  (await run(FLOCK.tool, [...FLOCK.flags, lockFile, "/usr/bin/true"])).code;

const systemctl = async (...args: string[]): Promise<string> => {
  const ran = await run("systemctl", ["--user", ...args]);
  hold(ran.code === 0, `systemctl --user ${args.join(" ")} failed: ${ran.out}`);
  return ran.out;
};
const servicePid = async (): Promise<number> =>
  Number(await systemctl("show", SYSTEMD_UNIT, "--property=MainPID", "--value"));

/** The engine's own unit, with the stand-in for its program, running. */
async function service(): Promise<void> {
  asks = newFolder("asks");
  const home = join(newFolder("service"), "home");
  const made = await run(process.execPath, [BIN, "service", "install", "--home", home]);
  hold(made.code === 0, `service install failed: ${made.out}`);
  const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  const file = join(config, "systemd", "user", SYSTEMD_UNIT);
  const unit = readFileSync(file, "utf8");
  const program = [process.execPath, import.meta.filename, "--stand-in", asks];
  const runner = `"GITHUB_ACTIONS=true" "RUNNER_ENVIRONMENT=${process.env.RUNNER_ENVIRONMENT}"`;
  const changed = unit.replace(
    /^ExecStart=.*$/m,
    `Environment=${runner}\nExecStart=${program.map((word) => `"${word}"`).join(" ")}`,
  );
  hold(changed !== unit, "the unit names no program");
  writeFileSync(file, changed);
  await systemctl("daemon-reload");
  await systemctl("restart", SYSTEMD_UNIT);
  said(
    `the unit, but for its program: ${unit
      .split("\n")
      .filter((line) => /^(Type|Restart|OOMPolicy|KillMode)/.test(line))
      .join(" ")}`,
  );
}

/** 1. */
async function whereItRuns(): Promise<void> {
  const owned = statSync(RUNTIME);
  hold(owned.uid === uid && owned.isDirectory(), `${RUNTIME} isn't this account's own folder`);
  said(`${RUNTIME} belongs to this account, with mode ${(owned.mode & 0o777).toString(8)}`);
  const names: string[][] = [];
  for (const [way, launchOf] of WAYS) {
    const { folder, script, lock } = installer(
      (at) =>
        `cat /proc/self/cgroup > ${at}/group\nenv | cut -d= -f1 | sort | tr '\\n' ' ' > ${at}/names\nprintf %s "$XDG_RUNTIME_DIR" > ${at}/runtime\nps -o pid=,comm= -p $PPID > ${at}/parent\n`,
    );
    const { pid, ended } = await start(launchOf(lock, script));
    const end = await until("its end", 20_000, ended);
    hold(end.code === 0, `the script ended with ${end.code ?? end.signal}`);
    const group = text(join(folder, "group"))!;
    const own = group.includes(`/${SYSTEMD_UNIT}`);
    hold(own === (launchOf === plain), `the installer ran in ${group}`);
    if (launchOf === scoped) hold(group.endsWith(".scope"), `the installer ran in ${group}`);
    const [parent, name] = text(join(folder, "parent"))!.split(/\s+/);
    hold(
      Number(parent) === pid && name === "flock",
      `the program started is ${pid}, and the script's parent is ${name} ${parent}`,
    );
    proved(
      `${way}: the installer runs in ${group.split("/").at(-1)}; the service's program started ${pid}, which is flock itself`,
    );
    const runtime = text(join(folder, "runtime"));
    hold(runtime === (launchOf === scoped ? RUNTIME : ""), `XDG_RUNTIME_DIR is ${runtime}`);
    names.push(text(join(folder, "names"))!.split(" "));
    said(`${way}: the variables its script sees: ${names.at(-1)!.join(" ")}`);
  }
  const more = names[1]!.filter((name) => !names[0]!.includes(name));
  said(
    `the scope adds ${more.join(" and ")}, and leaves out ${names[0]!.filter((name) => !names[1]!.includes(name)).join(" and ") || "none"}`,
  );
}

/** 2. */
async function exitCodes(): Promise<void> {
  const cases = [
    ["a script that ends well", "exit 0\n", 0],
    ["one that fails", "exit 1\n", 1],
    ["one ended by SIGTERM", "kill -TERM $$\n", 143],
    ["one ended by SIGKILL", "kill -KILL $$\n", 137],
  ] as const;
  for (const [way, launchOf] of WAYS) {
    for (const [what, body, wanted] of cases) {
      const { script, lock } = installer(() => body);
      const { ended } = await start(launchOf(lock, script));
      const { code, signal } = await until("its end", 20_000, ended);
      hold(code === wanted, `${way}, ${what} answered ${code ?? signal}, not ${wanted}`);
    }
    const { folder, script, lock } = installer(long(4));
    const held = await start(launchOf(lock, script));
    await running(folder);
    const second = await start(launchOf(lock, script));
    const { code } = await until("the second's end", 10_000, second.ended);
    hold(code === LOCK_BUSY, `${way}, a held lock answered ${code}`);
    const first = await until("the first's end", 20_000, held.ended);
    hold(first.code === 0, `${way}, the first install ended with ${first.code ?? first.signal}`);
    proved(
      `${way}: ${cases.map(([what, , wanted]) => `${what} answers ${wanted}`).join(", ")}, and a held lock ${LOCK_BUSY}`,
    );
  }
}

/** 3. */
async function restarted(): Promise<void> {
  for (const [way, launchOf] of WAYS) {
    const { folder, script, lock } = installer(long(12));
    await start(launchOf(lock, script));
    const pid = await running(folder);
    const before = await servicePid();
    await systemctl("reset-failed", SYSTEMD_UNIT);
    await systemctl("restart", SYSTEMD_UNIT);
    const after = await servicePid();
    hold(after > 0 && after !== before, `the service was not started again: ${before}, ${after}`);
    const answered = await tried(lock);
    if (launchOf === plain) {
      hold(!existsSync(`/proc/${pid}`) && answered === 0, "the installer outlived the service");
      hold(!existsSync(join(folder, "done")), "the installer had ended before the restart");
      proved(`${way}: the service started again ends the installer, and its lock is free`);
      continue;
    }
    hold(
      existsSync(`/proc/${pid}`) && answered === LOCK_BUSY,
      `after the restart the lock answered ${answered}, and the installer ${existsSync(`/proc/${pid}`) ? "runs" : "is gone"}`,
    );
    // The service's new program finds it held as well, by the same start.
    const again = await start(launchOf(lock, script));
    const { code } = await until("the second press's end", 10_000, again.ended);
    hold(code === LOCK_BUSY, `a second press after the restart answered ${code}`);
    await until("the installer's own end", 30_000, () =>
      existsSync(join(folder, "done")) ? true : undefined,
    );
    await until("the lock's release", 5_000, async () =>
      (await tried(lock)) === 0 ? true : undefined,
    );
    proved(
      `${way}: the service started again, ${before} as ${after}, leaves the installer running and its lock held (${LOCK_BUSY}, also for the same start again); it ends by itself, and then the lock is free`,
    );
  }
}

/** 3, and the service stopped for good: `service uninstall` begins with this very command. */
async function removed(): Promise<void> {
  const { folder, script, lock } = installer(long(8));
  await start(scoped(lock, script));
  const pid = await running(folder);
  await systemctl("disable", "--now", SYSTEMD_UNIT);
  hold((await servicePid()) === 0, "the service still runs");
  const answered = await tried(lock);
  hold(existsSync(`/proc/${pid}`) && answered === LOCK_BUSY, `the lock answered ${answered}`);
  await until("the installer's own end", 30_000, () =>
    existsSync(join(folder, "done")) ? true : undefined,
  );
  proved(
    `in a scope of its own: the service stopped and disabled leaves the installer running and its lock held (${LOCK_BUSY}), until it ends by itself`,
  );
}

/** What the system says of the second account, for a step that did not hold; none before there is one. */
let facts = async (): Promise<void> => {};

/** 4. A second account, made here, whose only session is a login of its own. */
async function loggedOut(): Promise<void> {
  const name = "proof-person";
  const sudo = async (...args: string[]) => run("sudo", ["-n", ...args]);
  const done = async (...args: string[]) => {
    const ran = await sudo(...args);
    hold(ran.code === 0, `${args.slice(0, 2).join(" ")} failed: ${ran.out}`);
    return ran.out;
  };
  // Its home begins empty: the runner's own template for one holds gigabytes of tools.
  const empty = newFolder("skel");
  await done("useradd", "--create-home", "--skel", empty, "--shell", "/bin/bash", name);
  const theirs = Number(await done("id", "-u", name));
  const home = `/home/${name}`;
  const runtime = `/run/user/${theirs}`;
  // Not `sudo -u`, which could open a session of theirs.
  const own = [`--reuid=${name}`, `--regid=${name}`, "--init-groups"];
  const as = (...args: string[]) =>
    sudo(
      "setpriv",
      ...own,
      "env",
      "-i",
      `HOME=${home}`,
      "PATH=/usr/bin:/bin",
      `XDG_RUNTIME_DIR=${runtime}`,
      ...args,
    );
  /** Run by a service of the account's own, as the engine would be; it answers with its code. */
  const within = (...args: string[]) =>
    as("systemd-run", "--user", "--wait", "--pipe", "--quiet", "--collect", "--", ...args);
  /** The same start with the variables the engine gives it and no others, as `scoped` does. */
  const scope = [
    ...["/usr/bin/env", "-i", `HOME=${home}`, "LANG=en_US.UTF-8", "PATH=/usr/bin:/bin"],
    ...[`XDG_RUNTIME_DIR=${runtime}`, "/usr/bin/systemd-run"],
    ...["--user", "--scope", "--collect", "--quiet", "--"],
  ];
  const take = [FLOCK.tool, ...FLOCK.flags, `${home}/install.lock`, "/bin/bash"];

  const login = async () => {
    await done(
      ...["systemd-run", "--quiet", "--collect", "--unit=proof-login"],
      ...["--property=PAMName=login", `--property=User=${name}`, "/usr/bin/sleep", "600"],
    );
    await until("the login's user manager", 30_000, async () =>
      (await as("systemctl", "--user", "is-active", "default.target")).code === 0
        ? true
        : undefined,
    );
    const session = await sudo("systemctl", "is-active", "proof-login.service");
    hold(session.out === "active", `the login is ${session.out} right after it began`);
  };
  facts = async () => {
    const answers = [
      await sudo("systemctl", "status", "--no-pager", "--lines=20", "proof-login.service"),
      await as("systemctl", "--user", "status", "--no-pager", "--lines=0", "proof-service.service"),
      await sudo("journalctl", "--no-pager", "--output=cat", "--lines=60", `_UID=${theirs}`),
      await sudo("loginctl", "user-status", "--no-pager", "--lines=0", name),
      await sudo("ls", "-la", home),
    ];
    for (const { code, out } of answers)
      for (const line of [`(answered ${code})`, ...out.split("\n")]) said(`  ${line}`);
  };
  const none = await as(...scope, "/usr/bin/true");
  hold(none.code !== 0, "a scope started for an account that isn't logged in");
  said(
    `with no session, systemd-run --user --scope answers ${none.code}: ${none.out.split("\n")[0]}`,
  );

  await login();
  const linger = await done("loginctl", "show-user", name, "--property=Linger", "--value");
  hold(linger === "no", `lingering is ${linger} for the new account`);
  // The runner's image names its own account's folder for everyone: a wrong one, left as it is.
  const named = await within("/usr/bin/printenv", "XDG_RUNTIME_DIR");
  const from = await run("grep", ["-n", "^XDG_RUNTIME_DIR", "/etc/environment"]);
  said(`the account's own services are given XDG_RUNTIME_DIR=${named.out}; its own is ${runtime}`);
  said(`in /etc/environment: ${from.out || "no such line"}`);
  const works = await within(...scope, "/usr/bin/true");
  hold(works.code === 0, `with a session, a scope answers ${works.code}: ${works.out}`);
  proved(
    `with a session of the account's own, and lingering off, a scope starts by ${runtime}, whatever its services are given`,
  );

  const folder = newFolder("logout");
  const files = {
    "install.sh": `trap 'echo SIGTERM > ${home}/signal; exit 143' TERM\necho $$ > ${home}/pid\nfor _ in $(seq 1200); do sleep 0.1; done\ntouch ${home}/done\n`,
    "service.sh": `echo $$ > ${home}/service\n${[...scope, ...take, `${home}/install.sh`].join(" ")} &\nwait\nsleep 600\n`,
  };
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(join(folder, file), body);
    await done("install", "-o", name, "-m", "0600", join(folder, file), join(home, file));
  }
  const made = await as(
    ...["systemd-run", "--user", "--quiet", "--unit=proof-service", "/bin/bash"],
    `${home}/service.sh`,
  );
  hold(made.code === 0, `the service of the new account did not start: ${made.out}`);
  const theirsText = async (file: string): Promise<string | undefined> => {
    const read = await sudo("cat", join(home, file));
    return read.code === 0 && read.out !== "" ? read.out : undefined;
  };
  const pid = await until("the new account's installer's start", 10_000, () => theirsText("pid"));
  const group = readFileSync(`/proc/${pid}/cgroup`, "utf8").trim();
  hold(group.endsWith(".scope"), `the installer of the new account runs in ${group}`);
  const main = await theirsText("service");
  hold(existsSync(`/proc/${main}`), "the service of the new account doesn't run");

  const out = Date.now();
  await done("systemctl", "stop", "proof-login.service");
  const seconds = () => `${((Date.now() - out) / 1000).toFixed(1)} s`;
  const ended = await until("the installer's end", 60_000, () =>
    existsSync(`/proc/${pid}`) ? undefined : true,
  ).catch(() => false);
  if (!ended) {
    said(`logged out with lingering off: the installer still runs ${seconds()} later`);
    return;
  }
  await until("the end of the account's own service", 15_000, () =>
    existsSync(`/proc/${main}`) ? undefined : true,
  );
  const signal = (await theirsText("signal")) ?? "a signal it can't see";
  hold((await theirsText("done")) === undefined, "the installer had come to its own end");
  proved(
    `logged out with lingering off: the installer in its scope is ended by ${signal}, ${seconds()} after the logout, and so is the account's own service`,
  );
  await login();
  const free = await within(...scope, ...take, "-c", "exit 0");
  hold(free.code === 0, `at the next login the lock answers ${free.code}: ${free.out}`);
  proved("at the next login the lock is free, by the same start in a scope");
  await done("systemctl", "stop", "proof-login.service");
}

/** Why this computer is not one the proof may run on; undefined on a GitHub-hosted Linux runner. */
function notARunner(env: NodeJS.ProcessEnv): string | undefined {
  if (env.GITHUB_ACTIONS !== "true") return "not GitHub Actions";
  if (env.RUNNER_ENVIRONMENT !== "github-hosted") return "not a GitHub-hosted runner";
  if (process.platform !== "linux") return "not Linux";
  const user = userInfo().username;
  if (user !== "runner") return "not the runner's own account";
  if (realpathSync(homedir()) !== join("/home", user)) return "not the runner's own home";
  return undefined;
}

async function main(): Promise<void> {
  try {
    said((await run("systemctl", ["--version"])).out.split("\n")[0]!);
    await service();
    await whereItRuns();
    await exitCodes();
    await restarted();
    await removed();
    await loggedOut();
  } catch (error) {
    console.log(`not proven: ${error instanceof Error ? error.message : String(error)}`);
    if (!(error instanceof NotProven) && error instanceof Error) console.log(error.stack);
    await facts();
    process.exitCode = 1;
  }
}

const refused = notARunner(process.env);
if (refused !== undefined) {
  console.error(`refusing to run: ${refused}`);
  process.exit(1);
}
if (process.argv[2] === "--stand-in") await standIn(process.argv[3]!);
await main();
process.exit();
