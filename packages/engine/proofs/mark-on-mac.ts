// Marking a device as the owner's own from the administrator's Terminal, once with the real parts:
// a Mac's own accounts, `ssh`, `sudo` and a terminal, and the packaged engine. It runs on a
// GitHub-hosted runner, which is thrown away afterwards, and nowhere else: it makes an account and
// turns Remote Login on, so it refuses any other computer before it does anything.
// `.github/workflows/mark-proof.yml` runs it: `mark-on-mac.ts <the engine's tarball>`.
//
// The runner's own account stands for the person's other computer. The engine is in a new
// administrator's home, and a device made with the engine's own client is paired with it. The line
// is the one the app shows (`markLine`), run by a shell in a terminal, with the password, the codes
// and the answers typed into it.
//
// Each step prints one line saying what it proved; the first that does not hold ends the run with
// one line saying why, and a failing exit. The password and the codes are made up here, masked
// before they are used, and never printed.
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  createEngineClient,
  type EngineClient,
  type EngineSocket,
} from "../../engine-client/src/index.ts";
import { markLine } from "../../machines/src/mark.ts";
import { MARK_WORDS } from "../src/devices/mark-words.ts";

/** The administrator the engine runs as, made for this run. */
const ACCOUNT = "markproof";
const PERSON_HOME = join("/Users", ACCOUNT);
const ENGINE_HOME = join(PERSON_HOME, ".clawtrate-engine");
const LAUNCHER = join(PERSON_HOME, ".local", "bin", "clawtrate-engine");
const DEVICE = "Proof device";
/** The host a device is paired for: a name nothing resolves, sent only as the `Host` header. */
const PAIR_HOST = "proof.example";
/** How long a prompt, an answer or a start may take. */
const WAIT_MS = 30_000;

class NotProven extends Error {}

const proved = (line: string): void => console.log(`proved: ${line}`);
const said = (line: string): void => console.log(`seen: ${line}`);
function hold(condition: unknown, why: string): asserts condition {
  if (!condition) throw new NotProven(why);
}

const secrets: string[] = [];
/** Has GitHub hide `secret` in this run's log, before anything uses it. */
function masked(secret: string): string {
  console.log(`::add-mask::${secret}`);
  secrets.push(secret);
  return secret;
}
const withoutSecrets = (text: string): string =>
  secrets.reduce((left, secret) => left.replaceAll(secret, "(hidden)"), text);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `probe`'s first answer that is not undefined. */
async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
): Promise<T> {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new NotProven(`${what} did not happen within ${WAIT_MS / 1000} s`);
    await sleep(100);
  }
}

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a program with `input` as its standard input, ended by its own handle if it takes too long. */
function run(
  command: string,
  args: readonly string[],
  input: string | Uint8Array = "",
): Promise<Ran> {
  return new Promise((resolve) => {
    // Every account may be in this folder, unlike the runner's own.
    const child = spawn(command, [...args], { cwd: "/" });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const timer = setTimeout(() => child.kill("SIGKILL"), 2 * WAIT_MS);
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    };
    child.once("error", () => done(null));
    child.once("close", done);
  });
}

/** What a command that must succeed printed. */
async function must(what: string, running: Promise<Ran>): Promise<string> {
  const { code, stdout, stderr } = await running;
  hold(code === 0, `${what} failed (${code}): ${withoutSecrets(stderr || stdout).trim()}`);
  return stdout;
}

/** The runner's account runs `sudo` without a password; the one made here must not. */
const asRoot = (args: readonly string[], input?: string) =>
  run("/usr/bin/sudo", ["-n", ...args], input);
const THEIRS = ["-n", "-u", ACCOUNT, "-H"];
const asPerson = (args: readonly string[], input?: string | Uint8Array) =>
  run("/usr/bin/sudo", [...THEIRS, ...args], input);

// ---------------------------------------------------------------------------------------------
// The computer the engine lives on.

async function makeAdministrator(password: string): Promise<void> {
  // The password goes in on standard input: `sudo` writes each command it runs in the system's log.
  const add =
    'IFS= read -r p && exec /usr/sbin/sysadminctl -addUser "$0" -fullName "$0" -password "$p" -admin';
  await must("making the account", asRoot(["/bin/sh", "-c", add, ACCOUNT], `${password}\n`));
  if (!existsSync(PERSON_HOME))
    await must("making its home", asRoot(["/usr/sbin/createhomedir", "-c", "-u", ACCOUNT]));
  await must(
    "finding it among the administrators",
    run("/usr/sbin/dseditgroup", ["-o", "checkmember", "-m", ACCOUNT, "admin"]),
  );
  // GitHub's runners let every administrator use `sudo` with no password. This one is asked for it,
  // as on any other Mac: the last rule that matches counts, and this folder's are read last.
  const rule = join("/etc/sudoers.d", `zz-${ACCOUNT}`);
  await must(
    "having sudo ask the account for its password",
    asRoot(
      ["/bin/sh", "-c", 'umask 227 && cat > "$0" && exec /usr/sbin/visudo -cf "$0"', rule],
      `${ACCOUNT} ALL = (ALL) PASSWD: ALL\n`,
    ),
  );
  const free = await asPerson(["/usr/bin/sudo", "-n", "-k", "/usr/bin/true"]);
  hold(free.code !== 0, "this runner's sudo still asks the new account for no password");
  proved("a new administrator is there, and sudo asks it for its password");
}

const remoteLoginAnswers = (): Promise<true | undefined> =>
  new Promise((resolve) => {
    const socket = createConnection({ host: "localhost", port: 22 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(undefined));
  });

/** Turns Remote Login on, and lets the runner's account in as the new one with a key of its own. */
async function remoteLogin(): Promise<void> {
  if (!(await remoteLoginAnswers())) {
    const set = await asRoot(["/usr/sbin/systemsetup", "-setremotelogin", "on"]);
    said(`systemsetup -setremotelogin on: ${set.code} ${(set.stdout || set.stderr).trim()}`);
    if (!(await remoteLoginAnswers())) {
      await asRoot(["/bin/launchctl", "enable", "system/com.openssh.sshd"]);
      const plist = "/System/Library/LaunchDaemons/ssh.plist";
      const loaded = await asRoot(["/bin/launchctl", "bootstrap", "system", plist]);
      said(`launchctl bootstrap of Remote Login: ${loaded.code} ${loaded.stderr.trim()}`);
    }
  }
  await until("Remote Login's answer", remoteLoginAnswers);
  // The list of who may sign in, where this Mac keeps one.
  const allowed = "com.apple.access_ssh";
  if ((await run("/usr/sbin/dseditgroup", ["-o", "read", allowed])).code === 0)
    await must(
      "letting the account sign in",
      asRoot(["/usr/sbin/dseditgroup", "-o", "edit", "-a", ACCOUNT, "-t", "user", allowed]),
    );

  const key = join(mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "mark-")), "key");
  await must(
    "making a key",
    run("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]),
  );
  const authorize = 'umask 077 && mkdir -p "$HOME/.ssh" && cat >> "$HOME/.ssh/authorized_keys"';
  await must(
    "giving the account the key",
    asPerson(["/bin/sh", "-c", authorize], readFileSync(`${key}.pub`)),
  );
  const mine = join(homedir(), ".ssh");
  mkdirSync(mine, { recursive: true, mode: 0o700 });
  const hostKeys = await must("reading the host's key", run("/usr/bin/ssh-keyscan", ["localhost"]));
  appendFileSync(join(mine, "known_hosts"), hostKeys, { mode: 0o600 });
  appendFileSync(
    join(mine, "config"),
    `\nHost localhost\n  User ${ACCOUNT}\n  IdentityFile ${key}\n  IdentitiesOnly yes\n`,
    { mode: 0o600 },
  );
  const who = await must(
    "signing in over ssh",
    run("/usr/bin/ssh", ["-o", "BatchMode=yes", "--", "localhost", "/usr/bin/id -un"]),
  );
  hold(who.trim() === ACCOUNT, "ssh localhost signs in as another account");
  proved("Remote Login is on, and ssh localhost signs in as that administrator");
}

/** The running `serve`: `sudo`, which hands a signal on to it. */
let serving: ChildProcess | undefined;

/** Lays the package out in the account's home as an install does, and starts `serve` there. */
async function startEngine(tarball: string): Promise<number> {
  const install = `set -eu
umask 077
program="$HOME/.clawtrate-engine/program"
mkdir -p "$program/proof" "$HOME/.local/bin"
tar -xzf - --strip-components 1 -C "$program/proof"
ln -s proof "$program/current"
ln -s "$program/current/bin/clawtrate-engine" "$HOME/.local/bin/clawtrate-engine"`;
  await must("installing the engine", asPerson(["/bin/sh", "-c", install], readFileSync(tarball)));
  const serve = spawn("/usr/bin/sudo", [...THEIRS, LAUNCHER, "serve"], { cwd: "/" });
  serving = serve;
  let printed = "";
  serve.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
  serve.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
  const port = await until("serve's start", () => {
    hold(serve.exitCode === null, `serve ended: ${printed.trim()}`);
    return /listens on 127\.0\.0\.1:(\d+)\./.exec(printed)?.[1];
  });
  hold(
    printed.includes(`The engine is running in ${ENGINE_HOME}.`),
    "serve runs in another home than that administrator's",
  );
  proved(`the packaged engine runs as that administrator, in ${ENGINE_HOME}`);
  return Number(port);
}

/** A device made with the engine's own client, paired with a code from the engine's `pair`. */
async function pairDevice(port: number): Promise<EngineClient> {
  const printed = await must("pair", asPerson([LAUNCHER, "pair", "--host", PAIR_HOST]));
  const code = /^Code: (\S+)$/m.exec(printed)?.[1];
  hold(code !== undefined, "pair printed no code");
  const client = createEngineClient({
    pair: { code: masked(code), name: DEVICE },
    onPaired: () => {},
    open: (url) => new WebSocket(url, { headers: { host: PAIR_HOST } }) as unknown as EngineSocket,
  });
  void client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  await until("the device's pairing", () => {
    const { status, error } = client.state.connection;
    hold(status !== "error", `the device was refused: ${error?.code}`);
    return status === "connected" ? true : undefined;
  });
  proved("a second device is paired with it");
  return client;
}

// ---------------------------------------------------------------------------------------------
// The person's terminal.

/** Runs its arguments in a terminal of their own: what they print comes out, what goes in is typed. */
const IN_TERMINAL = `
import os, pty, select, sys
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
while True:
    ready = select.select([terminal, 0], [], [])[0]
    if terminal in ready:
        try:
            shown = os.read(terminal, 4096)
        except OSError:
            shown = b""
        if not shown:
            break
        os.write(1, shown)
    if 0 in ready:
        typed = os.read(0, 4096)
        if not typed:
            break
        os.write(terminal, typed)
os.close(terminal)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

class Terminal {
  readonly #child: ChildProcessWithoutNullStreams;
  #shown = "";
  #read = 0;
  #ended: number | null | undefined;

  constructor(line: string) {
    this.#child = spawn("/usr/bin/python3", ["-c", IN_TERMINAL, "/bin/zsh", "-f", "-c", line], {
      cwd: "/",
      env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TERM: "xterm-256color" },
    });
    this.#child.stdout.setEncoding("utf8").on("data", (text: string) => (this.#shown += text));
    this.#child.stderr.setEncoding("utf8").on("data", (text: string) => (this.#shown += text));
    this.#child.stdin.on("error", () => {});
    this.#child.once("close", (code) => (this.#ended = code));
  }

  /** Waits for `text` after what was read before. */
  async shows(text: string): Promise<void> {
    await until(`"${text.trim()}" in the terminal`, () => {
      const at = this.#shown.indexOf(text, this.#read);
      if (at !== -1) {
        this.#read = at + text.length;
        return true;
      }
      hold(this.#ended === undefined, `the terminal ended before "${text.trim()}"`);
      return undefined;
    }).catch((error: unknown) => {
      if (error instanceof NotProven)
        error.message += `; it showed:\n${withoutSecrets(this.#shown)}`;
      throw error;
    });
  }

  type(text: string): void {
    this.#child.stdin.write(`${text}\r`);
  }

  /** The line's own exit. */
  async exit(): Promise<number | null> {
    await until("the line's end", () => (this.#ended === undefined ? undefined : true));
    return this.#ended!;
  }
}

// ---------------------------------------------------------------------------------------------
// The mark.

async function marking(device: EngineClient, password: string): Promise<void> {
  const ends: string[] = [];
  device.onMarkEnded((end) => ends.push(String(end)));
  const isMine = async () =>
    ((await device.call("device.owner.get", {})) as { mine: boolean }).mine;

  /** The device asks, and the line it then shows runs in a terminal, up to the first question. */
  const asked = async () => {
    const answer = (await device.call("device.owner.ask", {})) as Record<string, unknown>;
    const code = masked(String(answer.code));
    hold(answer.terminal === "yes", `the engine says of the terminal: ${String(answer.terminal)}`);
    hold(answer.program === LAUNCHER, "the engine names another program than that home's launcher");
    const line = markLine(answer.program, "localhost");
    hold(line !== null, "the app makes no line for that program");
    const terminal = new Terminal(line);
    await terminal.shows("Password:");
    terminal.type(password);
    await terminal.shows(MARK_WORDS.typeCode);
    return { code, terminal };
  };
  /** The code typed, up to the question about the device. */
  const named = async () => {
    const { code, terminal } = await asked();
    terminal.type(code);
    await terminal.shows(`“${DEVICE}”`);
    await terminal.shows(MARK_WORDS.question(DEVICE, false));
    return terminal;
  };
  const ended = async (why: string) => {
    const end = await until("the end of the device's request", () => ends.shift());
    hold(end === why, `the device was told "${end}" and not "${why}"`);
  };

  hold(!(await isMine()), "the device is marked before anything was typed");

  const no = await named();
  const roots = await asRoot(["/bin/test", "-e", "/var/root/.clawtrate-engine"]);
  hold(roots.code !== 0, "an engine's home was made in root's home");
  proved(
    "the line asks for the password, then the engine in that administrator's home names the device",
  );
  no.type("n");
  await no.shows(MARK_WORDS.nothingChanged);
  hold((await no.exit()) === 0, "the line failed after n");
  await ended("declined");
  hold(!(await isMine()), "the device is marked after n");
  proved("n changes nothing");

  const { code, terminal } = await asked();
  // As long as a code and made of the same letters, but not it.
  const wrong = masked((code.startsWith("A") ? "B" : "A") + code.slice(1));
  for (let left = 2; left >= 0; left -= 1) {
    terminal.type(wrong);
    await terminal.shows(MARK_WORDS.noneWaiting);
    if (left > 0) await terminal.shows(MARK_WORDS.typeCode);
  }
  hold((await terminal.exit()) !== 0, "the line did not fail after three wrong codes");
  await ended("wrong");
  hold(!(await isMine()), "the device is marked after three wrong codes");
  proved("three wrong codes end it, and nothing changed");

  const yes = await named();
  yes.type("y");
  await yes.shows(MARK_WORDS.marked(DEVICE));
  hold((await yes.exit()) === 0, "the line failed after y");
  await ended("marked");
  hold(await isMine(), "the engine doesn't say the device is marked after y");
  proved("y marks the device");
}

// ---------------------------------------------------------------------------------------------

/** Why this computer is not one the proof may run on; undefined on a GitHub-hosted Mac. */
function notARunner(): string | undefined {
  const { env, platform } = process;
  if (env.GITHUB_ACTIONS !== "true") return "not GitHub Actions";
  if (env.RUNNER_ENVIRONMENT !== "github-hosted") return "not a GitHub-hosted runner";
  if (platform !== "darwin" || env.RUNNER_OS !== "macOS") return "not a macOS runner";
  if (userInfo().username !== "runner") return "not the runner's own account";
  if (homedir() !== join("/Users", "runner")) return "not the runner's own home";
  if (existsSync(PERSON_HOME)) return "the account it makes is there already";
  return undefined;
}

async function main(): Promise<void> {
  const refused = notARunner();
  const tarball = process.argv[2];
  if (refused !== undefined || tarball === undefined) {
    console.error(`refusing to run: ${refused ?? "it needs the engine's tarball"}`);
    process.exitCode = 1;
    return;
  }
  try {
    const password = masked(`p${randomBytes(18).toString("hex")}`);
    await makeAdministrator(password);
    await remoteLogin();
    const device = await pairDevice(await startEngine(tarball));
    await marking(device, password);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.log(`not proven: ${withoutSecrets(why)}`);
    if (!(error instanceof NotProven) && error instanceof Error)
      console.log(withoutSecrets(error.stack ?? ""));
    process.exitCode = 1;
  } finally {
    if (serving?.pid !== undefined) await asRoot(["/bin/kill", String(serving.pid)]);
  }
}

await main();
process.exit();
