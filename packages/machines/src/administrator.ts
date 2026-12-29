// One fixed step on another computer that takes its administrator's password: the command the app
// runs there over SSH, and what is said to it. The computer comes first: `ssh` checks its host key,
// and over the same connection it says its engine's id and key and the account `ssh` signed in as.
// That is asked before a person is asked for a password (`whoIsThere`), and again on the connection
// the password goes over, where anything else ends it. The password goes to `sudo` alone, on standard
// input, and only where `sudo` asks for a password, told by a mark made for this one run: where it
// asks nothing, or something else, it is never sent. What follows is the step's own
// (`AdministratorStep`), and each step is written in this package (`mark.ts`), never given by a page
// or an engine.
import { boxNamed } from "./box.ts";
import { callOptions, isName, isWhole, USER_PATTERN } from "./checks.ts";
import { ENGINE_ID_PATTERN, KEY_PATTERN, STATUS_TIMEOUT_MS } from "./connect.ts";
import { SSH_FAILED, sshFailure } from "./reach.ts";
import { ADMINISTRATOR_SCRIPT, lastJsonObject, scriptCommand, WHO_SCRIPT } from "./scripts.ts";
import type { Answer, StopSignal, Transport } from "./transport.ts";

/** How long a step may take: `sudo` waits a few seconds after a wrong password. */
export const STEP_MS = 60_000;

/** How long a line of `sudo`'s without an end stands before it is a question, not a part of one. */
export const QUESTION_MS = 3_000;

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
      signal?: StopSignal;
      hears: (heard: { stdout: string; stderr: string; quiet?: true }) => Say;
    },
  ): Promise<Answer>;
}

/** An engine by its id and its key's pin, as this device knows it. */
export interface KnownEngine {
  readonly engineId: string;
  readonly key: string;
}

/** And the account `ssh` signs in as on its computer, whose password `sudo` asks for. */
export interface KnownThere extends KnownEngine {
  readonly account: string;
}

/**
 * What the script said of who is there: undefined until it is all said, null when it says less.
 * `ours`: the program to run is the one the app installs there.
 */
function whoSaid(stdout: string): (KnownThere & { ours: boolean }) | null | undefined {
  const [, account, program, status] =
    /^account=(.*)\nprogram=(.*)\nengine=(.*)\n/m.exec(stdout) ?? [];
  if (account === undefined || status === undefined) return undefined;
  const { engineId, key } = lastJsonObject(status) ?? {};
  return USER_PATTERN.test(account) &&
    typeof engineId === "string" &&
    ENGINE_ID_PATTERN.test(engineId) &&
    typeof key === "string" &&
    KEY_PATTERN.test(key)
    ? { account, engineId, key, ours: program === "ours" }
    : null;
}

const isEngine = (said: KnownEngine, known: KnownEngine): boolean =>
  said.engineId === known.engineId && said.key === known.key;

const keyChanged = (stderr: string): boolean => {
  const failure = sshFailure(stderr);
  return "hostKey" in failure && failure.hostKey === true;
};

/**
 * Whether `name` leads to the computer of the engine `known`, and the account `ssh` signs in as
 * there. `program`: what a step would run there, as that engine says. `key-changed`: another host key,
 * or another engine. `other-program`: it isn't the program the app installs there.
 */
export async function whoIsThere(
  transport: Transport,
  name: string,
  known: KnownEngine,
  program: string,
  signal?: StopSignal,
): Promise<
  { kind: "there"; account: string } | { kind: "key-changed" | "other-program" | "failed" }
> {
  const box = boxNamed(transport, name);
  if (box === null) return { kind: "failed" };
  const answer = await box.run(
    scriptCommand(WHO_SCRIPT, [program]),
    callOptions(STATUS_TIMEOUT_MS, signal),
  );
  if (!isWhole(answer)) return { kind: "failed" };
  if (answer.code === SSH_FAILED)
    return { kind: keyChanged(answer.stderr) ? "key-changed" : "failed" };
  const said = whoSaid(answer.stdout);
  if (said === undefined || said === null) return { kind: "failed" };
  if (!isEngine(said, known)) return { kind: "key-changed" };
  return said.ours ? { kind: "there", account: said.account } : { kind: "other-program" };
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
 * `asks-more`: it wanted something other than that password, or more than it. `key-changed`: another
 * host key, engine or account answered, and it was sent nothing. `other-program`: nor was it where the
 * program isn't the one the app installs.
 */
export type StepFailed =
  | "wrong"
  | "not-administrator"
  | "asks-more"
  | "unasked"
  | "key-changed"
  | "other-program"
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

/** The line for the shell there. */
export const administratorLine = (words: readonly string[], question: string): string =>
  scriptCommand(ADMINISTRATOR_SCRIPT, [question, ...words]);

/**
 * Runs `step` on `name`, once it says it is `known`. `password`: its bytes with the line's end, used once. `question`: made for
 * this run, of letters, digits and `-` alone. `allowed`: whether the person still waits for it.
 */
export async function asAdministrator<T>(
  ssh: Talks,
  name: string,
  step: AdministratorStep<T>,
  {
    known,
    password,
    question,
    allowed,
    signal,
  }: {
    known: KnownThere;
    password: Uint8Array;
    question: string;
    allowed: () => boolean;
    signal?: StopSignal;
  },
): Promise<StepEnd<T>> {
  if (!isName(name) || !/^[a-z0-9-]{16,}$/.test(question)) return { kind: "failed" };
  /** Whose turn it is: `sudo`'s before the password and after it, then the step's. */
  const now: {
    at: "start" | "password" | "step";
    over: StepFailed | "done" | "asked-again" | null;
  } = { at: "start", over: null };
  const over = (how: NonNullable<typeof now.over>): Say => {
    now.over = how;
    return { end: true };
  };
  /** How much of its errors there was when `sudo` asked. */
  let askedAt = 0;
  const hears: Parameters<Talks["talk"]>[2]["hears"] = ({ stdout, stderr, quiet }) => {
    if (now.over !== null) return {};
    if (!step.sent && !allowed()) return over("stopped");
    const opened = stdout.indexOf(step.opens);
    // A question waits at the end of what was printed; a shell that prints its commands goes on.
    const sudoAsks = stderr.endsWith(question);
    /** A question ends no line. One that isn't ours is told nothing, once it surely is one. */
    const another = (): Say => {
      if (sudoAsks || /(^|\n)\s*$/.test(stderr.slice(askedAt))) return {};
      return quiet ? over("asks-more") : { quietMs: QUESTION_MS };
    };
    if (now.at === "start") {
      // It runs with no password asked: what is sent now would not go to `sudo`.
      if (opened !== -1) return over("unasked");
      const who = whoSaid(stdout);
      if (who === undefined) return {};
      if (who === null || !isEngine(who, known) || who.account !== known.account)
        return over("key-changed");
      if (!who.ours) return over("other-program");
      if (!sudoAsks) return another();
      now.at = "password";
      askedAt = stderr.length;
      return { send: password };
    }
    if (now.at === "password") {
      // One try for each password given: `sudo` hears no second one.
      if (sudoAsks && stderr.length > askedAt) return over("asked-again");
      if (opened === -1) return stderr.length > askedAt ? another() : {};
      now.at = "step";
    }
    const lines = stdout.slice(opened + step.opens.length).split("\n");
    lines.pop();
    const say = step.hears(lines);
    return say.end ? over("done") : say;
  };
  const { code, stderr, timedOut } = await ssh.talk(name, administratorLine(step.words, question), {
    timeoutMs: STEP_MS,
    ...(signal && { signal }),
    hears,
  });
  const failed = (kind: StepFailed): StepEnd<T> =>
    kind === "asks-more" ? { kind, given: now.at !== "start" } : { kind };
  // Asked again after a wrong password, `sudo` says that it was wrong. Without that it is another
  // question, in the words of the first only because `sudo` there puts them in place of every one
  // (`passprompt_override`).
  if (now.over === "asked-again") return failed(holds(stderr, WRONG) ? "wrong" : "asks-more");
  if (now.over !== null && now.over !== "done") return failed(now.over);
  const answer = now.at === "step" ? step.answer() : null;
  if (answer !== null) return { kind: "answered", answer };
  if (now.at === "step") return { kind: allowed() ? "failed" : "stopped" };
  if (!allowed()) return { kind: "stopped" };
  if (now.at === "start" && code === SSH_FAILED)
    return { kind: keyChanged(stderr) ? "key-changed" : "failed" };
  if (holds(stderr, CANNOT_ASK)) return failed("asks-more");
  if (now.at === "password" && holds(stderr, NOT_ADMINISTRATOR))
    return { kind: "not-administrator" };
  if (now.at === "password" && holds(stderr, WRONG)) return { kind: "wrong" };
  return failed(timedOut ? "asks-more" : "failed");
}
