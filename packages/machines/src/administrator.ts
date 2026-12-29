// One fixed step on another computer that takes its administrator's password: the command the app
// runs there over SSH, and what is said to it. The computer comes first. `ssh` takes only the keys
// it was known here by (`keysKnown`), and over that connection the computer says its engine's id and
// key and the account `ssh` signed in as. All of that is no secret, so its engine also signs the app's
// own word, with the SSH keys of the computer it runs on (`mark-proof.ts` of the engine): a computer in
// between could pass the word on, but has none of those keys. This is asked before a person is asked
// for a password (`whoIsThere`), and again on the connection the password goes over, where anything
// else ends it. Only then is `sudo` run there, at the app's word. The password goes to it on standard
// input, and only where it asks for a password in its own sign-in module's words: where it asks
// nothing, something else, or where that can't be told, it is never sent. What follows is the step's own
// (`AdministratorStep`), and each step is written in this package (`mark.ts`), never given by a page
// or an engine.
import { type Box, boxNamed } from "./box.ts";
import { callOptions, isName, isWhole, USER_PATTERN } from "./checks.ts";
import { ENGINE_ID_PATTERN, KEY_PATTERN, STATUS_TIMEOUT_MS } from "./connect.ts";
import { KNOWN_TIMEOUT_MS, lookedUpAs, settingsOf, SSH_FAILED, sshFailure } from "./reach.ts";
import { ADMINISTRATOR_SCRIPT, lastJsonObject, scriptCommand, WHO_SCRIPT } from "./scripts.ts";
import type { Answer, StopSignal, Transport } from "./transport.ts";

/** How long a step may take: `sudo` waits a few seconds after a wrong password. */
export const STEP_MS = 60_000;

/** How long a line of `sudo`'s without an end stands before it is a question, not a part of one. */
export const QUESTION_MS = 1_000;

/**
 * What `sudo` asks for a password with there. It is given `Password: ` as its prompt, with a space at
 * the end (`ADMINISTRATOR_SCRIPT`), and for a prompt of just that kind it shows what a sign-in module
 * asks in the module's own words: a Mac's asks for the password as `Password:`. Its prompt with the
 * space stands there only where an administrator set `passprompt_override`, and then over every question,
 * a code's too (`use_pam_prompt` of `sudo`'s `auth/pam.c`; `proofs/mark-on-mac.ts` tries it).
 */
const ASKS_PASSWORD = "Password:";
const CANT_TELL = "Password: ";

/** What to do next with a command's standard input. Bytes given to send are the transport's to clear. */
export interface Say {
  readonly send?: string | Uint8Array;
  /** Nothing more is said: standard input is closed, and the command ends by itself. */
  readonly end?: true;
  /** Asked again, with `quiet`, once nothing more was printed for this long. */
  readonly quietMs?: number;
}

/** Runs one command on a computer over SSH, as `Transport.run` does, and answers it as it goes. */
export interface Talks {
  /**
   * `hears` is given all of both outputs each time there is more. The bytes it answers with are
   * written to the command's standard input and then overwritten. Nothing is kept or logged.
   */
  talk(
    name: string,
    command: string,
    options: {
      timeoutMs: number;
      /** As `RunOptions.keys`. */
      keys: readonly string[];
      signal?: StopSignal;
      hears: (heard: { stdout: string; stderr: string; quiet?: true }) => Say;
    },
  ): Promise<Answer>;
}

/** An engine by its id and its key's pin, as this device knows it, and this device's id there. */
export interface KnownEngine {
  readonly engineId: string;
  readonly key: string;
  readonly deviceId: string;
}

/**
 * And its computer: the account `ssh` signs in as, whose password `sudo` asks for, and the
 * known-hosts lines that hold keys its engine signed for.
 */
export interface KnownThere extends KnownEngine {
  readonly account: string;
  readonly keys: readonly string[];
}

/**
 * The SSH keys of the engine's computer, as `proof` names them, once that engine signed it for this device
 * and word; null for anything else. The host gives it (`provenMark` of the engine): this package has no
 * crypto of its own.
 */
export type Signed = (
  proof: unknown,
  said: { engineId: string; key: string; deviceId: string; word: string },
) => readonly string[] | null;

/** What the engine takes as a word: made for one connection. */
const isWord = (word: string) => /^[a-z0-9-]{32,64}$/.test(word);
/** As the engine makes a device's id. */
const isDeviceId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);

interface Said extends Omit<KnownEngine, "deviceId"> {
  readonly account: string;
  /** The program to run is the one the app installs there. */
  readonly ours: boolean;
  readonly proof: unknown;
}

/** What the script said of who is there: undefined until it is all said, null when it says less. */
function whoSaid(stdout: string): Said | null | undefined {
  const [, account, program, status] =
    /^account=(.*)\nprogram=(.*)\nengine=(.*)\n/m.exec(stdout) ?? [];
  if (account === undefined || status === undefined) return undefined;
  const { engineId, key, proof } = lastJsonObject(status) ?? {};
  return USER_PATTERN.test(account) &&
    typeof engineId === "string" &&
    ENGINE_ID_PATTERN.test(engineId) &&
    typeof key === "string" &&
    KEY_PATTERN.test(key)
    ? { account, engineId, key, ours: program === "ours", proof }
    : null;
}

/** The key's part of a known-hosts line, as an engine names the keys of its computer. */
const keyIn = (line: string) => line.split(" ").slice(1, 3).join(" ");

/**
 * Why that isn't the computer of the engine `known`, or the lines of `keys` that its engine signed for,
 * with `word` made for this connection.
 */
function proven(
  said: Said,
  known: KnownEngine,
  word: string,
  keys: readonly string[],
  signed: Signed,
): readonly string[] | "key-changed" | "other-program" | "unproven" {
  if (said.engineId !== known.engineId || said.key !== known.key) return "key-changed";
  if (!said.ours) return "other-program";
  const { engineId, key, deviceId } = known;
  const named = signed(said.proof, { engineId, key, deviceId, word }) ?? [];
  const its = keys.filter((line) => named.includes(keyIn(line)));
  return its.length > 0 ? its : "unproven";
}

const keyChanged = (stderr: string): boolean => {
  const failure = sshFailure(stderr);
  return "hostKey" in failure && failure.hostKey === true;
};

/** One line of a known host: its name or hash, and one key. A line with a marker has more. */
const KNOWN_LINE = /^(@\S+ )?(\S+ \S+ [A-Za-z0-9+/]+={0,2})(?:\s.*)?$/;

/**
 * The lines the person's known hosts have for `box`, each with one key and none that was taken back.
 * `unproven`: it is known another way, by an authority's key or one a program gives. Every file is read,
 * as one may take back what another has. On another port than 22 a host nobody noted with its port is
 * known by its name alone, as `ssh` does it.
 */
async function keysKnown(
  box: Box,
  signal: StopSignal | undefined,
): Promise<readonly string[] | "unproven" | "failed"> {
  const settings = await settingsOf(box, signal);
  if (settings === null) return "failed";
  if (!settings.plainKeys) return "unproven";
  const { host, port } = lookedUpAs(settings);
  const found: { marker: string; line: string }[] = [];
  for (const at of port === 22 ? [port] : [port, 22]) {
    if (found.length > 0) break;
    for (const file of settings.knownHostsFiles) {
      const held = await box.known(host, at, [file], callOptions(KNOWN_TIMEOUT_MS, signal));
      if (!isWhole(held) || held.code > 1) return "failed";
      if (held.code === 1) continue;
      for (const each of held.stdout.split(/\r?\n/)) {
        const [, marker = "", line] = KNOWN_LINE.exec(each) ?? [];
        if (line !== undefined && !each.startsWith("#")) found.push({ marker, line });
      }
    }
  }
  if (found.length === 0) return "failed";
  const revoked = found
    .filter(({ marker }) => marker === "@revoked ")
    .map(({ line }) => keyIn(line));
  const lines = found
    .filter(({ marker, line }) => marker === "" && !revoked.includes(keyIn(line)))
    .map(({ line }) => line);
  return lines.length > 0 ? lines : "unproven";
}

/**
 * Whether `name` leads to the computer of the engine `known`, the account `ssh` signs in as there, and
 * the known-hosts lines a password's connection takes. `program`: what a step would run there, as that
 * engine says. `word`: made for this look alone. `key-changed`: another host key, or another engine.
 * `other-program`: it isn't the program the app installs there. `unproven`: nothing shows that this is
 * that engine's own computer.
 */
export async function whoIsThere(
  transport: Transport,
  name: string,
  known: KnownEngine,
  program: string,
  { word, signed, signal }: { word: string; signed: Signed; signal?: StopSignal },
): Promise<
  | { kind: "there"; account: string; keys: readonly string[] }
  | { kind: "key-changed" | "other-program" | "unproven" | "failed" }
> {
  const box = boxNamed(transport, name);
  if (box === null || !isWord(word) || !isDeviceId(known.deviceId)) return { kind: "failed" };
  const keys = await keysKnown(box, signal);
  if (typeof keys === "string") return { kind: keys };
  const answer = await box.run(scriptCommand(WHO_SCRIPT, [program, word, known.deviceId]), {
    ...callOptions(STATUS_TIMEOUT_MS, signal),
    keys,
  });
  if (!isWhole(answer)) return { kind: "failed" };
  if (answer.code === SSH_FAILED)
    return { kind: keyChanged(answer.stderr) ? "key-changed" : "failed" };
  const said = whoSaid(answer.stdout);
  if (said === undefined || said === null) return { kind: "failed" };
  const its = proven(said, known, word, keys, signed);
  return typeof its === "string"
    ? { kind: its }
    : { kind: "there", account: said.account, keys: its };
}

/** One step, for one run. */
export interface AdministratorStep<T> {
  /** The command `sudo` runs there. */
  readonly words: readonly string[];
  /** What the command prints first: from here on it is the command that hears, not `sudo`. */
  readonly opens: string;
  /** What to say, given the whole lines printed after that, each time there is more. */
  hears(lines: readonly string[]): Say;
  /** It was told to do it: from here on a stop comes too late. */
  readonly sent: boolean;
  /** What it came to, read once the command ended; null when it did nothing. */
  answer(): T | null;
}

/**
 * Why a step did nothing. `unasked`: `sudo` there asked for no password, and none was sent.
 * `asks-more`: it wanted something other than that password, or more than it. `cant-tell`: what it
 * wanted can't be told, and none was sent. `key-changed`: another host key, engine or account answered,
 * and it was sent nothing. `other-program`: nor was it where the program isn't the one the app
 * installs, and `unproven`: nor where nothing showed that this is that engine's own computer.
 */
export type StepFailed =
  | "wrong"
  | "not-administrator"
  | "asks-more"
  | "cant-tell"
  | "unasked"
  | "key-changed"
  | "other-program"
  | "unproven"
  | "stopped"
  | "failed";

export type StepEnd<T> =
  | { kind: "answered"; answer: T }
  | { kind: Exclude<StepFailed, "asks-more"> }
  /** `given`: the password had been sent by then. */
  | { kind: "asks-more"; given: boolean };

/** `sudo`'s own words, in English as the line asks for, after a password that wasn't right. */
const WRONG = ["incorrect password attempt", "Sorry, try again."];
/** For a user who may not run it. */
const NOT_ADMINISTRATOR = ["is not in the sudoers file", "is not allowed to", "may not run sudo"];
/** And for a question it can't ask here. */
const CANNOT_ASK = ["must have a tty", "terminal is required", "password is required"];

const holds = (text: string, phrases: readonly string[]) =>
  phrases.some((phrase) => text.includes(phrase));

/** The line for the shell there: `words`, the program first, run once it was told `word`. */
export const administratorLine = (
  [program = "", ...words]: readonly string[],
  word: string,
  deviceId: string,
): string => scriptCommand(ADMINISTRATOR_SCRIPT, [program, word, deviceId, ...words]);

/** The last line of what was printed, still without its end. */
const lastLine = (text: string) => text.slice(text.lastIndexOf("\n") + 1);

/**
 * Runs `step` on `name`, once it has shown to be `known`. `password`: its bytes with the line's end,
 * used once. `word`: made for this run alone. `allowed`: whether the person still waits for it. `on`: told
 * as the password goes, and once `sudo` has taken it and runs the step.
 */
export async function asAdministrator<T>(
  ssh: Talks,
  name: string,
  step: AdministratorStep<T>,
  {
    known,
    password,
    word,
    signed,
    allowed,
    on,
    signal,
  }: {
    known: KnownThere;
    password: Uint8Array;
    word: string;
    signed: Signed;
    allowed: () => boolean;
    on?: (what: "given" | "accepted") => void;
    signal?: StopSignal;
  },
): Promise<StepEnd<T>> {
  if (!isName(name) || !isWord(word) || !isDeviceId(known.deviceId)) return { kind: "failed" };
  /** Whose turn it is: the computer's to show itself, `sudo`'s before the password and after it, the step's. */
  const now: {
    at: "who" | "start" | "password" | "step";
    over: StepFailed | "done" | "asked-again" | null;
  } = { at: "who", over: null };
  const over = (how: NonNullable<typeof now.over>): Say => {
    now.over = how;
    return { end: true };
  };
  /** How much of its errors there was when `sudo` was told to run, and then when it had the password. */
  let from = 0;
  const hears: Parameters<Talks["talk"]>[2]["hears"] = ({ stdout, stderr, quiet }) => {
    if (now.over !== null) return {};
    if (!step.sent && !allowed()) return over("stopped");
    if (now.at === "who") {
      const who = whoSaid(stdout);
      if (who === undefined) return {};
      // No engine answers there now: it may have stopped since the look.
      if (who === null) return over("failed");
      if (who.account !== known.account) return over("key-changed");
      const its = proven(who, known, word, known.keys, signed);
      if (typeof its === "string") return over(its);
      // `ssh` took one of these: each has to be a key of that engine's computer.
      if (its.length !== known.keys.length) return over("unproven");
      now.at = "start";
      from = stderr.length;
      return { send: `${word}\n` };
    }
    const opened = stdout.indexOf(step.opens);
    if (now.at !== "step" && opened === -1) {
      const since = stderr.slice(from);
      // The script ends whatever line stood there before `sudo` runs: until then nothing is `sudo`'s.
      if (now.at === "start" && !since.includes("\n")) return {};
      const line = lastLine(since);
      if (line.trim() === "") return {};
      // A question ends no line, and may come in parts.
      if (!quiet) return { quietMs: QUESTION_MS };
      if (now.at === "password")
        // One try for each password given: `sudo` hears no second one.
        return over(line === ASKS_PASSWORD ? "asked-again" : "asks-more");
      if (line !== ASKS_PASSWORD) return over(line === CANT_TELL ? "cant-tell" : "asks-more");
      now.at = "password";
      from = stderr.length;
      on?.("given");
      return { send: password };
    }
    // It runs with no password asked: what is sent now would not go to `sudo`.
    if (now.at === "start") return over("unasked");
    if (now.at === "password") {
      now.at = "step";
      on?.("accepted");
    }
    const lines = stdout.slice(opened + step.opens.length).split("\n");
    lines.pop();
    const say = step.hears(lines);
    return say.end ? over("done") : say;
  };
  const line = administratorLine(step.words, word, known.deviceId);
  const { code, stderr, timedOut } = await ssh.talk(name, line, {
    timeoutMs: STEP_MS,
    keys: known.keys,
    ...(signal && { signal }),
    hears,
  });
  const given = now.at === "password" || now.at === "step";
  const failed = (kind: StepFailed): StepEnd<T> =>
    kind === "asks-more" ? { kind, given } : { kind };
  // Asked again after a wrong password, `sudo` says that it was wrong. Without that it is another
  // question, in the words of the first.
  if (now.over === "asked-again") return failed(holds(stderr, WRONG) ? "wrong" : "asks-more");
  if (now.over !== null && now.over !== "done") return failed(now.over);
  const answer = now.at === "step" ? step.answer() : null;
  if (answer !== null) return { kind: "answered", answer };
  if (now.at === "step") return { kind: allowed() ? "failed" : "stopped" };
  if (!allowed()) return { kind: "stopped" };
  if (now.at === "who")
    return { kind: code === SSH_FAILED && keyChanged(stderr) ? "key-changed" : "failed" };
  if (holds(stderr, CANNOT_ASK)) return failed("asks-more");
  if (given && holds(stderr, NOT_ADMINISTRATOR)) return { kind: "not-administrator" };
  if (given && holds(stderr, WRONG)) return { kind: "wrong" };
  return failed(timedOut ? "asks-more" : "failed");
}
