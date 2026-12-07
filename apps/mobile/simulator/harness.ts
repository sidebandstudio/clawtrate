// What the Simulator checks use: the device, the gateway instance and the tools
// `pnpm mobile:check` gives them (scripts/check.ts), Maestro to drive the app,
// the dev tool's own guarded runner for OpenClaw commands, a loopback proxy the
// checks can cut and restore, a gateway that speaks another protocol, and a
// protected address for the gateway.

import { isUtf8 } from "node:buffer";
import { execFile, execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer, Socket, type Server } from "node:net";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { WebSocket, WebSocketServer } from "ws";
import { DESKTOP_OBSERVE_PATH, INBOUND_MEDIA_ROUTE, PICTURE_FETCH_MS } from "@clawtrate/core";
import {
  callGateway,
  openInstance,
  openOperator,
  readDevConnection,
} from "../../../tools/dev-gateway/src/cli.ts";
import { IOS_STREAM_HOLD_FILE, parseJsonOutput } from "../../../tools/dev-gateway/src/env.ts";
import type { OperatorSession } from "../../../tools/dev-gateway/src/operator.ts";
import { decodePng } from "../../../tools/brand/src/png.ts";
import { clockTime } from "../../../packages/ui/src/format.ts";
import {
  PICTURE_REASONS,
  pictureLogLine,
  SENT_PICTURE_LINES,
} from "../src/presentation/sent-files.ts";

const run = promisify(execFile);
const REPO = join(import.meta.dirname, "../../..");
const OUTPUT = join(import.meta.dirname, "../build/maestro");

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run these checks with pnpm mobile:check.`);
  return value;
}

export const env = {
  get device() {
    return need("CLAWTRATE_IOS_DEVICE");
  },
  get bundle() {
    return need("CLAWTRATE_IOS_BUNDLE");
  },
  get instance() {
    return need("CLAWTRATE_IOS_INSTANCE");
  },
  get gateway() {
    return need("CLAWTRATE_IOS_GATEWAY");
  },
  get token() {
    return need("CLAWTRATE_IOS_TOKEN");
  },
};

/** One Maestro command, as its YAML takes it. */
export type Step = Record<string, unknown> | string;

/** The command's name: a string's is itself. */
const named = (step: Step | undefined) =>
  typeof step === "string" ? step : Object.keys(step ?? {})[0];

/**
 * The commands with `still` between a drag and a tap or hold right after it: the drag leaves the
 * list gliding, and a touch then ends the glide instead of pressing what is under it (#1275).
 */
export function withStill(commands: Step[]): Step[] {
  const drags = ["scrollUntilVisible", "scroll", "swipe"];
  const touches = ["tapOn", "longPressOn"];
  return commands.flatMap((command, i) =>
    drags.includes(named(commands[i - 1]) ?? "") && touches.includes(named(command) ?? "")
      ? [still, command]
      : [command],
  );
}

/**
 * Run Maestro commands on the checks' device as one flow. A flow is YAML, and
 * JSON is YAML, so each command is written as JSON. Every wait is for a
 * condition (`extendedWaitUntil`, Maestro's own retrying assertions), never a
 * fixed sleep, and a touch right after a drag waits for a still screen
 * (`withStill`). Resolves with Maestro's output, which names each command that
 * ran as "<description>... COMPLETED", a command's `label` as its description.
 */
export async function steps(
  name: string,
  commands: Step[],
  options: {
    /** The app the steps look at: Clawtrate unless another one has come forward (Safari). */
    appId?: string;
    /** The whole run's bound, past which the driver is stopped and the steps fail. */
    timeoutMs?: number;
    /** A screen with a filled sign-in form stays out of uploaded artifacts and failure output. */
    discardArtifacts?: boolean;
  } = {},
): Promise<string> {
  const dir = options.discardArtifacts
    ? mkdtempSync(join(tmpdir(), "maestro-private-"))
    : join(OUTPUT, name);
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "flow.yaml");
    writeFileSync(
      file,
      `appId: ${options.appId ?? env.bundle}\n---\n${withStill(commands)
        .map((c) => `- ${JSON.stringify(c)}`)
        .join("\n")}\n`,
      { mode: 0o600 },
    );
    // The driver's runner is installed once and kept between flows. When it
    // does not start (a loaded machine), that is no result of the app's: the
    // flow is run once more, with the runner installed afresh.
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { stdout } = await run(
          need("CLAWTRATE_IOS_MAESTRO"),
          [
            "--device",
            env.device,
            "test",
            attempt === 1 ? "--no-reinstall-driver" : "--reinstall-driver",
            "--debug-output",
            dir,
            file,
          ],
          {
            maxBuffer: 16 * 1024 * 1024,
            // Ten minutes for the driver to start on a loaded machine, and the steps themselves.
            timeout: options.timeoutMs ?? 25 * 60_000,
            killSignal: "SIGKILL",
          },
        );
        return stdout;
      } catch (error) {
        const { stdout = "", stderr = "" } = error as { stdout?: string; stderr?: string };
        const output = `${stdout}${stderr}`;
        if (attempt === 1 && DRIVER_DID_NOT_START.test(output)) continue;
        if (options.discardArtifacts) break;
        throw new Error(
          `Steps "${name}" failed:\n${output}${await mistyped(commands, output)}${await crashedWords(output)}`,
          { cause: error },
        );
      }
    }
    throw new Error(`Steps "${name}" failed during sign-in.`);
  } finally {
    if (options.discardArtifacts) rmSync(dir, { recursive: true, force: true });
  }
}

/** What Maestro says when its runner on the device did not start, before any step ran. */
const DRIVER_DID_NOT_START =
  /iOS driver not ready in time|operation never finished bootstrapping|IOSDriverTimeoutException/;

/**
 * A server's close, or another end, bounded: a socket that lingers does not hold the checks.
 * The bound's timer is cleared once either is done, so it doesn't outlive the close either.
 */
export async function closeWithin(close: Promise<void>, ms = 5_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      close,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export type Selector = { id?: string; text?: string; [key: string]: unknown };

/** Regular expression for a literal text: Maestro matches text as a pattern. */
export const lit = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * The stamp of a message stored at `at` within the last day, as a pattern: "Today" or
 * "Yesterday", then its exact time, with any space where the clock has one. Either day word is
 * accepted, because a check can straddle the device's midnight (#640). The message is stored
 * before midnight and looked at after it, and the app redraws its stamps only every 30 s, so near
 * midnight it can show either word. `stampTime`'s own tests pin which word is right.
 */
export const stampPattern = (at: number) =>
  `(?:Today|Yesterday) ${lit(clockTime(at))}`.replace(/\s/g, ".");

export const see = (selector: Selector | string): Step => ({ assertVisible: selector });
export const notSee = (selector: Selector | string): Step => ({ assertNotVisible: selector });
export const tap = (selector: Selector | string): Step => ({ tapOn: selector });

/** Open a secondary action from the chat's menu. */
export const chatAction = (action: Selector | string): Step[] => [
  tap({ id: "chat-more" }),
  tap(action),
];

export const chatTasks = (): Step[] => chatAction("Tasks \\(\\d+\\)");

/** Open the bot's task list through its conversation. */
export const openBotTasks = (botId: string): Step[] => [
  tap({ id: `bot-${botId}` }),
  ...chatTasks(),
];

/** Back from the list, through the bot's conversation, to Home. */
export const backToBots = (): Step[] => [
  tap({ id: "back" }),
  waitFor({ id: "chat-more" }),
  tap({ id: "back", text: "Back to bots" }),
];

export const waitFor = (selector: Selector | string, ms = 60_000): Step => ({
  extendedWaitUntil: { visible: selector, timeout: ms },
});
export const waitGone = (selector: Selector | string, ms = 60_000): Step => ({
  extendedWaitUntil: { notVisible: selector, timeout: ms },
});
/**
 * The label of each press a `tapUntilGone`, `tapUntilShown` or `holdUntilShown` makes, in order,
 * as Maestro's output names it, and whether it taps or holds.
 */
const tapLabels = new WeakMap<Step[], { labels: string[]; word: "tap" | "hold" }>();

/**
 * Tap `target` until `gone` has gone, as a person taps again when a tap doesn't take: the tap,
 * then a wait of up to `ms` for it to go, at most `tries` times, and only while it is still
 * there. The last wait is the check's: still there then, the steps fail. Each tap is labelled
 * "<label> (<n> of <tries>)", so `tapsTaken` can tell from Maestro's output which tap took.
 */
export function tapUntilGone(
  target: Selector,
  gone: Selector | string,
  label: string,
  { tries = 3, ms = 10_000 }: { tries?: number; ms?: number } = {},
): Step[] {
  return tapUntil(target, "notVisible", gone, label, tries, ms);
}

/**
 * Tap `target` until `shown` shows, as `tapUntilGone` taps until something goes: the tap, then a
 * wait of up to `ms` for it, at most `tries` times, and only while it isn't there, since a tap at
 * the same point once it shows lands on it instead (a viewer's backdrop, which closes it). The last
 * wait is the check's: not there then, the steps fail. `tapsTaken` tells which tap took.
 */
export function tapUntilShown(
  target: Selector,
  shown: Selector | string,
  label: string,
  { tries = 3, ms = 5_000 }: { tries?: number; ms?: number } = {},
): Step[] {
  return tapUntil(target, "visible", shown, label, tries, ms);
}

/**
 * Hold `target` until `shown` shows, as `tapUntilShown` taps until something shows: a long press,
 * then a wait of up to `ms` for it, at most `tries` times, and only while it isn't there. The last
 * wait is the check's: not there then, the steps fail. `tapsTaken` tells which hold took.
 */
export function holdUntilShown(
  target: Selector,
  shown: Selector | string,
  label: string,
  { tries = 3, ms = 10_000 }: { tries?: number; ms?: number } = {},
): Step[] {
  return tapUntil(target, "visible", shown, label, tries, ms, "longPressOn");
}

/**
 * The presses and waits of `tapUntilGone`, `tapUntilShown` and `holdUntilShown`: each press after
 * the first only while `what` isn't yet `until`.
 */
function tapUntil(
  target: Selector,
  until: "visible" | "notVisible",
  what: Selector | string,
  label: string,
  tries: number,
  ms: number,
  command: "tapOn" | "longPressOn" = "tapOn",
): Step[] {
  const labels = Array.from({ length: tries }, (_, at) => `${label} (${at + 1} of ${tries})`);
  const pressAt = (each: number): Step => ({ [command]: { ...target, label: labels[each - 1] } });
  const wait = (last: boolean): Step => ({
    extendedWaitUntil: { [until]: what, timeout: ms, ...(last ? {} : { optional: true }) },
  });
  const yet = until === "visible" ? "notVisible" : "visible";
  const commands: Step[] = [pressAt(1), wait(tries === 1)];
  for (let each = 2; each <= tries; each += 1)
    commands.push({
      runFlow: { when: { [yet]: what }, commands: [pressAt(each), wait(each === tries)] },
    });
  tapLabels.set(commands, { labels, word: command === "longPressOn" ? "hold" : "tap" });
  return commands;
}

/**
 * How many of a `tapUntilGone`'s, `tapUntilShown`'s or `holdUntilShown`'s presses ran, read from
 * Maestro's output, which names each press that ran as "<label>... COMPLETED". Null when the
 * output doesn't tell, because it names a press without the one before it.
 */
function tapsRan(taps: Step[], output: string): number | null {
  const ran = (tapLabels.get(taps)?.labels ?? []).map((label) =>
    output.includes(`${label}... COMPLETED`),
  );
  const count = ran.includes(false) ? ran.indexOf(false) : ran.length;
  return ran.slice(count).includes(true) ? null : count;
}

/** A line for the run's report, which CI shows as a notice or a warning even when it passes. */
export type ReportLine = { message: string; type: "notice" | "warning" };

/**
 * Which of a `tapUntilGone`'s taps closed `what` (or a `tapUntilShown`'s or `holdUntilShown`'s
 * opened it, as `done` says), for the run's report, read from Maestro's output of steps that
 * passed with them. Steps that passed ended on the last press that ran. When the output doesn't
 * tell, because it names no press, or names one without the one before it, a warning says so.
 */
export function tapsTaken(
  taps: Step[],
  output: string,
  what: string,
  done: "closed" | "opened" = "closed",
): ReportLine {
  const entry = tapLabels.get(taps);
  const word = entry?.word ?? "tap";
  const count = tapsRan(taps, output);
  if (!count)
    return {
      message: `Maestro's output didn't say which ${word} ${done} ${what}`,
      type: "warning",
    };
  const of = count === 1 ? "" : ` of ${entry!.labels.length}`;
  return { message: `${what} ${done} on ${word} ${count}${of}`, type: "notice" };
}

/** A view controller as UIKit's log names one: its class and address, or `<private>`. */
const CONTROLLER = /<(?:[A-Za-z_][\w.]*: 0x[\da-f]+|private)>/g;
/** UIKit's line about a screen it didn't present or dismiss, captured from its first word. */
const PRESENTATION_LINE =
  /(?:^|\s)((?:Warning: )?(?:Attempt to (?:present|dismiss)|Presenting view controllers) .*)$/;
/** The most of the app's lines about presentation a failure's message holds. */
const PRESENTATION_LINES_SHOWN = 10;

/**
 * UIKit's lines about presenting a screen, from the app's log: each line that ends with a record
 * that starts "Attempt to present", "Attempt to dismiss" or "Presenting view controllers", and
 * only that record. The record is kept only when, past its first word and the view controllers it
 * names (`CONTROLLER`), it holds nothing but lowercase words and plain punctuation, so no path,
 * URL, token or session key can be in it. Any other line is dropped.
 */
export function presentationLines(log: string): string[] {
  return log.split(/\r?\n/).flatMap((line) => {
    const record = PRESENTATION_LINE.exec(line)?.[1];
    if (!record || record.length > 400) return [];
    const rest = record.replace(/^(?:Warning: )?\w+/, "").replace(CONTROLLER, "");
    return /^[a-z ().,!]*$/.test(rest) ? [record] : [];
  });
}

/**
 * What F-557's check throws when its steps that open the picture viewer failed with `error`,
 * Maestro's failure: its message, how many of `taps` ran, and the app's lines about presentation
 * (`presentationLines`, the first `PRESENTATION_LINES_SHOWN` of them) from `log`, which is given
 * `ms` and noted in a fixed line when it throws or runs past that. `error` is the cause.
 */
export async function viewerFailure(
  error: unknown,
  taps: Step[],
  log: () => string | Promise<string>,
  ms = 60_000,
): Promise<Error> {
  const maestro = error instanceof Error ? error.message : String(error);
  const count = tapsRan(taps, maestro);
  const tapped = count
    ? `${count} of ${tapLabels.get(taps)!.labels.length}`
    : "Maestro's output didn't say";
  const read = await within(log, ms);
  const lines = read.ok ? presentationLines(read.value) : [];
  const more = lines.length - PRESENTATION_LINES_SHOWN;
  const why = [
    `Taps on the picture: ${tapped}`,
    "The app's lines about presentation since the first tap:",
    ...(!read.ok
      ? [`(the app's log couldn't be read: it ${read.why})`]
      : lines.length === 0
        ? ["(no presentation lines)"]
        : [
            ...lines.slice(0, PRESENTATION_LINES_SHOWN),
            ...(more > 0 ? [`(and ${more} more)`] : []),
          ]),
  ];
  return new Error(`${maestro}\n${why.join("\n")}`, { cause: error });
}
/**
 * Swipe until the element is wholly on screen. Maestro looks before each swipe
 * and stops once `ms` has passed, so a long scroll needs time for every swipe
 * and the settling Maestro waits for before and after it.
 */
export const scrollTo = (selector: Selector, direction: "UP" | "DOWN", ms = 30_000): Step => ({
  scrollUntilVisible: { element: selector, direction, timeout: ms },
});

/**
 * Until the screen is still, 5 s at most. After a drag a list glides on, and the keyboard it put
 * away still goes: iOS takes a touch then as the end of the glide, and what is under it gets none.
 */
export const still: Step = { waitForAnimationToEnd: { timeout: 5_000 } };

/** What a `typeInto` step meant to type, for the failure's message. */
type Typing = { field: string; text: string; secret: boolean; label: string };
const typings = new WeakMap<object, Typing>();
/** What a secure field shows of each character, in Maestro's view of the screen. */
const SECURE_DOT = "•";

/**
 * Type a text into a field and confirm the field holds it. On a slow Simulator
 * Maestro can lose characters as it types and still report the text typed
 * (#580), so the field is read back and, while it holds anything else, erased
 * and typed again: four tries at most. If the field never holds it, `steps`
 * fails with what the field holds.
 *
 * A secure field shows one dot for each character, so there the count is
 * confirmed, and the text never appears in Maestro's output. Erasing does
 * nothing in a secure field that has the focus; it clears itself on the first
 * key after it gains the focus, so each try first taps `from`, another field.
 */
export function typeInto(
  field: string,
  text: string,
  secure?: { secret: true; from: string },
): Step {
  const label = secure
    ? `Type ${text.length} secret characters into ${field}`
    : `Type "${text}" into ${field}`;
  const step = {
    retry: {
      maxRetries: 3,
      label,
      commands: [
        ...(secure ? [tap({ id: secure.from })] : []),
        tap({ id: field }),
        { eraseText: 80 },
        { inputText: secure ? { text, label: `Input ${text.length} secret characters` } : text },
        see({ id: field, text: secure ? `${SECURE_DOT}{${text.length}}` : lit(text) }),
      ],
    },
  };
  typings.set(step, { field, text, secret: secure !== undefined, label });
  return step;
}

/** For each `typeInto` step of a flow that failed, what it meant to type and what the field holds. */
async function mistyped(commands: Step[], output: string): Promise<string> {
  const failed = commands.flatMap((command) => {
    const typing = typeof command === "object" ? typings.get(command) : undefined;
    return typing && output.includes(`${typing.label}... FAILED`) ? [typing] : [];
  });
  if (failed.length === 0) return "";
  // A driver that has stopped cannot read the screen; the failure above still stands.
  const held = await fieldTexts().catch(() => null);
  return failed
    .map(({ field, text, secret }) => {
      const meant = secret ? `${text.length} characters` : `"${text}"`;
      const now = held?.get(field);
      if (now === undefined)
        return `\n${field} should hold ${meant}; ${held ? "it is not on screen" : "the screen could not be read"}.`;
      return `\n${field} should hold ${meant} and holds ${secret ? `${now.length} characters` : `"${now}"`}.`;
    })
    .join("");
}

type Node = { attributes?: Record<string, string>; children?: Node[] };
const BOUNDS = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/;

/** A Maestro run's process: what kills it, and whether it has exited, and how. */
export type MaestroChild = Pick<ChildProcess, "kill" | "exitCode" | "signalCode">;

/** How a Maestro command is run: its process, and what it wrote, once the run has ended. */
export type MaestroRun = (
  file: string,
  args: string[],
  options: { maxBuffer: number },
) => { child: MaestroChild; done: Promise<{ stdout: string; stderr: string }> };

/** `execFile`, whose promise settles once the process has exited and its output has closed. */
export const maestroRun: MaestroRun = (file, args, options) => {
  const running = run(file, args, options);
  return { child: running.child, done: running };
};

/** How long a run killed by its signal is waited for, at most, before the read says it didn't end. */
export const KILLED_MS = 30_000;

/** A read whose Maestro run hadn't ended `KILLED_MS` after its SIGKILL, and why, by its process. */
export class NotStopped extends Error {
  readonly why: "didn't stop after SIGKILL" | "was killed, but its output stayed open";
  constructor(why: NotStopped["why"]) {
    super(`The screen read ${why}.`);
    this.why = why;
  }
}

/**
 * A run's `done`; once `signal` is aborted, its process is killed with SIGKILL, which can't be
 * ignored. `execFile`'s own `signal` sends SIGTERM whatever `killSignal` says, and settles at
 * once, while the process may still run. The run is then waited for until it has ended, up to
 * `KILLED_MS`, past which this fails with `NotStopped`: by the process's exit code and signal,
 * it is still alive, or it has exited and something else holds its output open.
 */
function killedOnAbort<T>(done: Promise<T>, child: MaestroChild, signal: AbortSignal): Promise<T> {
  let backstop: ReturnType<typeof setTimeout> | undefined;
  let kill = () => {};
  const unended = new Promise<never>((_resolve, reject) => {
    kill = () => {
      child.kill("SIGKILL");
      backstop = setTimeout(() => {
        const exited = child.exitCode !== null || child.signalCode !== null;
        reject(
          new NotStopped(
            exited ? "was killed, but its output stayed open" : "didn't stop after SIGKILL",
          ),
        );
      }, KILLED_MS);
    };
  });
  if (signal.aborted) kill();
  else signal.addEventListener("abort", kill, { once: true });
  done
    .finally(() => {
      signal.removeEventListener("abort", kill);
      clearTimeout(backstop);
    })
    .catch(() => {});
  return Promise.race([done, unended]);
}

/**
 * Maestro's view of the screen, as JSON text. Like `steps`, a driver that did
 * not start is no result of the app's: it is asked once more, with the runner
 * installed afresh. With `signal`, the read ends when it is aborted: the try
 * running then is killed (`killedOnAbort`) and waited for, and no try starts after it.
 * Nor does one, the first included, start once `deadline` (a time as `performance.now()` gives it, which a change
 * of the wall clock doesn't move, as it doesn't move a timer) has passed, though
 * the timer that aborts `signal` may not have run yet.
 */
async function hierarchy(
  signal?: AbortSignal,
  deadline?: number,
  maestro: MaestroRun = maestroRun,
): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    if (deadline !== undefined && performance.now() >= deadline)
      throw new Error("the time for Maestro's view of the screen had passed");
    const { child, done } = maestro(
      need("CLAWTRATE_IOS_MAESTRO"),
      [
        "--device",
        env.device,
        "hierarchy",
        attempt === 1 ? "--no-reinstall-driver" : "--reinstall-driver",
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    try {
      const { stdout } = await (signal ? killedOnAbort(done, child, signal) : done);
      return stdout;
    } catch (error) {
      // Stopped: no second try, whatever the first one said.
      if (signal?.aborted) throw error;
      const { stdout = "", stderr = "" } = error as { stdout?: string; stderr?: string };
      if (attempt === 1 && DRIVER_DID_NOT_START.test(`${stdout}${stderr}`)) continue;
      throw error;
    }
  }
}

/** Bounds in points, keyed by element id, or by the requested accessible text for system views. */
export async function layout(
  accessibleText?: string,
): Promise<Map<string, Array<{ x1: number; y1: number; x2: number; y2: number; text: string }>>> {
  const stdout = await hierarchy();
  const tree = JSON.parse(stdout.slice(stdout.indexOf("{"))) as Node;
  const found = new Map<
    string,
    Array<{ x1: number; y1: number; x2: number; y2: number; text: string }>
  >();
  const walk = (node: Node) => {
    const a = node.attributes ?? {};
    const m = BOUNDS.exec(a.bounds ?? "");
    const key =
      accessibleText && a.accessibilityText === accessibleText ? accessibleText : a["resource-id"];
    if (key && m) {
      const list = found.get(key) ?? [];
      list.push({
        x1: +m[1]!,
        y1: +m[2]!,
        x2: +m[3]!,
        y2: +m[4]!,
        text: a.accessibilityText ?? "",
      });
      found.set(key, list);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return found;
}

/** Where `at` has two elements, for a failure's message (#1218, #1238). */
export function whereAre(
  at: Awaited<ReturnType<typeof layout>>,
  first: string,
  second: string,
): string {
  const where = (id: string) => {
    const box = at.get(id)?.[0];
    return box ? `${id} from ${box.y1} to ${box.y2}` : `no ${id}`;
  };
  return `${where(first)} and ${where(second)}`;
}

/**
 * The text each element with an id holds now: a field's value, as Maestro reads it.
 * Read only to explain a failure, so a read that stalls, its second try included,
 * is stopped after two minutes rather than hold back the failure it explains.
 */
async function fieldTexts(): Promise<Map<string, string>> {
  const limit = 2 * 60_000;
  const stdout = await hierarchy(AbortSignal.timeout(limit), performance.now() + limit);
  const tree = JSON.parse(stdout.slice(stdout.indexOf("{"))) as Node;
  const found = new Map<string, string>();
  const walk = (node: Node) => {
    const a = node.attributes ?? {};
    if (a["resource-id"] && !found.has(a["resource-id"])) found.set(a["resource-id"], a.text ?? "");
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return found;
}

/**
 * Tap, or touch and hold, a link in the transcript: at its middle, a little into its glyphs from
 * where its lines start. A scroll to it counts the screen under the composer as showing it, so a
 * link that isn't wholly in the scroll view is first dragged into it, slowly so the view doesn't
 * coast past. A link still not wholly in the view fails the step.
 */
export async function transcriptLinkTap(
  pattern: RegExp,
  press: "tap" | "hold" = "tap",
): Promise<Step> {
  type Bounds = { x1: number; y1: number; x2: number; y2: number };
  const locate = async () => {
    const stdout = await hierarchy();
    const tree = JSON.parse(stdout.slice(stdout.indexOf("{"))) as Node;
    const found: { viewport?: Bounds; link?: Bounds } = {};
    const walk = (node: Node) => {
      if (found.viewport && found.link) return;
      const a = node.attributes ?? {};
      const m = BOUNDS.exec(a.bounds ?? "");
      if (m) {
        const bounds = { x1: +m[1]!, y1: +m[2]!, x2: +m[3]!, y2: +m[4]! };
        if (a["resource-id"] === "transcript") found.viewport = bounds;
        if (!found.link && (pattern.test(a.accessibilityText ?? "") || pattern.test(a.text ?? "")))
          found.link = bounds;
      }
      for (const child of node.children ?? []) walk(child);
    };
    walk(tree);
    const { viewport, link } = found;
    if (!viewport || !link) throw new Error(`Could not locate ${pattern} in the transcript`);
    return { viewport, link };
  };
  let { viewport, link } = await locate();
  for (let drag = 1; drag <= 3; drag += 1) {
    const below = link.y2 - viewport.y2;
    const above = viewport.y1 - link.y1;
    if (below <= 0 && above <= 0) break;
    // How far the content moves up (or down, when negative), with room for the touch to
    // travel before the view starts to scroll, and never more than half the view.
    const half = Math.floor((viewport.y2 - viewport.y1) / 2);
    const by = Math.max(-half, Math.min(half, below > 0 ? below + 32 : -(above + 32)));
    // The drag runs near the view's right edge, beside the bot's bubbles and their links.
    const x = viewport.x2 - 8;
    const middle = Math.floor((viewport.y1 + viewport.y2) / 2);
    await steps(`link-into-view-${drag}`, [
      {
        swipe: {
          start: `${x},${middle + Math.ceil(by / 2)}`,
          end: `${x},${middle - Math.floor(by / 2)}`,
          duration: 1500,
        },
      },
    ]);
    ({ viewport, link } = await locate());
  }
  const x = link.x1 + Math.min(24, Math.floor((link.x2 - link.x1) / 2));
  const y = Math.floor((link.y1 + link.y2) / 2);
  if (
    link.y1 < viewport.y1 ||
    link.y2 > viewport.y2 ||
    link.x1 < viewport.x1 ||
    link.x2 > viewport.x2
  ) {
    throw new Error(
      `Link ${pattern} isn't wholly in the transcript: the link is at ${JSON.stringify(link)}, the transcript's view at ${JSON.stringify(viewport)}`,
    );
  }
  const point = { point: `${x},${y}` };
  return press === "hold" ? { longPressOn: point } : { tapOn: point };
}

/**
 * The screen as pixels: the colour at a point. `pointsWide` is the screen's
 * width in points (the widest element `layout` found), which gives the scale.
 */
export function screen(pointsWide: number): (x: number, y: number) => [number, number, number] {
  const file = join(OUTPUT, "screen.png");
  const shown = screenshot(file);
  const image = decodePng(readFileSync(file));
  // On iPhone Duo the picture is of the display in use, whose width in points is known:
  // there a side safe area can keep every element narrower than the screen.
  const scale = image.width / (shown?.width ?? pointsWide);
  return (x, y) => {
    const i = (Math.round(y * scale) * image.width + Math.round(x * scale)) * 4;
    return [image.data[i]!, image.data[i + 1]!, image.data[i + 2]!];
  };
}

/** A token's colour as RGB, for a hex token. */
export function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Two colours within a few levels of each other per channel. */
export function near(a: number[], b: number[], tolerance = 6): boolean {
  return a.every((value, i) => Math.abs(value - b[i]!) <= tolerance);
}

/**
 * How one `xcrun simctl` run ended. `error` is set when it did not run to its
 * end: `ETIMEDOUT` when its time limit stopped it, `ENOBUFS` when it printed
 * more than is kept. Its exit status may still be 0, its output cut short.
 * `signal` is set when a signal ended it, with no status and often no error.
 */
export type SimctlResult = {
  status: number | null;
  signal?: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

/** Runs `xcrun simctl` with these arguments, stopped once it has taken `limitMs`. */
export type SimctlRunner = (args: string[], limitMs: number, input?: string) => SimctlResult;

/** The most a run may print, the app's log included (`runWithin`). */
const RUN_OUTPUT_LIMIT = 64 * 1024 * 1024;

/**
 * Run a program to its end, or stop it at `limitMs` with `ETIMEDOUT`. It is
 * killed outright, since a hung program may ignore SIGTERM, and spawnSync would
 * then wait for it to end by itself. `input` goes to its stdin.
 */
export function runWithin(
  command: string,
  args: string[],
  limitMs: number,
  input?: string,
): SimctlResult {
  // The device's unified log (`appLog`) can run past spawnSync's 1 MB default. A run that prints
  // past this ends with ENOBUFS, and `simctlOutput` fails it rather than return part of its output.
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: RUN_OUTPUT_LIMIT,
    timeout: limitMs,
    killSignal: "SIGKILL",
    input,
  });
  // A run that couldn't start has no output at all, where an error's message expects text.
  return { ...result, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const xcrunSimctl = (args: string[], limitMs: number, input?: string): SimctlResult =>
  runWithin("xcrun", ["simctl", ...args], limitMs, input);

/**
 * How long one simctl run may take before it is stopped. CoreSimulator can hang
 * without reporting a timeout of its own, and a synchronous run that never ends
 * also holds vitest's own time limits, so the check would wait for the job's.
 * Each limit is many times what the command takes on a loaded machine.
 */
function simctlLimit(args: string[]): number {
  switch (args[0]) {
    // Copies the app in, or deletes it with its data, and the system registers the change.
    case "install":
    case "uninstall":
      return 5 * 60_000;
    // Waits for the app's process to start, which is slow from cold on a loaded machine.
    case "launch":
      return 2 * 60_000;
    // `appLog` reads the unified log back to the session's start, which can be an hour of it.
    case "spawn":
      return args[2] === "log" ? 5 * 60_000 : 60_000;
    // A read, a setting, a screenshot or a terminate, each answered in seconds.
    default:
      return 60_000;
  }
}

/** Whether our own limit stopped the run. simctl may still have exited 0, its output cut short. */
function stoppedAtLimit(result: SimctlResult): boolean {
  return (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
}

/**
 * Whether the run came to an exit of its own: an exit status, with no signal and no error of the
 * run's own. Only then does what simctl said about the outcome count.
 */
function exited(result: SimctlResult): boolean {
  return !result.error && result.signal == null && typeof result.status === "number";
}

/** A run's output, or an error that names the command and holds what simctl said. */
function simctlOutput(args: string[], result: SimctlResult, limitMs: number): string {
  if (stoppedAtLimit(result))
    throw new Error(
      `simctl ${args.join(" ")}: stopped after ${limitMs / 1000} s with no answer\n${result.stderr}`,
    );
  // Any other error of the run's own, even at exit 0, leaves its output untrusted: with ENOBUFS,
  // all it printed past the buffer was dropped, and a token there would go unseen.
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code ?? result.error.message;
    throw new Error(`simctl ${args.join(" ")}: the run failed with ${code}\n${result.stderr}`);
  }
  // A run a signal ended said what it had up to then, which is no answer.
  if (result.signal)
    throw new Error(`simctl ${args.join(" ")}: ended by ${result.signal}\n${result.stderr}`);
  if (result.status !== 0) throw new Error(`simctl ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/**
 * A simctl command that changes the device, run once. One stopped at its limit,
 * or timed out by CoreSimulator, may still have taken effect, so it fails
 * instead of running again.
 */
export function simctlOnce(args: string[], run: SimctlRunner = xcrunSimctl): string {
  const limit = simctlLimit(args);
  return simctlOutput(args, run(args, limit), limit);
}

function simctl(...args: string[]) {
  return simctlOnce(args);
}

const SIMCTL_READ_ATTEMPTS = 3;
const SIMCTL_READ_PAUSE = 1_000;

/** A whole read's time limit, across its attempts and the pauses between them, by `now`. */
export type ReadLimit = { ms: number; now: () => number };

/**
 * Whether simctl's diagnostic on stderr says CoreSimulator did not answer in
 * time: ETIMEDOUT, `(domain=NSPOSIXErrorDomain, code=60)`. Every domain and
 * code it names must be that one, so another error that mentions a timeout is
 * not asked again. Only a diagnostic that names no domain or code at all falls
 * back to the words "Operation timed out".
 */
function simctlTimedOut(stderr: string): boolean {
  const rest = stderr.replace(/domain=NSPOSIXErrorDomain, code=60\b/g, "");
  if (/\b(?:domain|code)=/.test(rest)) return false;
  return rest !== stderr || rest.includes("Operation timed out");
}

/**
 * A simctl command that only reads, such as `pbpaste`. On a loaded machine
 * CoreSimulator can time out before it answers (#1039), which is no result of
 * the app's, so the read is asked again: three times at most, a second apart,
 * and then it fails with the last error. A read our own limit stopped is the
 * same thing without CoreSimulator's word for it, and is asked again too. Any
 * other error fails at once, including one of the run's own such as ENOBUFS,
 * and CoreSimulator's timeout counts only from a run that came to an exit of
 * its own, not one a signal ended. Never use it for a command that changes the
 * device: one that timed out may still have taken effect.
 *
 * With `total`, the read has `total.ms` in all from its start: each attempt is
 * given the smaller of its own limit and what is left, no attempt starts once
 * it is spent, and it fails rather than pause when the pause would spend it.
 * A last attempt stopped at a limit that `total` cut short fails as `total`
 * running out, not as its own limit.
 */
export function simctlRead(
  args: string[],
  run: SimctlRunner = xcrunSimctl,
  pause: (ms: number) => void = sleepSync,
  total?: ReadLimit,
): string {
  const limit = simctlLimit(args);
  const clock = total?.now ?? (() => 0);
  const end = total ? clock() + total.ms : Infinity;
  const ranOut = () => new Error(`simctl ${args.join(" ")}: ran out of its ${total?.ms} ms`);
  for (let attempt = 1; ; attempt += 1) {
    const left = end - clock();
    if (left <= 0) throw ranOut();
    const within = Math.min(limit, left);
    const result = run(args, within);
    const timedOut =
      stoppedAtLimit(result) ||
      (exited(result) && result.status !== 0 && simctlTimedOut(result.stderr));
    if (!timedOut || attempt === SIMCTL_READ_ATTEMPTS) {
      if (stoppedAtLimit(result) && within < limit) throw ranOut();
      return simctlOutput(args, result, within);
    }
    if (end - clock() <= SIMCTL_READ_PAUSE) throw ranOut();
    pause(SIMCTL_READ_PAUSE);
  }
}

/** Block for `ms`, as the synchronous simctl runs around it do. */
function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The screen as a PNG. iPhone Duo has two displays, and simctl takes the inner
 * one unless told otherwise, so there the picture is of the display in use.
 */
function screenshot(file: string): Display | null {
  const active =
    process.env.CLAWTRATE_IOS_FORM === "duo" ? (displays().find((d) => d.active) ?? null) : null;
  simctl("io", env.device, "screenshot", ...(active ? [`--display=${active.id}`] : []), file);
  return active;
}

/** What `launch` last started the app with. */
let launchArgs: string[] = [];
/** When `launch` or `activate` last started the app: a crash report since then is its own (#1957). */
let launchedAt = Date.now();

/**
 * Start the app, naming the gateway the check runs as the development gateway
 * (so the pairing screen shows the dev tool's approve command). `fresh` first
 * resets the device's Keychain: the app starts with no gateway and a new key.
 */
export function launch(options: {
  fresh?: boolean;
  devGateway: string;
  switcherProbePort?: number;
  args?: string[];
}) {
  quit();
  if (options.fresh) simctl("keychain", env.device, "reset");
  launchedAt = Date.now();
  launchArgs = [
    "-ClawtrateDevGatewayURL",
    options.devGateway,
    "-ClawtrateDevGatewayInstance",
    env.instance,
    ...(options.switcherProbePort === undefined
      ? []
      : ["-ClawtrateSwitcherProbePort", String(options.switcherProbePort)]),
    ...(options.args ?? []),
  ];
  simctl("launch", env.device, env.bundle, ...launchArgs);
}

/**
 * Whether a launch that came to an exit of its own found no process (#1216): the Simulator's
 * launch service got neither a process nor an error back for the app, and said so as ESRCH,
 * `(domain=NSPOSIXErrorDomain, code=3)`. Every domain and code it names must be that one.
 */
function foundNoProcess(result: SimctlResult): boolean {
  if (!exited(result) || result.status === 0) return false;
  const rest = result.stderr.replace(/domain=NSPOSIXErrorDomain, code=3\b/g, "");
  const words = `Application launch for '${env.bundle}' did not return a process handle nor launch error.`;
  return rest !== result.stderr && !/\b(?:domain|code)=/.test(rest) && rest.includes(words);
}

/**
 * Bring the app back to the front, as tapping it again would. A running app
 * only comes forward. One that is no longer running starts with what `launch`
 * gave it, so it can still reach the Simulator probe. A launch that fails
 * fails at once, except one that found no process when a return check follows
 * (`checked`): true is returned, for `backInFront` or `backWhereItWas` to ask
 * the device where the app is, and to say it.
 */
export function activate({
  checked = false,
  run = xcrunSimctl,
}: { checked?: boolean; run?: SimctlRunner } = {}): boolean {
  const args = ["launch", env.device, env.bundle, ...launchArgs];
  const limit = simctlLimit(args);
  // A launch here can start a new process, so a report from before it is an earlier death's.
  launchedAt = Date.now();
  const result = run(args, limit);
  if (checked && foundNoProcess(result)) return true;
  simctlOutput(args, result, limit);
  return false;
}

/** Put the app in the background without starting a Maestro flow. */
export function openSystemSettings() {
  simctl("launch", env.device, "com.apple.Preferences");
}

/** Whether an app runs on the device now, from the system's own list of the apps it launched. */
export function running(bundleId: string): boolean {
  return simctlRead(["spawn", env.device, "launchctl", "list"]).includes(
    `UIKitApplication:${bundleId}`,
  );
}

/**
 * How long the device's process list may take in all, across its attempts and pauses: one that
 * hangs ends the read within a minute. Each attempt has `simctlLimit`'s minute, and the relaunch
 * its two.
 */
const PROCESS_LIST_TOTAL_MS = 60_000;

/**
 * Where this Mac writes crash reports. The Simulator's apps run as this Mac's processes, so
 * their reports are written here too, and each names its device. The system later moves a
 * report it has dealt with to Retired, keeping its time, so both are searched.
 */
const CRASH_REPORTS = ["", "Retired"].map((sub) =>
  join(homedir(), "Library/Logs/DiagnosticReports", sub),
);

/** A crash report's exception type and the names of its crashed thread's top frames. */
type CrashSummary = { exception: string; frames: string[] };

/** How many of the crashed thread's frames a summary names, and how long each name may be. */
const CRASH_FRAMES = 5;
const FRAME_NAME_LIMIT = 200;
/** How much of a report's start is read for its header line, which is under 1 KiB. */
const HEADER_LIMIT = 4 * 1024;
/** How much of the app's own report is read past its header. One is a few hundred KiB. */
const BODY_LIMIT = 1024 * 1024;

/** A JSON object, or null for anything else. */
const record = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** An exception type or signal as a summary prints it: a name such as `EXC_CRASH`, or null. */
const codeName = (value: unknown) =>
  typeof value === "string" && /^[A-Z_]+$/.test(value) ? value : null;

/**
 * A frame's name as a summary prints it, or null when none of it may be printed. CI's log is
 * public: a name with a `/` may be a path and is dropped whole, addresses are taken out, and
 * what remains is one line of the characters of C++, Objective-C and Swift symbols.
 */
function frameName(value: unknown): string | null {
  if (typeof value !== "string" || value.includes("/")) return null;
  const kept = value
    .replace(/0x[0-9a-f]*/gi, "")
    .replace(/[^\w.$:<>~()[\]+,*&#\s-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, FRAME_NAME_LIMIT)
    .trim();
  return kept || null;
}

/** The app's crash from a report's body: its exception type and its top frames' names. */
function crashSummary(body: Record<string, unknown>): CrashSummary {
  const exception = record(body.exception);
  const type = codeName(exception?.type) ?? "unknown type";
  const signal = codeName(exception?.signal);
  const images = Array.isArray(body.usedImages) ? body.usedImages : [];
  const threads = Array.isArray(body.threads) ? body.threads : [];
  const faulting = typeof body.faultingThread === "number" ? body.faultingThread : 0;
  const frames = record(threads[faulting])?.frames;
  return {
    exception: signal ? `${type} (${signal})` : type,
    frames: (Array.isArray(frames) ? frames : []).slice(0, CRASH_FRAMES).map((each) => {
      const frame = record(each);
      const index = frame?.imageIndex;
      const image = typeof index === "number" ? record(images[index]) : null;
      return frameName(frame?.symbol) ?? frameName(image?.name) ?? "an unnamed frame";
    }),
  };
}

/** Up to `length` bytes of an open file, from `position`. */
function readAt(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let size = 0;
  while (size < length) {
    const got = readSync(fd, buffer, size, length - size, position + size);
    if (got === 0) break;
    size += got;
  }
  return buffer.subarray(0, size);
}

/**
 * One crash report (`.ips`: a JSON header line, then a JSON body): the app's crash on this
 * device written since `since`, or null for any other report. Its header is read first, and
 * only the app's own body is read, up to BODY_LIMIT. A report that may be the app's but can't be
 * read, or whose fields have the wrong types, is "unreadable". One that is gone by the time it
 * is read was moved to Retired, and is found there.
 */
function crashReport(
  file: string,
  since: number,
): { time: number; summary: CrashSummary } | "unreadable" | null {
  try {
    const time = statSync(file).mtimeMs;
    if (time < since) return null;
    const fd = openSync(file, "r");
    try {
      const start = readAt(fd, 0, HEADER_LIMIT);
      const end = start.indexOf("\n");
      if (end < 0) return "unreadable";
      const header = record(JSON.parse(start.toString("utf8", 0, end)));
      // Bug type 309 is a crash. One with no bundle id is another process's.
      if (typeof header?.bug_type !== "string") return "unreadable";
      if (header.bug_type !== "309" || header.bundleID === undefined) return null;
      if (typeof header.bundleID !== "string") return "unreadable";
      if (header.bundleID !== env.bundle) return null;
      const rest = readAt(fd, end + 1, BODY_LIMIT + 1);
      if (rest.length > BODY_LIMIT) return "unreadable";
      const body = record(JSON.parse(rest.toString("utf8")));
      if (typeof body?.coalitionName !== "string") return "unreadable";
      // The Simulator puts each of a device's processes in a coalition named after the device.
      if (body.coalitionName !== `com.apple.CoreSimulator.SimDevice.${env.device}`) return null;
      return { time, summary: crashSummary(body) };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "unreadable";
  }
}

/** A crash as a summary says it: its exception type, then its top frames' names. */
const crashWords = (crash: CrashSummary) =>
  `${crash.exception}, top frames ${crash.frames.join(" | ")}`;

/**
 * For steps Maestro says the app crashed in, a line naming its crash report written since `since`
 * (#1957), or saying there was none; for any other output, nothing. A report can be written a
 * moment after the crash, so it is looked for once a second for up to `waitMs`.
 */
export async function crashedWords(
  output: string,
  { since = launchedAt, reports = CRASH_REPORTS, waitMs = 5_000 } = {},
): Promise<string> {
  if (!/\bApp crashed\b/.test(output)) return "";
  const deadline = Date.now() + waitMs;
  let { crash, note } = crashState(reports, since);
  while (!crash && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    ({ crash, note } = crashState(reports, since));
  }
  return crash
    ? `\nIts crash report since it was launched: ${crashWords(crash)}${note}.`
    : `\nNo crash report for it was found since it was launched${note}.`;
}

/** What a search of the crash reports found, and what it couldn't search, as `note` says. */
type CrashState = { crash: CrashSummary | null; note: string; said: string };

/**
 * The app's newest crash on this device since `since`, from every report in `folders`. A report
 * or a folder that can't be read is counted and skipped, and never hides the others.
 */
function crashState(folders: string[], since: number): CrashState {
  let newest: { time: number; summary: CrashSummary } | null = null;
  let unreadable = 0;
  const unsearched: string[] = [];
  for (const folder of folders) {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch (error) {
      // A folder that isn't there holds no reports. An error's message names the folder, so
      // only its code is said.
      const code = (error as NodeJS.ErrnoException).code ?? "an error";
      if (code !== "ENOENT") unsearched.push(code);
      continue;
    }
    for (const name of names.filter((each) => each.endsWith(".ips"))) {
      const found = crashReport(join(folder, name), since);
      if (found === "unreadable") unreadable += 1;
      else if (found && (!newest || found.time > newest.time)) newest = found;
    }
  }
  const crash = newest?.summary ?? null;
  const gaps = [
    ...(unreadable ? [`${unreadable} unreadable report${unreadable === 1 ? "" : "s"}`] : []),
    ...unsearched.map((code) => `a folder of reports couldn't be searched: ${code}`),
  ];
  const note = gaps.length ? ` (${gaps.join("; ")})` : "";
  const said = crash
    ? `it crashed since the check began: ${crashWords(crash)}`
    : "no crash report for it was found since the check began";
  return { crash, note, said: `${said}${note}` };
}

/** The app's process: its PID, null when it has none, or why the process list couldn't be read. */
export type AppProcess = { pid: string | null } | { unread: string };

/** The app's process now, from the device's process list. */
export function appProcess(run: SimctlRunner = xcrunSimctl): AppProcess {
  try {
    const list = simctlRead(["spawn", env.device, "launchctl", "list"], run, sleepSync, {
      ms: PROCESS_LIST_TOTAL_MS,
      now: () => Date.now(),
    });
    // Each line is "PID\tStatus\tLabel". An app's label is "UIKitApplication:<bundle>[…]", and
    // its PID is "-" while the system holds its job with no process.
    const pid = list
      .split("\n")
      .map((line) => line.split("\t"))
      .find(([, , label = ""]) => label.split("[")[0] === `UIKitApplication:${env.bundle}`)?.[0];
    return { pid: pid !== undefined && /^\d+$/.test(pid) ? pid : null };
  } catch (error) {
    return { unread: (error as Error).message.trim() };
  }
}

/** When the app left the front, and its process then. */
export type Left = { since: number; before: AppProcess };

/** The time and the app's process, taken just before the app leaves the front. */
export function leaving(run: SimctlRunner = xcrunSimctl): Left {
  const since = Date.now();
  return { since, before: appProcess(run) };
}

/**
 * Whether iOS ended the app while it was away (#1109): its process `now` isn't the one it had
 * `before` it left, or it had none then. `ended` says what the two reads showed, with `left` the
 * PID it left with, and `unknown` says which read failed when they can't be compared. Null when it
 * is the same process.
 */
function continuity(
  before: AppProcess,
  now: AppProcess,
): { ended: string; left: string | null } | { unknown: string } | null {
  if ("unread" in before)
    return {
      unknown: `the device's process list couldn't be read when it left (${before.unread})`,
    };
  if ("unread" in now)
    return {
      unknown: `the device's process list couldn't be read once it was back (${now.unread})`,
    };
  if (before.pid !== null && before.pid === now.pid) return null;
  const was = before.pid ? `was PID ${before.pid}` : "wasn't running";
  const is = now.pid ? `is PID ${now.pid}` : "isn't running";
  return { ended: `Its process ${was} when it left and ${is} now.`, left: before.pid };
}

/**
 * How long the device's log since the app left may take to read in all, across its attempts and
 * pauses. The predicate keeps the answer to a few lines, but `log show` reads the device's store
 * from the start it is given, and a loaded runner has taken three minutes over a simctl command.
 */
const EXIT_LOG_TOTAL_MS = 2 * 60_000;

/**
 * RunningBoard's exit domains by number: the names and order of its own table in the iOS 26.3
 * runtime's RunningBoardServices, which are XNU's OS_REASON_* numbers (`tcc` is too short for
 * `strings` to show). The iOS 27 Simulator's log numbers jetsam, signal, frontboard, runningboard
 * and watchdog as here.
 */
const EXIT_DOMAINS = [
  ...["invalid", "jetsam", "signal", "codesigning", "hangtracer", "test", "dyld", "libxpc"],
  ...["objc", "exec", "frontboard", "tcc", "reportcrash", "coreanimation", "aggregated"],
  ...["runningboard", "skywalk", "settings", "libsystem", "foundation", "watchdog", "metal"],
  ...["watchkit", "guard", "analytics", "sandbox", "security", "endpoint-security", "ptrauth"],
  ...["bluetooth-chip", "port-space", "webkit", "backlightservices", "media", "rosetta"],
  ...["libignition", "bootmount"],
];

/** Jetsam's codes by number, from the same table: XNU's JETSAM_REASON_* numbers. */
const JETSAM_CODES = [
  ...["invalid", "generic", "memory-highwater", "vnode", "memory-vmpage-shortage"],
  ...["proc-thrashing", "fc-thrashing", "per-process-limit", "disk-space-shortage", "idle-exit"],
  ...["zone-map-exhaustion", "vmcompressor-thrashing", "vmcompressor-space-shortage", "low-swap"],
];

/**
 * The exit records of the app's process in the device's log, as the iOS 27 Simulator writes them:
 * runningboardd's exit status from launchd (its domain, code and wait status), and in SpringBoard,
 * FrontBoard's and RunningBoard's exit context. The context's status is RunningBoard's
 * `<RBSProcessExitStatus| domain:NAME(N) code:CODE>`, where CODE is a name with its number in
 * brackets, or the number alone, in digits or hex.
 */
const EXIT_RECORDS = [
  /^\[app<[^>]*>:(?<pid>\d+)\] termination reported by launchd \((?<domain>\d+), (?<code>\d+), \d+\)$/,
  /^\[app<[^>]*>:(?<pid>\d+)\] Process exited: (?<context><RBSProcessExitContext\| .*>)\.$/,
  /^Firing exit handlers for (?<pid>\d+) with context (?<context><RBSProcessExitContext\| .*>)$/,
];
const EXIT_STATUS =
  /^<RBSProcessExitContext\| specific, status:<RBSProcessExitStatus\| domain:[\w-]+\((?<domain>\d+)\) code:(?:[\w-]+\()?(?<code>\d+|0x[0-9a-f]+)\)?>/;

/** A log record's time in ms, from `log show`'s "2026-11-03 16:50:56.448969-0500", or NaN. */
const logTime = (value: unknown) =>
  typeof value === "string"
    ? Date.parse(value.replace(/^(\S+) (\S{8}(?:\.\d{1,3})?)\d*([+-]\d\d)(\d\d)$/, "$1T$2$3:$4"))
    : NaN;

/**
 * Why process `pid` ended since `since`, from its exit record in the device's own log (#1213). Only
 * these words, the domain and the code are said: each by its name in RunningBoard's tables above,
 * or in digits. Its records whose status has another shape are "unknown" when no other record of
 * it says more. Domain 0 from launchd, like the context "voluntary", is a process that exited by
 * itself. A read that failed, ran out of time or was cut short says so, never that no record was
 * found.
 */
function exitReason(pid: string, since: number, run: SimctlRunner): string {
  const from = new Date(since).toISOString();
  let log: string;
  try {
    log = simctlRead(
      [
        "spawn",
        env.device,
        "log",
        "show",
        "--start",
        `${from.slice(0, 10)} ${from.slice(11, 19)}+0000`,
        "--style",
        "ndjson",
        "--predicate",
        `(process == "runningboardd" OR process == "SpringBoard") AND eventMessage CONTAINS "${pid}"`,
      ],
      run,
      sleepSync,
      { ms: EXIT_LOG_TOTAL_MS, now: () => Date.now() },
    );
  } catch (error) {
    return `The device's log couldn't be read for why it ended (${(error as Error).message.trim()}).`;
  }
  let unknown = false;
  for (const line of log.split("\n")) {
    let entry: Record<string, unknown> | null;
    try {
      entry = record(JSON.parse(line));
    } catch {
      continue;
    }
    // `--start` is to the whole second, and each record says its own time. One that doesn't may be
    // from before.
    const message = entry?.eventMessage;
    if (typeof message !== "string" || !(logTime(entry?.timestamp) >= since)) continue;
    const found = EXIT_RECORDS.map((shape) => message.match(shape)?.groups).find(Boolean);
    if (found?.pid !== pid) continue;
    const { domain, code } =
      found.context === undefined
        ? found
        : /^<RBSProcessExitContext\| voluntary[,>]/.test(found.context)
          ? { domain: "0", code: "0" }
          : (found.context.match(EXIT_STATUS)?.groups ?? {});
    if (domain === undefined || code === undefined) {
      unknown = true;
      continue;
    }
    if (domain === "0") return "The device's log says it exited by itself.";
    const name = EXIT_DOMAINS[Number(domain)];
    const reason = domain === "1" ? JETSAM_CODES[Number(code)] : undefined;
    return `The device's log says it ended with domain ${name ? `${name} (${domain})` : domain}, code ${reason ? `${reason} (${code})` : code}.`;
  }
  return unknown
    ? "The device's log has its exit record, but the reason in it is unknown."
    : `The device's log holds no exit record for PID ${pid} since it left.`;
}

/**
 * Why the app's process ended: its crash report, or with none, its exit record in the device's log,
 * read only then. A process that wasn't running when it left has no exit to look for.
 */
const endedWhy = (
  { crash, note }: CrashState,
  left: string | null,
  since: number,
  run: SimctlRunner,
) =>
  crash
    ? `It crashed since it left: ${crashWords(crash)}${note}.`
    : `No crash report${note}.${left ? ` ${exitReason(left, since, run)}` : ""}`;

/** What the device says of the app: whether its process runs and whether it crashed. No paths. */
function findings(
  run: SimctlRunner,
  reports: string[],
  since: number,
): { running: boolean; gone: boolean; crash: CrashSummary | null; said: string } {
  const app = appProcess(run);
  const running = "pid" in app && app.pid !== null;
  const gone = "pid" in app && app.pid === null;
  const state =
    "unread" in app
      ? `the device's process list couldn't be read (${app.unread})`
      : running
        ? `the app's process is running (PID ${app.pid})`
        : "the app's process isn't running";
  const { crash, said } = crashState(reports, since);
  return { running, gone, crash, said: `${state}, and ${said}` };
}

/** What a launch that found no process said (#1216), in fixed words: no device, path or argument. */
const NO_PROCESS =
  "found no process: simctl said the app's launch returned neither a process nor an error (NSPOSIXErrorDomain code 3)";

/**
 * Wait for the app to come back to the front after `activate()` (#1100), with `wait`: Maestro's
 * steps that wait for Home, under the name given. When Home doesn't show, the device is asked
 * why: whether the app's process runs, and whether a crash report for it was written since
 * `since`; a process that is gone with no crash report has its exit record looked for (#1213). The
 * run's report says what it said, and so does a failure. A crash is the app's own
 * failure, so it fails at once. An app that runs but stayed behind is launched once more and
 * waited for again, and a second miss fails. Even when Home shows then, a crash written since
 * fails it, and so does a process other than the one it had `before` it left (#1109). Anything
 * else fails at once. A read that fails is named instead, and never hides Maestro's own failure.
 * When the launch `activate()` made found no process (`noProcess`, #1216), a notice says so, and so
 * does any failure. The launch once more is still the only one, and one that finds no process fails.
 */
export async function backInFront(
  wait: (name: string) => Promise<unknown>,
  {
    since,
    before: leftAs,
    noProcess = false,
    annotate,
    run = xcrunSimctl,
    reports = CRASH_REPORTS,
  }: Left & {
    noProcess?: boolean;
    annotate: (message: string, type: "notice") => Promise<unknown>;
    run?: SimctlRunner;
    reports?: string[];
  },
): Promise<void> {
  const missed = (name: string) =>
    wait(name).then(
      () => null,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
  const launched = noProcess ? [`The launch that brought it back ${NO_PROCESS}.`] : [];
  const fail = (failure: Error, ...lines: string[]) =>
    new Error([failure.message, ...launched, ...lines].join("\n"), { cause: failure });

  if (noProcess) await annotate(`The launch that brought the app back ${NO_PROCESS}.`, "notice");
  const first = await missed("back-in-front");
  if (!first) return;
  const before = findings(run, reports, since);
  // Gone with no crash report: why iOS ended it, from the device's own log (#1213).
  const left = "pid" in leftAs ? leftAs.pid : null;
  const why = before.gone && !before.crash && left ? ` ${exitReason(left, since, run)}` : "";
  await annotate(
    `Home didn't show after the app was brought back: ${before.said}.${why}`,
    "notice",
  );
  const found = `When Home didn't show, ${before.said}.${why}`;
  if (before.crash || !before.running) throw fail(first, found);

  let again: boolean;
  try {
    again = activate({ checked: true, run });
  } catch (error) {
    throw fail(first, found, `Launching it once more failed: ${(error as Error).message.trim()}`);
  }
  if (again) throw fail(first, found, `Launching it once more ${NO_PROCESS}.`);
  const second = await missed("back-in-front-again");
  if (!second) {
    // The process is read before the crash reports, as in `findings`, so a report written during
    // that read is found. The process may have ended after it was asked about: one more launch
    // then started it again, and Home shows as it would after any cold start.
    const compared = continuity(leftAs, appProcess(run));
    const state = crashState(reports, since);
    await annotate(
      `Home showed after the app was launched once more, and ${state.said}.`,
      "notice",
    );
    // A new process is said first, with its crash since the app left if it has one.
    if (compared && "ended" in compared) {
      const why = endedWhy(state, compared.left, since, run);
      const ended = `iOS had ended the app while it was away. ${compared.ended} ${why}`;
      throw fail(first, found, `After one more launch Home showed, but ${ended}`);
    }
    if (state.crash)
      throw fail(first, found, `After one more launch Home showed, but ${state.said}.`);
    if (compared) {
      const unknown = `whether iOS ended the app while it was away isn't known: ${compared.unknown}`;
      await annotate(`Home showed after one more launch, but ${unknown}.`, "notice");
    }
    return;
  }
  const after = findings(run, reports, since);
  await annotate(`Home didn't show after one more launch either: ${after.said}.`, "notice");
  throw fail(second, found, `After one more launch, ${after.said}.`);
}

/**
 * Check, right after `activate()`, that the app is where it was when it `left` (#1109), with
 * `wait`: Maestro's steps under `name`. A cold start opens on Home, so an app iOS ended while it
 * was away comes back on Home, as if it had left its screen by itself. So its process is read
 * first. A PID other than the one it left with, or none then, means iOS ended it: the check
 * fails at once and says so, with the app's crash since it left or, with no crash report, why the
 * device's log says its process ended (#1213). It isn't launched again, since the check is that its
 * screen survives, and a relaunch can't show that. The same process is left to `wait`, whose
 * failure is the check's. A process list that couldn't be read is named after that failure.
 * When the launch `activate()` made found no process (`noProcess`, #1216), each failure says so too.
 * It isn't launched again then either: the same process is where it was if it came forward, and
 * `wait` shows whether it did.
 */
export async function backWhereItWas(
  name: string,
  wait: (name: string) => Promise<unknown>,
  {
    since,
    before,
    noProcess = false,
    run = xcrunSimctl,
    reports = CRASH_REPORTS,
  }: Left & { noProcess?: boolean; run?: SimctlRunner; reports?: string[] },
): Promise<void> {
  const launched = noProcess ? `\nThe launch that brought it back ${NO_PROCESS}.` : "";
  const compared = continuity(before, appProcess(run));
  if (compared && "ended" in compared) {
    const why = endedWhy(crashState(reports, since), compared.left, since, run);
    throw new Error(
      `iOS ended the app while it was away, so "${name}" can't find it where it was. ${compared.ended} ${why}${launched}`,
    );
  }
  try {
    await wait(name);
  } catch (error) {
    if (!compared && !noProcess) throw error;
    const failed = error instanceof Error ? error.message : String(error);
    const unknown = compared
      ? `\nWhether iOS ended the app while it was away isn't known: ${compared.unknown}.`
      : "";
    throw new Error(`${failed}${launched}${unknown}`, { cause: error });
  }
}

/** Delete the app and install it again: iOS removes its data with it, not its Keychain items. */
export function reinstall() {
  quit();
  simctl("uninstall", env.device, env.bundle);
  simctl("install", env.device, need("CLAWTRATE_IOS_APP"));
}

/** What the device's pasteboard holds. */
export function pasteboard(): string {
  return simctlRead(["pbpaste", env.device]);
}

/** Put text on the pasteboard and verify it before the named step uses it. */
export function setPasteboard(
  step: string,
  text: string,
  run: SimctlRunner = xcrunSimctl,
  pause: (ms: number) => void = sleepSync,
) {
  const device = env.device;
  const attempts = 3;
  const limit = 15_000;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    // A timed-out write may have taken effect. The read-back decides whether to try again.
    run(["pbcopy", device], limit, text);
    const read = run(["pbpaste", device], limit);
    if (exited(read) && read.status === 0 && read.stdout === text) return;
    if (attempt < attempts) pause(1_000);
  }
  // The command output can hold a setup token.
  throw new Error(
    `Clipboard step "${step}": simctl pbpaste could not confirm the write after ${attempts} attempts.`,
  );
}

/** Clear setup codes even if the write landed but its read-back failed. */
export async function withSetupCode(
  step: string,
  code: string,
  use: () => Promise<unknown>,
  write: (step: string, text: string) => void = setPasteboard,
): Promise<void> {
  let cleanupFailure: { error: unknown } | undefined;
  try {
    write(step, code);
    await use();
  } finally {
    try {
      write(`clear ${step}`, "");
    } catch (error) {
      cleanupFailure = { error };
    }
  }
  if (cleanupFailure) throw cleanupFailure.error;
}

/** The system's text size, as Settings, Accessibility, Larger Text sets it. */
export function textSize(size: "large" | "accessibility-extra-extra-extra-large") {
  simctl("ui", env.device, "content_size", size);
}

/**
 * The system's Reduce Motion, as Settings, Accessibility, Motion sets it.
 * Launch the app again afterwards, so it reads the new setting as it starts.
 */
export function reduceMotion(on: boolean) {
  simctl(
    "spawn",
    env.device,
    "defaults",
    "write",
    "com.apple.Accessibility",
    "ReduceMotionEnabled",
    "-bool",
    String(on),
  );
}

/** The built app's Info.plist value for a key. */
export function infoPlist(key: string): string {
  const result = spawnSync(
    "plutil",
    ["-extract", key, "raw", "-o", "-", join(need("CLAWTRATE_IOS_APP"), "Info.plist")],
    {
      encoding: "utf8",
    },
  );
  if (result.status !== 0) throw new Error(`Info.plist has no ${key}`);
  return result.stdout.trim();
}

/**
 * The newest app-switcher snapshot under `root`. iOS replaces its snapshots as the app leaves the
 * front, so one listed can have gone by the time it is read (#1235): it is skipped.
 */
export function newestSnapshot(root: string): { path: string; time: number } | undefined {
  const found: Array<{ path: string; time: number }> = [];
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ktx")) {
        const time = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
        if (time !== undefined) found.push({ path, time });
      }
    }
  };
  walk(root);
  return found.sort((a, b) => b.time - a.time)[0];
}

/**
 * The newest app-switcher snapshot iOS saved in the app's container, as pixels,
 * once one newer than `after` exists, waited for `ms` at most. iOS writes it as
 * the app leaves the front. One that goes before it is converted is looked for again.
 */
export async function switcherSnapshot(after: number, ms = 60_000) {
  const container = simctlRead(["get_app_container", env.device, env.bundle, "data"]).trim();
  const root = join(container, "Library/SplashBoard/Snapshots");
  const png = join(OUTPUT, "switcher.png");
  const snapshot = await until(
    "the switcher's snapshot",
    async () => {
      const latest = newestSnapshot(root);
      return latest && latest.time > after && snapshotAsPng(latest.path, png) ? latest : null;
    },
    ms,
  );
  return { ...decodePng(readFileSync(png)), savedAt: snapshot.time };
}

/**
 * Write a snapshot as a PNG, from a copy iOS can't replace. False when the snapshot has gone; any
 * other failure throws. `sips` ends well having written nothing for a file it can't read, so the
 * PNG of an earlier snapshot is removed first and this one must be there.
 */
export function snapshotAsPng(path: string, png: string): boolean {
  const copy = `${png}.ktx`;
  try {
    copyFileSync(path, copy);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  rmSync(png, { force: true });
  const converted = spawnSync("sips", ["-s", "format", "png", copy, "--out", png], {
    encoding: "utf8",
  });
  if (converted.status !== 0 || !existsSync(png))
    throw new Error(`Could not read the snapshot: ${converted.stderr}`);
  return true;
}

/**
 * The screen now, whole, as pixels. On iPhone Duo it is the display in use, and
 * `pointsWide` is that display's width in points.
 */
export function frame(): { width: number; data: Uint8Array; pointsWide: number | null } {
  const file = join(OUTPUT, "frame.png");
  const shown = screenshot(file);
  const image = decodePng(readFileSync(file));
  return { width: image.width, data: image.data, pointsWide: shown?.width ?? null };
}

// How `moves` tells motion from stillness (#500). Every creature's working pose loops every
// WORKING_LOOP_MS and never holds a pose (`AVATAR_MOTIONS`), so a frame looks like the first only
// when it lands at about the same point of the loop, or its mirror. By Marlow's bob alone, 4 px at
// the iPhone's 3x, where a quarter pixel changes an edge's pixels by more than MOTION_TOLERANCE,
// that is about one frame in seven. A frame is a whole-screen screenshot, decoded here. On a hosted
// runner the first of a look took 8 to 19 s and each one after it 3 to 13 s, so the eight seconds
// `moves` used to look could compare only one frame with the first.

/** A creature's working pose repeats this often, in milliseconds. */
export const WORKING_LOOP_MS = 600;
/** More than this in any channel of any pixel of the region is motion. */
export const MOTION_TOLERANCE = 24;
/**
 * The frames after the first that must all look like it before `moves` says still. Six, each at
 * its own point of the loop, all do so by chance about once in 25,000 looks, by the bob alone.
 */
export const MOVES_FRAMES = 6;
/**
 * How long `moves` looks at the least after its first frame before it says still, as it did
 * before: thirteen loops, so a hitch in the app shorter than this isn't taken for a still avatar.
 */
export const MOVES_MIN_MS = 8_000;
/**
 * When `moves` stops however few frames it has, counted from before its first frame, a frame past
 * it at most: after a first frame of 19 s, frames of 13 s each still reach MOVES_FRAMES.
 */
export const MOVES_LIMIT_MS = 120_000;

/**
 * What `moves` has seen: how long its first frame took, the frames it compared with that one, by
 * how long after the first began, the largest difference in any channel of any pixel, and its
 * answer once it has one.
 */
export type Look = {
  firstMs: number;
  frames: number;
  ms: number;
  largest: number;
  answer: "moved" | "still" | undefined;
};

/**
 * `look` with one more frame, `next`, taken by `ms` after `first` began: "moved" once a frame
 * differs from the first by more than MOTION_TOLERANCE, "still" once MOVES_FRAMES frames over
 * MOVES_MIN_MS after the first was taken, or any number by MOVES_LIMIT_MS, all look like it, and
 * no answer before.
 */
export function lookAgain(
  look: Look,
  first: readonly number[],
  next: readonly number[],
  ms: number,
): Look {
  let difference = 0;
  for (let i = 0; i < first.length; i += 1)
    difference = Math.max(difference, Math.abs(next[i]! - first[i]!));
  const frames = look.frames + 1;
  const still =
    (frames >= MOVES_FRAMES && ms - look.firstMs >= MOVES_MIN_MS) || ms >= MOVES_LIMIT_MS;
  return {
    firstMs: look.firstMs,
    frames,
    ms,
    largest: Math.max(look.largest, difference),
    answer: difference > MOTION_TOLERANCE ? "moved" : still ? "still" : undefined,
  };
}

/** A look as the run's notice gives it, pass or fail: how long a frame takes on this machine (#500). */
export function lookWords(look: Look): string {
  return (
    `The avatar ${look.answer === "moved" ? "moved" : "stood still"}: ${look.frames + 1} frames ` +
    `over ${(look.ms / 1000).toFixed(1)} s, the first in ${(look.firstMs / 1000).toFixed(1)} s, ` +
    `the largest difference ${look.largest}.`
  );
}

/**
 * Why `moves` saw no motion, with none of the pictures: the frames it took and over how long, the
 * largest difference it saw, and whether the avatar was still working on screen afterwards. A run
 * that ended takes the avatar out of its working pose, into poses that mostly hold still.
 */
export function stillWords(look: Look, working: boolean): string {
  return (
    `The avatar did not move: ${look.frames + 1} frames over ${(look.ms / 1000).toFixed(1)} s, ` +
    `none of the ${look.frames} after the first more than ${MOTION_TOLERANCE} from it in any ` +
    `channel (the largest difference was ${look.largest}). ` +
    (working
      ? "It was still avatar-working on screen afterwards."
      : "It was no longer avatar-working on screen afterwards: the bot had stopped working.")
  );
}

/**
 * Whether a region of the screen changes from frame to frame, as `lookAgain` says. Before each
 * frame after the first it waits a random part of WORKING_LOOP_MS, so each lands at its own point
 * of the loop whatever a frame takes on this machine. `region` is in points, and `pointsWide` is
 * the screen's width in points.
 */
export async function moves(
  region: { x1: number; y1: number; x2: number; y2: number },
  pointsWide: number,
): Promise<Look> {
  const crop = ({ width, data, pointsWide: shown }: ReturnType<typeof frame>) => {
    // As in `screen`: a side safe area can keep every element narrower than the display.
    const scale = width / (shown ?? pointsWide);
    const out: number[] = [];
    for (let y = Math.round(region.y1 * scale); y < Math.round(region.y2 * scale); y += 1)
      for (let x = Math.round(region.x1 * scale); x < Math.round(region.x2 * scale); x += 1) {
        const i = (y * width + x) * 4;
        out.push(data[i]!, data[i + 1]!, data[i + 2]!);
      }
    return out;
  };
  const started = Date.now();
  const first = crop(frame());
  const firstMs = Date.now() - started;
  let look: Look = { firstMs, frames: 0, ms: firstMs, largest: 0, answer: undefined };
  while (!look.answer) {
    await new Promise((resolve) => setTimeout(resolve, Math.random() * WORKING_LOOP_MS));
    look = lookAgain(look, first, crop(frame()), Date.now() - started);
  }
  return look;
}

/** A message the gateway adds to a task as the bot's, with no run (`chat.inject`). */
export async function inject(sessionKey: string, message: string): Promise<void> {
  await gatewayCall("chat.inject", { sessionKey, message });
}

/** Close the app, as the person would. */
export function quit(run: SimctlRunner = xcrunSimctl) {
  const args = ["terminate", env.device, env.bundle];
  const limit = simctlLimit(args);
  const result = run(args, limit);
  // An app that is not running has nothing to close, said by a run that came to its own exit.
  if (exited(result) && /found nothing to terminate/.test(result.stderr)) return;
  simctlOutput(args, result, limit);
}

/** An OpenClaw command on the checks' instance, through the dev tool's guarded runner. */
export async function openclaw(args: string[]): Promise<string> {
  const result = await openInstance(env.instance).runner.run(args);
  if (result.status !== 0)
    throw new Error(`openclaw ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

export function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  return callGateway<T>(openInstance(env.instance), method, params);
}

/**
 * A client of the check's own on the instance, paired with the scopes it names. The
 * OpenClaw command asks for the fewest scopes a method needs, and some requests need admin.
 */
export function operator(displayName: string, scopes: string[]): Promise<OperatorSession> {
  return openOperator(openInstance(env.instance), displayName, scopes, []);
}

/** A folder in the instance's own state for a bot's workspace. */
export function workspaceFor(name: string): string {
  return join(openInstance(env.instance).stateDir, "workspaces", name);
}

/**
 * The checks' gateway's log, as the dev tool keeps it in the instance's run folder (or at `path`):
 * "" when there is none, and null when it can't be read. It never throws: a failure's report
 * goes on without it.
 */
export function gatewayLog(path?: string): string | null {
  try {
    const file = path ?? join(openInstance(env.instance).runDir, "gateway.log");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  } catch {
    return null;
  }
}

/** Save the logs of this run before the dev tool removes them. */
export function saveDevLogs(
  instance: string,
  runId: string,
  { output = join(OUTPUT, "logs"), ...paths }: { output?: string; runRoot?: string } = {},
): void {
  try {
    const { connectionFile, runDir } = openInstance(instance, paths);
    const connection = readDevConnection(connectionFile);
    if (!connection?.token || connection.runId !== runId) return;
    mkdirSync(output, { recursive: true });
    for (const name of ["gateway.log", "provider.log"]) {
      try {
        const log = readFileSync(join(runDir, name), "utf8");
        // One check puts the gateway token in a scripted conversation.
        writeFileSync(join(output, name), log.replaceAll(connection.token, "[redacted]"), {
          mode: 0o600,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          console.warn(`Could not save the development gateway's ${name}.`);
      }
    }
  } catch {
    console.warn("Could not prepare the development gateway's logs for upload.");
  }
}

/** Keep this task's scripted reply open until the check has observed the live run. */
export function holdStreamCompletion(key: string): () => void {
  const path = join(openInstance(env.instance).runDir, IOS_STREAM_HOLD_FILE);
  writeFileSync(path, key, { flag: "wx", mode: 0o600 });
  return () => rmSync(path, { force: true });
}

export type Device = {
  requestId?: string;
  deviceId?: string;
  displayName?: string;
  scopes?: string[];
};

export async function devices(): Promise<{ pending: Device[]; paired: Device[] }> {
  const listed = parseJsonOutput<{ pending?: Device[]; paired?: Device[] }>(
    await openclaw(["devices", "list", "--json"]),
  );
  return { pending: listed.pending ?? [], paired: listed.paired ?? [] };
}

/** `pnpm dev-gateway <command> --instance <the checks' instance>`. */
export function devGateway(command: string) {
  const result = spawnSync(
    process.execPath,
    [join(REPO, "tools/dev-gateway/src/cli.ts"), command, "--instance", env.instance],
    {
      cwd: REPO,
      encoding: "utf8",
    },
  );
  if (result.status !== 0)
    throw new Error(`dev-gateway ${command}: ${result.stdout}${result.stderr}`);
  return result.stdout;
}

/**
 * Wait for a condition on the gateway's side, checked every half second. `what` names it in the
 * failure: as a function, by what it says once the time is up.
 */
export async function until<T>(
  what: string | (() => string),
  check: () => Promise<T | null | undefined>,
  ms = 60_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end)
      throw new Error(`Timed out waiting for ${typeof what === "string" ? what : what()}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * Which side ended a connection through the proxy first: the app, the gateway, or the check's own
 * proxy (`cut`). A side ended it when it sent a close frame or the end of its stream. A socket that
 * failed first says neither, so then it is unknown, and `failed` names the socket. `frame` is the
 * WebSocket close frame that side sent before its end, or null when it ended its socket with none.
 * The frame's code is null when it named none. Its reason is kept only when it is empty or one of
 * `CLOSE_REASONS`, and is null otherwise, so no other words are kept.
 */
export type ProxiedClose = {
  by: "app" | "gateway" | "proxy" | "unknown";
  frame: { code: number | null; reason: string | null } | null;
  failed?: "app" | "gateway";
};

/**
 * One connection through the proxy: whether it asked for a WebSocket, whether the gateway answered
 * its `connect` with hello, whether it has closed, when it opened and closed, and which side closed
 * it, once the proxy has seen one end it. What it asked for isn't kept: it could hold a ticket or a
 * session key, and these are printed.
 */
export type ProxiedConnection = {
  upgrade: boolean;
  hello: boolean;
  closed: boolean;
  openedAt: number;
  closedAt: number | null;
  close?: ProxiedClose;
};

// The gateway sends hello as one text frame, `{"type":"res",...,"payload":{"type":"hello-ok",...}}`,
// with compression off (`perMessageDeflate: false`), and a server's frames are not masked.
const HELLO = Buffer.from('"type":"hello-ok"', "latin1");

/**
 * Whether the gateway's side of a connection has sent hello yet, fed each chunk in order. A frame
 * can split across chunks, so the end of each chunk is kept, no longer than the marker, and searched
 * with the next.
 */
export function helloWatcher(): (chunk: Buffer) => boolean {
  let tail = Buffer.alloc(0);
  let seen = false;
  return (chunk) => {
    if (seen) return true;
    const joined = Buffer.concat([tail, chunk]);
    seen = joined.includes(HELLO);
    tail = joined.subarray(Math.max(0, joined.length - (HELLO.length - 1)));
    return seen;
  };
}

/**
 * The most connects Reconnect may abandon before the one that settles. #678's run on a slow hosted
 * runner abandoned two, and three leaves room for a slower one. More is a retry storm.
 */
const MAX_ABANDONED = 3;

/**
 * Whether the WebSockets opened since Reconnect was tapped are one connection that stayed up (#611).
 * It passes up to three connections that closed without hello, then one that got hello and is
 * still open. A connect that never got hello was abandoned, not dropped: on a slow hosted runner
 * the app can give up on several connects the gateway hasn't answered and open another each time
 * (#611, #1032). Neither of the check's waits bounds how many: Maestro's 180 s wait for the
 * connected dot only limits how long they can go on, and the list is read after a separate wait of
 * up to 120 s for the status strip to go. So the cap does, and a fourth abandoned connect fails.
 * One that got hello and then closed has dropped, and two that each got hello are a drop and a
 * reconnect: both fail, as do a last connection without hello or no longer open, one without
 * hello that is still open, and none.
 */
export function reconnectedOnce(since: readonly ProxiedConnection[]): boolean {
  const last = since.at(-1);
  if (!last?.hello || last.closed) return false;
  const abandoned = since.slice(0, -1);
  return abandoned.length <= MAX_ABANDONED && abandoned.every((each) => !each.hello && each.closed);
}

/**
 * The close reasons a failure's message may quote, each a few fixed words. The app's own come from
 * its core and OpenClaw's client (2026.10.6). The gateway's come from OpenClaw 2026.11.10 for an
 * operator's connection. Any other reason could hold anything, so it isn't shown.
 */
const CLOSE_REASONS = new Set([
  // The app's, and OpenClaw's client's.
  "superseded",
  "protocol mismatch",
  "pairing request ended",
  "awaiting pairing approval",
  "connect rejected",
  "connect failed",
  "connect timeout",
  "connect challenge timeout",
  "connect challenge missing nonce",
  "event sequence gap",
  "tick timeout",
  // The gateway's.
  "gateway starting",
  "slow consumer",
  "service restart",
  "gateway shutting down",
  "credential-replaced",
  "credential-expired",
  "device-removed",
  "invalid-handshake",
  "gateway-auth-changed",
  "gateway-policy-changed",
]);

/** A close frame's reason as the proxy keeps it: empty or one of `CLOSE_REASONS`, or null. */
const keptReason = (reason: string): string | null =>
  reason === "" || CLOSE_REASONS.has(reason) ? reason : null;

/** A close's reason in a failure's message: one of `CLOSE_REASONS`, or that it had none or isn't shown. */
function reasonWords(reason: string | null): string {
  if (reason === "") return "no reason";
  return reason !== null && CLOSE_REASONS.has(reason) ? reason : "reason not shown";
}

/** Which side closed a connection, and the code and reason of its close frame, in words. */
function closedBy({ by, frame, failed }: ProxiedClose): string {
  if (by === "proxy") return "by the check's proxy";
  if (by === "unknown") return `after an error on the ${failed}'s socket, by which side unknown`;
  if (!frame) return `by the ${by}, with no close frame`;
  if (frame.code === null) return `by the ${by}, with no close code`;
  return `by the ${by}, close code ${frame.code} (${reasonWords(frame.reason)})`;
}

/**
 * One line per connection, each a WebSocket, with times in ms from `from`, and which side closed it
 * when the proxy saw that (`ProxiedClose`). One still open whose close the proxy has seen begun is closing.
 */
export function describeConnections(since: readonly ProxiedConnection[], from: number): string {
  if (since.length === 0) return "no WebSocket opened";
  return since
    .map((each, index) => {
      const by = each.close ? ` ${closedBy(each.close)}` : "";
      const state = each.closed
        ? `closed at +${each.closedAt! - from} ms${by}`
        : `open${by && `, closing${by}`}`;
      const hello = each.hello ? "hello" : "no hello";
      return `${index + 1}. WebSocket: ${hello}, opened at +${each.openedAt - from} ms, ${state}`;
    })
    .join("\n");
}

/** A WebSocket close frame: its code, or null when it names none, and its reason as sent. */
type CloseFrame = { code: number | null; reason: string };

const WEBSOCKET_UPGRADE = /\r\nupgrade:[ \t]*websocket[ \t]*\r\n/i;
/** The most of an HTTP head the close watcher reads before it stops looking for frames. */
const HEAD_LIMIT = 16_384;
const RPC_PREFIX_BYTES = 192;

/** What the gateway's answer to a WebSocket request settles for both sides' frames. */
export type Upgrade = { accepted: boolean; deflate: boolean };

/** Whether a side may send a frame that starts with these two bytes, given what came before it. */
function frameAllowed(
  first: number,
  second: number,
  side: "app" | "gateway",
  { deflate }: Upgrade,
  inMessage: boolean,
): boolean {
  const opcode = first & 0x0f;
  const last = (first & 0x80) !== 0;
  const compressed = (first & 0x40) !== 0;
  // RSV2 and RSV3 have no meaning, and only the app's frames are masked.
  if ((first & 0x30) !== 0 || (second & 0x80) !== (side === "app" ? 0x80 : 0)) return false;
  // A control frame (close, ping, pong) is whole, uncompressed and at most 125 bytes.
  if (opcode >= 0x8) return opcode <= 0xa && last && !compressed && (second & 0x7f) <= 125;
  // A message starts with a text or binary frame, and goes on only with continuations.
  if (opcode === 0x0) return inMessage && !compressed;
  return opcode <= 0x2 && !inMessage && (!compressed || deflate);
}

/** A close frame's payload read as a close, or null when its receiver would reject it. */
function closePayload(payload: Buffer): CloseFrame | null {
  if (payload.length === 0) return { code: null, reason: "" };
  if (payload.length === 1) return null;
  const code = payload.readUInt16BE(0);
  const reserved = code === 1004 || code === 1005 || code === 1006;
  const sent = (code >= 1000 && code <= 1014 && !reserved) || (code >= 3000 && code <= 4999);
  const reason = payload.subarray(2);
  return sent && isUtf8(reason) ? { code, reason: reason.toString("utf8") } : null;
}

/**
 * The first close frame `side` sends on a connection, fed that side's bytes in order. Frames start
 * after the head that opens a WebSocket: the gateway's 101 answer, which settles `upgrade`, or the
 * app's request, once the gateway has accepted it. Any other head has none. The answer's
 * `Sec-WebSocket-Accept` isn't checked: the checks' gateway is OpenClaw's own, which computes it. The watcher stops for
 * good at the first frame the other side would reject by its framing (`frameAllowed`, or a close
 * payload it can't read): after that, no bytes are known to be a frame. It copies a frame's
 * header, a close frame's payload (at most 125 bytes), and, when tracing RPCs, a short prefix
 * of unfragmented, uncompressed text frames. Null until a close frame is seen.
 */
export function closeWatcher(
  side: "app" | "gateway",
  upgrade: Upgrade,
  textFrame?: (prefix: string) => void,
): (chunk: Buffer) => CloseFrame | null {
  let head: string | null = "";
  let reading = true;
  let inMessage = false;
  let skip = 0;
  // The frame being read: its header, then a close frame's payload. `want` bytes are read next.
  const kept = Buffer.alloc(14 + (textFrame ? RPC_PREFIX_BYTES : 125));
  let have = 0;
  let want = 2;
  let found: CloseFrame | null = null;

  /** Whether frames follow this head. The gateway's head says so for the app's side too. */
  const opens = (text: string): boolean => {
    if (!WEBSOCKET_UPGRADE.test(text)) return false;
    if (side === "app") return text.startsWith("GET ");
    if (!text.startsWith("HTTP/1.1 101 ")) return false;
    upgrade.accepted = true;
    upgrade.deflate = /\r\nsec-websocket-extensions:[^\r]*\bpermessage-deflate\b/i.test(text);
    return true;
  };
  /** Go on with the `have` bytes kept, all `want` of them. Whether the frames are still valid. */
  const step = (): boolean => {
    const first = kept[0]!;
    const second = kept[1]!;
    if (have === 2 && !frameAllowed(first, second, side, upgrade, inMessage)) return false;
    const short = second & 0x7f;
    const size = short === 126 ? 4 : short === 127 ? 10 : 2;
    const header = size + (second & 0x80 ? 4 : 0);
    if (have < header) {
      want = header;
      return true;
    }
    const length =
      size === 4 ? kept.readUInt16BE(2) : size === 10 ? Number(kept.readBigUInt64BE(2)) : short;
    // Longer than any receiver takes.
    if (length > Number.MAX_SAFE_INTEGER) return false;
    const opcode = first & 0x0f;
    if (opcode === 0x8) {
      if (have < header + length) {
        want = header + length;
        return true;
      }
      const payload = Buffer.from(kept.subarray(header, header + length));
      for (let i = 0; header > size && i < length; i += 1)
        payload[i] = payload[i]! ^ kept[size + (i % 4)]!;
      found = closePayload(payload);
      return false;
    }
    if (opcode <= 0x2) inMessage = (first & 0x80) === 0;
    const wholeText = textFrame && opcode === 0x1 && (first & 0xc0) === 0x80;
    const prefix = wholeText ? Math.min(length, RPC_PREFIX_BYTES) : 0;
    if (have < header + prefix) {
      want = header + prefix;
      return true;
    }
    if (wholeText) {
      for (let i = 0; header > size && i < prefix; i += 1)
        kept[header + i] = kept[header + i]! ^ kept[size + (i % 4)]!;
      textFrame(kept.toString("latin1", header, header + prefix));
    }
    skip = length - prefix;
    have = 0;
    want = 2;
    return true;
  };
  return (chunk) => {
    if (!reading) return found;
    let at = 0;
    if (head !== null) {
      const before = head.length;
      head += chunk.toString("latin1", 0, Math.min(chunk.length, HEAD_LIMIT - before));
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        reading = head.length < HEAD_LIMIT;
        return null;
      }
      reading = opens(head.slice(0, end + 2));
      at = end + 4 - before;
      head = null;
    }
    while (reading && at < chunk.length) {
      // The app may send nothing more until the gateway has accepted.
      if (!upgrade.accepted) {
        reading = false;
        break;
      }
      const past = Math.min(skip, chunk.length - at);
      skip -= past;
      at += past;
      const taken = Math.min(want - have, chunk.length - at);
      chunk.copy(kept, have, at, at + taken);
      have += taken;
      at += taken;
      if (have === want) reading = step();
    }
    return found;
  };
}

// Only RPC names used by these checks. Correlation ids and payloads never leave the observer.
const TRACED_RPC = new Set([
  "connect",
  "agents.create",
  "agents.files.list",
  "agents.list",
  "agents.files.get",
  "agents.files.set",
  "agents.update",
  "chat.history",
  "chat.send",
  "config.get",
  "config.patch",
  "cron.status",
  "device.pair.request",
  "device.token.rotate",
  "gateway.identity.get",
  "models.authStatus",
  "models.list",
  "question.list",
  "session.reactions.list",
  "sessions.create",
  "sessions.list",
  "sessions.patch",
  "sessions.subscribe",
  "sessions.messages.subscribe",
  "skills.status",
  "tools.effective",
  "users.prefs.get",
  "users.self",
  "clawtrate-memory.list",
]);
const RPC_REQUEST = /^\{"type":"req","id":"([\w:-]{1,100})","method":"([^"]{1,40})"/;
const RPC_REPLY = /^\{"type":"res","id":"([\w:-]{1,100})","ok":(true|false)/;
const RPC_TRACE_LIMIT = 48;

/** A bounded record of which requests and reply headers crossed one Simulator proxy socket. */
export function gatewayRpcTrace(now = Date.now) {
  const pending = new Map<string, { method: string; at: number }>();
  const settled: { method: string; at: number; ms: number; ok: boolean }[] = [];
  let lastTick: number | null = null;
  return {
    request(prefix: string) {
      const match = RPC_REQUEST.exec(prefix);
      if (!match || !TRACED_RPC.has(match[2]!)) return;
      pending.set(match[1]!, { method: match[2]!, at: now() });
      if (pending.size > RPC_TRACE_LIMIT) pending.delete(pending.keys().next().value!);
    },
    reply(prefix: string) {
      if (prefix.startsWith('{"type":"event","event":"tick"')) lastTick = now();
      const match = RPC_REPLY.exec(prefix);
      const request = match && pending.get(match[1]!);
      if (!match || !request) return;
      pending.delete(match[1]!);
      settled.push({ ...request, ms: now() - request.at, ok: match[2] === "true" });
      if (settled.length > RPC_TRACE_LIMIT) settled.shift();
    },
    describe(from: number) {
      return [
        lastTick === null
          ? "No gateway tick seen on this socket."
          : `Last gateway tick at +${lastTick - from} ms.`,
        ...settled
          .slice(-20)
          .map(
            ({ method, at, ms, ok }) =>
              `+${at - from} ms ${method}: ${ok ? "ok" : "error"} reply header after ${ms} ms`,
          ),
        ...[...pending.values()].map(
          ({ at, method }) => `+${at - from} ms ${method}: no reply header after ${now() - at} ms`,
        ),
      ];
    },
  };
}

/**
 * The app's records about its connection that a failure's message may show, and the fixed words it
 * shows for each: core's `[core]` lines (`packages/core/src/client.ts`). A number in one isn't shown.
 */
const CONNECTION_RECORDS: readonly (readonly [RegExp, string])[] = [
  [/^connection attempt failed: WebSocket error$/, "connection attempt failed: WebSocket error"],
  [
    /^connection attempt failed: gateway connect challenge timeout after \d+ms$/,
    "connection attempt failed: gateway connect challenge timeout",
  ],
  [
    /^Could not reconnect to the gateway; trying again\.$/,
    "Could not reconnect to the gateway; trying again.",
  ],
  [/^event gap: expected \d+, received \d+$/, "event gap"],
];
/**
 * How a socket closed, as OpenClaw's client ends a connect or a request it failed: `gateway closed
 * (<code>): <reason>`. The words before it and the code aren't shown.
 */
const CLOSED_RECORD = /^(?:.*: )?gateway closed \(\d+\): ?(.{0,123})$/;
/** A record's time in `log show`'s JSON, in the device's zone, which it names. */
const LOG_TIME = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d{3})\d*([+-]\d\d)(\d\d)$/;
/** The most of the app's lines about its connection a failure's message holds: the last ones. */
const CONNECTION_LINES_SHOWN = 20;

/** One record of the app's log (`appLogRecords`): when, and its whole message. Null for any other line. */
function logRecord(line: string): { at: number; message: string } | null {
  let record: { timestamp?: unknown; eventMessage?: unknown } | null;
  try {
    record = JSON.parse(line) as typeof record;
  } catch {
    return null;
  }
  const t = LOG_TIME.exec(String(record?.timestamp));
  const message = record?.eventMessage;
  if (!t || typeof message !== "string") return null;
  return { at: Date.parse(`${t[1]}T${t[2]}${t[3]}:${t[4]}`), message };
}

/**
 * The app's lines about its connection, from its log's records (`appLogRecords`): each whose whole
 * message is one of core's records about connecting (`CONNECTION_RECORDS`), or says how a socket
 * closed (`CLOSED_RECORD`, its reason shown only when it is one of `CLOSE_REASONS`), in fixed words,
 * with when, in ms from `from`. One from before `from` is dropped: the log is read from a whole
 * second, so it can start before the tap. So is every other record, whatever else it says, so no
 * path, token, address, session key or number from a message can be in what is kept.
 */
export function connectionLines(log: string, from: number): string[] {
  return log.split("\n").flatMap((line) => {
    const record = logRecord(line);
    const said = record && /^\[core\] (.*)$/.exec(record.message)?.[1];
    if (!said || record.at < from) return [];
    const closed = CLOSED_RECORD.exec(said);
    const words = closed
      ? `gateway closed: ${reasonWords(closed[1]!.trim())}`
      : CONNECTION_RECORDS.find(([known]) => known.test(said))?.[1];
    return words ? [`+${record.at - from} ms [core] ${words}`] : [];
  });
}

/**
 * What the Settings check's failure says when Reconnect didn't settle (#1145): each connection since
 * the tap at `from` and which side closed it (`describeConnections`), a line for each closed one the
 * proxy saw no side end, and the app's lines about its connection (`connectionLines`, the last
 * `CONNECTION_LINES_SHOWN`) from `log`. The log is given `ms`, and a read that throws or runs past it
 * is noted in a fixed line.
 */
export async function reconnectFailure(
  since: readonly ProxiedConnection[],
  from: number,
  log: () => string | Promise<string>,
  ms = 60_000,
): Promise<string> {
  const unexplained = since.flatMap((each, index) =>
    each.closed && !each.close ? [`${index + 1}. the proxy didn't see which side closed it`] : [],
  );
  const read = await within(log, ms);
  const lines = read.ok ? connectionLines(read.value, from) : [];
  const earlier = lines.length - CONNECTION_LINES_SHOWN;
  return [
    describeConnections(since, from),
    ...unexplained,
    "The app's lines about its connection since Reconnect was tapped:",
    ...(!read.ok
      ? [`(the app's log couldn't be read: it ${read.why})`]
      : lines.length === 0
        ? ["(none in the app's log)"]
        : [
            ...(earlier > 0 ? [`(and ${earlier} earlier)`] : []),
            ...lines.slice(-CONNECTION_LINES_SHOWN),
          ]),
  ].join("\n");
}

/**
 * The Settings check's notice on every run (#1145): how many connections opened since Reconnect was
 * tapped, and how many that got hello have closed, so a rising rate of drops shows.
 */
export function reconnectNotice(since: readonly ProxiedConnection[]): ReportLine {
  const dropped = since.filter((each) => each.hello && each.closed).length;
  const count = `${since.length} ${since.length === 1 ? "connection" : "connections"}`;
  return {
    message: `Reconnect: ${count} since the tap, ${dropped || "none"} with hello closed`,
    type: "notice",
  };
}

/**
 * Run `flows`, the Settings check's steps from Reconnect's tap at `from` until it has settled, then
 * judge the connections since, as `read` gives them, by `reconnectedOnce`, and return them in words.
 * The records are copied once, before anything is reported, so the rule, the notice and the words
 * are all of the same moment. Pass or fail, the count is noted (`reconnectNotice`). When `flows`
 * fails, so does this, with the flow's message, or when the rule does, and then with what
 * `reconnectFailure` says of the connections and the app's `log`; the flow's error is the cause. A
 * notice that fails never replaces that failure.
 */
export async function reconnecting(
  flows: () => Promise<unknown>,
  read: () => readonly ProxiedConnection[],
  from: number,
  log: () => string | Promise<string>,
  annotate: (message: string, type: ReportLine["type"]) => Promise<unknown>,
  ms?: number,
): Promise<string> {
  let flow: { error: unknown } | undefined;
  await flows().catch((error: unknown) => (flow = { error }));
  const since = read().map((each) => ({ ...each }));
  const error = flow?.error;
  const what = flow
    ? error instanceof Error
      ? error.message
      : String(error)
    : reconnectedOnce(since)
      ? null
      : "Reconnect did not settle on one connection:";
  const failure =
    what === null
      ? null
      : new Error(`${what}\n${await reconnectFailure(since, from, log, ms)}`, { cause: error });
  const count = reconnectNotice(since);
  try {
    await annotate(count.message, count.type);
  } catch (unnoted) {
    if (!failure) throw unnoted;
  }
  if (failure) throw failure;
  return describeConnections(since, from);
}

/** A loopback TCP proxy to the gateway, which a check cuts (every socket closed, nothing listening) and restores. */
export class Proxy {
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly rpc = new WeakMap<ProxiedConnection, ReturnType<typeof gatewayRpcTrace>>();
  port = 0;
  /** Every connection the app opened through the proxy, since it started. */
  connections = 0;
  /** Each of those connections, once its request header is in. */
  readonly requests: ProxiedConnection[] = [];
  /** The connections not closed yet, which a `cut` closes as the proxy's own. */
  private readonly live = new Set<ProxiedConnection>();
  private readonly target: number;
  constructor(target: number) {
    this.target = target;
  }

  async start(): Promise<string> {
    await this.listen(0);
    return `ws://127.0.0.1:${this.port}`;
  }

  private listen(port: number) {
    const server = createServer((client) => {
      this.connections += 1;
      const record: ProxiedConnection = {
        upgrade: false,
        hello: false,
        closed: false,
        openedAt: Date.now(),
        closedAt: null,
      };
      const trace = gatewayRpcTrace();
      this.rpc.set(record, trace);
      // Classified once its whole header is in, which may take more than one chunk.
      let head = "";
      const classify = (chunk: Buffer) => {
        head += chunk.toString("latin1");
        const end = head.indexOf("\r\n\r\n");
        if (end < 0 && head.length < 16_384) return;
        client.off("data", classify);
        record.upgrade = WEBSOCKET_UPGRADE.test(end < 0 ? head : head.slice(0, end + 2));
        this.requests.push(record);
      };
      client.on("data", classify);
      this.live.add(record);
      client.on("close", () => {
        record.closed = true;
        record.closedAt = Date.now();
        this.live.delete(record);
      });
      // Which side closed it: the first to send a close frame or end its socket. A socket that
      // fails before either says neither.
      const ended = (by: "app" | "gateway", frame: CloseFrame | null = null) => {
        record.close ??= {
          by,
          frame: frame && { code: frame.code, reason: keptReason(frame.reason) },
        };
      };
      const upstream = new Socket();
      const watch = helloWatcher();
      const hello = (chunk: Buffer) => {
        if (!watch(chunk)) return;
        record.hello = true;
        upstream.off("data", hello);
      };
      upstream.on("data", hello);
      upstream.connect(this.target, "127.0.0.1");
      const upgrade: Upgrade = { accepted: false, deflate: false };
      for (const [socket, by] of [
        [client, "app"],
        [upstream, "gateway"],
      ] as const) {
        const frames = closeWatcher(by, upgrade, by === "app" ? trace.request : trace.reply);
        const onFrame = (chunk: Buffer) => {
          const frame = frames(chunk);
          if (!frame) return;
          socket.off("data", onFrame);
          ended(by, frame);
        };
        socket.on("data", onFrame);
        socket.on("end", () => ended(by));
        this.sockets.add(socket);
        socket.on("close", () => this.sockets.delete(socket));
        socket.on("error", () => {
          record.close ??= { by: "unknown", frame: null, failed: by };
          client.destroy();
          upstream.destroy();
        });
      }
      client.pipe(upstream).pipe(client);
    });
    this.server = server;
    return new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        this.port = (server.address() as { port: number }).port;
        resolve();
      });
    });
  }

  /** A failure report from the most recent sockets with HTTP upgrades, including replaced ones. */
  rpcReport(from: number): string {
    const connections = this.requests.filter((record) => record.upgrade).slice(-3);
    return [
      describeConnections(connections, from),
      ...connections.flatMap((record, index) => [
        `Socket ${index + 1} RPC traffic`,
        ...(this.rpc.get(record)?.describe(from) ?? []),
      ]),
    ].join("\n");
  }

  /** The connection drops, and the gateway cannot be reached until `restore`. */
  async cut() {
    const server = this.server;
    this.server = null;
    for (const record of this.live) record.close ??= { by: "proxy", frame: null };
    for (const socket of this.sockets) socket.destroy();
    if (server) await closeWithin(new Promise<void>((resolve) => server.close(() => resolve())));
  }

  async restore() {
    await this.listen(this.port);
  }

  async stop() {
    await this.cut();
  }
}

/**
 * A cut proxy's port, listening again so a check can count the app's attempts to connect (#644).
 * Each connection is dropped once its request header is in and nothing is passed on, so the app
 * reaches no gateway, as with nothing listening. `attempts` holds when each request for a
 * WebSocket came in, in order; the app's other requests to the address are dropped uncounted.
 * `close` frees the port for `Proxy.restore`.
 */
export async function countAttempts(
  port: number,
): Promise<{ attempts: number[]; close: () => Promise<void> }> {
  const attempts: number[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => client.destroy());
    let head = "";
    client.on("data", (chunk) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end < 0 && head.length < 16_384) return;
      if (WEBSOCKET_UPGRADE.test(end < 0 ? head : head.slice(0, end + 2)))
        attempts.push(Date.now());
      client.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    attempts,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await closeWithin(new Promise<void>((resolve) => server.close(() => resolve())));
    },
  };
}

/**
 * The longest gap between two of the app's attempts to connect that shows its backoff was reset
 * (#644). The dropped-connection check taps Retry now once the strip says the next attempt is 12 s
 * or more away. That wait was the 16 s or 30 s step of the backoff: core's 1 s doubles up to 30 s
 * (`packages/core/src/client.ts`), and OpenClaw's client draws each wait from there up to a fifth
 * more, so the 8 s step waits 9.6 s at most. Every later wait is the 30 s step, which the client
 * draws from 25 s to 30 s. So, on its own, the app spaces its attempts 25 s or more apart from then
 * on, and two less than 12 s apart can only follow a reset.
 */
const RESET_GAP_MS = 12_000;

/**
 * How long after the tap's steps end Retry now's attempt, and the one after it, may come (#644).
 * The reset backoff's first wait is 1.2 s at most, which leaves Retry now 3.8 s to open its
 * WebSocket, about the 4 s the check gave the strip before. The steps end after the tap, so the
 * time a runner takes for them is added to that, never taken from it.
 */
export const RETRY_AT_ONCE_MS = 5_000;

/**
 * Whether Retry now reset the reconnect backoff at once while the gateway stayed out of reach
 * (#644), from when the app's WebSockets opened (`countAttempts`): two in a row less than
 * `RESET_GAP_MS` apart, the first no earlier than `shown`, a time after the strip said the next
 * attempt was 12 s or more away, and the second by `RETRY_AT_ONCE_MS` after `tapped`, when the
 * tap's steps ended. Attempts before `shown` are left out: the backoff's own first steps are less
 * than 12 s apart. A Retry now that did nothing leaves only the backoff's own attempts, 25 s or more
 * apart, however long the runner takes; one that acts later than that bound fails as well.
 */
export function retriedAtOnce(attempts: readonly number[], shown: number, tapped: number): boolean {
  const since = attempts.filter((at) => at >= shown);
  return since.some((at, i) => {
    const next = since[i + 1];
    return next !== undefined && next - at < RESET_GAP_MS && next <= tapped + RETRY_AT_ONCE_MS;
  });
}

/**
 * The dropped-connection check's notice on every run (#644): when the app asked for a WebSocket
 * since counting began, in ms from `shown`, and when the tap's steps ended, so a run shows whether
 * the backoff's own attempts come one at a time, as `retriedAtOnce` takes them to.
 */
export function attemptsNotice(
  attempts: readonly number[],
  shown: number,
  tapped: number,
): ReportLine {
  const from = (at: number) => `${at < shown ? "-" : "+"}${Math.abs(at - shown)} ms`;
  return {
    message: `Retry now: the app asked for a WebSocket at ${attempts.map(from).join(", ") || "no time"}, from when the strip said 12 s or more; the tap's steps ended at ${from(tapped)}`,
    type: "notice",
  };
}

/** One HTTP request the protected address served, as it arrived. */
export type FrontRequest = {
  method: string;
  url: string;
  authorization: string | undefined;
  /** How many Authorization fields it carried, before Node keeps only the first. */
  authorizations: number;
  cookie: string | undefined;
  /** When it came, in milliseconds since the front opened. */
  at: number;
  /** The status the front answered with, once it answered. */
  status?: number;
  /** Milliseconds from its arrival until its answer was sent whole or its connection closed. */
  ms?: number;
  /** Whether its answer was sent whole, or its connection closed before that. */
  ended?: "sent" | "closed";
  /**
   * The gateway's side, when the front passed the request on (`passToGateway`): the status its
   * answer's headers gave, and `ms`, milliseconds from the request's arrival until they came; or
   * that the connection to it failed, at `ms`. Empty while neither has happened.
   */
  gateway?: { status?: number; ms?: number; failed?: true };
};

/**
 * Keep in `request` the status `res` answered with, and when and how the answer ended: sent
 * whole, or cut off by a closed connection, including one closed before any answer.
 */
export function trackAnswer(request: FrontRequest, res: ServerResponse, opened: number): void {
  res.once("finish", () => {
    request.status = res.statusCode;
    request.ended = "sent";
    request.ms = Date.now() - opened - request.at;
  });
  res.once("close", () => {
    if (request.ended) return;
    if (res.headersSent) request.status = res.statusCode;
    request.ended = "closed";
    request.ms = Date.now() - opened - request.at;
  });
}

/** Why the front ended a request to the gateway that hadn't answered: the front closed. */
const FRONT_CLOSED = new Error("The protected front closed.");

/**
 * Pass `req` to the gateway on `gatewayPort`, and its answer back on `res` with a cookie added,
 * keeping the gateway's side in `request.gateway` (`FrontRequest`). The request to the gateway
 * runs on after the app's connection closes, so a late answer is still recorded; once its
 * headers have come, it ends with the app's connection. It is in `upstreams` while it runs, and
 * `endUpstreams` ends what is left there.
 */
export function passToGateway(
  request: FrontRequest,
  req: IncomingMessage,
  res: ServerResponse,
  gatewayPort: number,
  opened: number,
  upstreams: Set<ClientRequest>,
): void {
  const since = () => Date.now() - opened - request.at;
  const gateway: NonNullable<FrontRequest["gateway"]> = {};
  request.gateway = gateway;
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port: gatewayPort,
      method: req.method,
      path: req.url,
      headers: req.headers,
      // A connection of its own, closed with its answer: none is kept in Node's shared pool,
      // where it would outlive the front.
      agent: false,
    },
    (reply) => {
      const status = reply.statusCode ?? 502;
      gateway.status = status;
      gateway.ms = since();
      // The app gave up before the gateway answered: there is no one to send the answer to.
      if (res.destroyed) return void upstream.destroy();
      res.writeHead(status, {
        ...reply.headers,
        "set-cookie": "clawtrate-front=1; Path=/; Secure; HttpOnly",
      });
      reply.pipe(res);
    },
  );
  upstreams.add(upstream);
  upstream.on("close", () => upstreams.delete(upstream));
  upstream.on("error", (error) => {
    if (error !== FRONT_CLOSED && gateway.ms === undefined) {
      gateway.failed = true;
      gateway.ms = since();
    }
    res.destroy();
  });
  // An answer the app's connection cut off: the rest of it isn't waited for.
  res.on("close", () => {
    if (gateway.ms !== undefined) upstream.destroy();
  });
  req.pipe(upstream);
}

/** End each request to the gateway still running in `upstreams`: the front is closing. */
export function endUpstreams(upstreams: Set<ClientRequest>): void {
  for (const upstream of upstreams) upstream.destroy(FRONT_CLOSED);
  upstreams.clear();
}

/** The methods the front's log names; any other is `other`. */
const FRONT_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
/** F-557's own pictures, the only ones the front's log names. */
const FRONT_PICTURES = ["shot", "moved"] as const;

/**
 * A request's route by a fixed name: the media route's `ticket` or `media` (its bytes) read, or
 * `elsewhere`, with ` for <picture>` when it read one of F-557's own.
 */
function frontRoute(target: string): string {
  let url: URL;
  try {
    url = new URL(target, "https://front");
  } catch {
    return "elsewhere";
  }
  if (url.pathname !== INBOUND_MEDIA_ROUTE) return "elsewhere";
  const source = url.searchParams.get("source") ?? "";
  const picture = FRONT_PICTURES.find((name) => source.startsWith(`media://inbound/${name}---`));
  return `${url.searchParams.get("meta") === "1" ? "ticket" : "media"}${picture ? ` for ${picture}` : ""}`;
}

/**
 * The subsystem tags of the gateway's log the front prints, as OpenClaw writes them: fixed names
 * of its own. Any other is `other`, since a tag can also name a plugin or a channel.
 */
const GATEWAY_TAGS = new Set([
  "gateway",
  "ws",
  "admission",
  "diagnostic",
  "health",
  "health-monitor",
  "heartbeat",
  "lifecycle",
  "scheduler",
  "restart",
  "shutdown",
  "plugins",
  "control-ui",
  "sessions",
  "sessions/lifecycle",
  "sessions/store",
  "sessions/state-events",
  "sessions/state-notices",
  "session-events",
  "agents/agent-command",
  "agent/embedded",
  "auto-reply/agent-turn-timing",
  "auto-reply/reply-timing",
  "sqlite/transaction",
  "state/db",
  "state/sqlite",
  "state/worker",
  "state/agent-db",
  "infra/sqlite-wal",
  "diagnostics/process",
  "process/census",
]);

/** A line of the gateway's log as OpenClaw writes it: when, then its subsystem's tag. */
const GATEWAY_LINE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-]\d{2}:\d{2})) \[([^\]]*)\]/;

/** The gateway's last logged handshake state for a WebSocket connection, in fixed safe tokens. */
export type GatewayHandshake = {
  phase: string | null;
  handshake: string | null;
  cause: string | null;
  code: number | null;
  durationMs: number | null;
  handshakeMs: number | null;
  matchedBy: "port" | "latest" | "none" | "unreadable";
};

/** One upgraded WebSocket relayed by the front, recording its upstream port and first closer. */
export type SetupHandshakeSocket = {
  openedAt: number;
  closedAt: number | null;
  upstreamPort: number | null;
  firstClose: "phone" | "gateway" | null;
  firstCloseCode: number | null;
};

/** What the front and gateway log recorded during a setup-code connection attempt. */
export type SetupHandshakeCapture = {
  upgrades: number;
  bootstrapFrames: number;
  sockets: SetupHandshakeSocket[];
  gateway: GatewayHandshake;
};

/** Where a failed `confirm-code` writes its handshake capture so `.github/workflows/ios.yml` uploads it. */
export const SETUP_HANDSHAKE_FILE = join(
  OUTPUT,
  "confirm-code",
  "screen-hierarchy",
  "setup-handshake.json",
);

const tokenField = (line: string, name: string): string | null => {
  const pattern = new RegExp(`(?:^|\\s)${name}=([A-Za-z0-9_-]+)(?=\\s|$)`, "g");
  let last: string | null = null;
  for (const match of line.matchAll(pattern)) last = match[1]!;
  return last;
};

const numberField = (line: string, name: string): number | null => {
  const match = new RegExp(`(?:^|\\s)${name}=(\\d+)(?=\\s|$)`).exec(line);
  return match ? Number(match[1]) : null;
};

const gatewayWsPort = (line: string): number | null => {
  const remote = numberField(line, "remotePort");
  if (remote !== null) return remote;
  const peer = /(?:^|\s)peer=(?:127\.0\.0\.1|\[::1\]):(\d+)->/.exec(line);
  return peer ? Number(peer[1]) : null;
};

/**
 * The gateway's last `[ws]` handshake line for a front connection, from `gateway.log`: matched by
 * upstream loopback port first, or else the latest `[ws]` handshake line since `since` when
 * `allowLatest` is true. Only fixed safe tokens and numeric timings are extracted.
 */
export function gatewayHandshakePhase(
  log: string | null,
  {
    ports = [],
    since,
    allowLatest = true,
  }: { ports?: readonly number[]; since?: number | undefined; allowLatest?: boolean } = {},
): GatewayHandshake {
  const empty = (matchedBy: GatewayHandshake["matchedBy"]): GatewayHandshake => ({
    phase: null,
    handshake: null,
    cause: null,
    code: null,
    durationMs: null,
    handshakeMs: null,
    matchedBy,
  });
  if (log === null) return empty("unreadable");
  const candidates: { line: string; port: number | null; phase: string }[] = [];
  for (const line of log.split(/\r?\n/)) {
    const found = GATEWAY_LINE.exec(line);
    if (!found || found[2] !== "ws") continue;
    const time = Date.parse(found[1]!);
    if (since !== undefined && !(time >= since)) continue;
    const phase = tokenField(line, "phase");
    if (!phase) continue;
    candidates.push({ line, port: gatewayWsPort(line), phase });
  }
  const wanted = new Set(ports.filter((port) => Number.isInteger(port) && port > 0));
  const byPort =
    wanted.size > 0
      ? candidates.findLast((entry) => entry.port !== null && wanted.has(entry.port))
      : undefined;
  const chosen = byPort ?? (allowLatest ? candidates.at(-1) : undefined);
  if (!chosen) return empty("none");
  const code = numberField(chosen.line, "code");
  return {
    phase: chosen.phase,
    handshake: tokenField(chosen.line, "handshake"),
    cause: tokenField(chosen.line, "cause"),
    code: code !== null && code >= 100 && code <= 9999 ? code : null,
    durationMs: numberField(chosen.line, "durationMs"),
    handshakeMs: numberField(chosen.line, "handshakeMs"),
    matchedBy: byPort ? "port" : "latest",
  };
}

/** A one-line summary of `capture` for a check's failure message, with no addresses or tokens. */
export function formatSetupHandshake(capture: SetupHandshakeCapture): string {
  const parts = [`upgrades=${capture.upgrades}`, `bootstrapFrames=${capture.bootstrapFrames}`];
  const last = capture.sockets.at(-1);
  if (last) {
    parts.push(
      last.firstClose
        ? `firstClose=${last.firstClose}${last.firstCloseCode !== null ? ` (code=${last.firstCloseCode})` : ""}`
        : "firstClose=none (still open)",
    );
  }
  const gw = capture.gateway;
  if (gw.matchedBy === "unreadable") {
    parts.push("gateway phase=(log unreadable)");
  } else if (gw.phase === null) {
    parts.push("gateway phase=(none)");
  } else {
    const details = [
      `gateway phase=${gw.phase}`,
      ...(gw.handshake ? [`handshake=${gw.handshake}`] : []),
      ...(gw.cause ? [`cause=${gw.cause}`] : []),
      ...(gw.code !== null ? [`code=${gw.code}`] : []),
      ...(gw.durationMs !== null ? [`durationMs=${gw.durationMs}`] : []),
      ...(gw.handshakeMs !== null ? [`handshakeMs=${gw.handshakeMs}`] : []),
    ];
    parts.push(`${details.join(", ")} (matched by ${gw.matchedBy})`);
  }
  return `Setup handshake capture: ${parts.join(", ")}`;
}

/**
 * What F-507 F-509 throws when `confirm-code` fails: captures the front's upgrade and bootstrap
 * counts alongside the gateway's last handshake phase, writes them to `file` for artifact upload,
 * and appends a summary to `error`'s message without masking `error`.
 */
export function setupHandshakeFailure(
  error: unknown,
  capture: () => SetupHandshakeCapture,
  file = SETUP_HANDSHAKE_FILE,
): Error {
  try {
    const report = capture();
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    } catch {
      // A write failure never hides the counts from the failure message.
    }
    const message = error instanceof Error ? error.message : String(error);
    return new Error(`${message}\n${formatSetupHandshake(report)}`, { cause: error });
  } catch {
    return error instanceof Error ? error : new Error(String(error), { cause: error });
  }
}

/**
 * The gateway log's lines from `from` to `to` (times as `Date.now()` gives them), for a request's
 * line: each by when it was written, from the front's opening `opened` and as a UTC time, and by
 * its subsystem's tag, one of `GATEWAY_TAGS` or `other`. Nothing else of a line is printed: its
 * words can hold a path, a query, a session key or a device's id. A line with no time of its own
 * is left out. Past 40 lines, the first 20 and the last 20.
 */
export function gatewayLines(log: string, from: number, to: number, opened: number): string[] {
  const lines = log.split(/\r?\n/).flatMap((line) => {
    const found = GATEWAY_LINE.exec(line);
    const time = found ? Date.parse(found[1]!) : NaN;
    if (!found || !(time >= from && time <= to)) return [];
    const tag = GATEWAY_TAGS.has(found[2]!) ? found[2]! : "other";
    const utc = new Date(time).toISOString().slice(11, 23);
    return [`    +${((time - opened) / 1000).toFixed(1)} s ${utc}Z [${tag}]`];
  });
  if (lines.length === 0) return ["  The gateway's log then: (no lines)"];
  return [
    "  The gateway's log then:",
    ...(lines.length <= 40
      ? lines
      : [...lines.slice(0, 20), `    (${lines.length - 40} more)`, ...lines.slice(-20)]),
  ];
}

/**
 * When the front's requests are described: its opening and `now`, as `Date.now()` gave them, and
 * the gateway's log. With `afterwards`, the requests are as they were at `now` (`Front.snapshot`)
 * and `afterwards` holds them as they are since: an answer the gateway gave later is told apart.
 */
export type FrontMoment = {
  opened: number;
  now: number;
  /** The gateway's log, or null when it couldn't be read (`gatewayLog`). */
  gatewayLog: string | null;
  afterwards?: readonly FrontRequest[];
};

/**
 * The front's requests, one line each, for a failure's message: when each came, its method, its
 * route by a fixed name and the F-557 picture it read (`frontRoute`), and its answer's status and
 * time. No path or query is ever printed: they are public in CI, a query holds the ticket, and
 * Clawtrate's outgoing media path holds a task's session key. A request passed to the gateway
 * whose answer the app didn't get whole also says when the gateway answered, or that it hadn't
 * by `moment`, and is followed by the gateway log's lines from that time (`gatewayLines`), up to
 * `moment` at most. One the gateway answered only after `moment` says so after that.
 */
export function describeFrontRequests(
  requests: readonly FrontRequest[],
  moment?: FrontMoment,
): string {
  if (requests.length === 0) return "(no requests)";
  return requests
    .map((request, index) => {
      const method = FRONT_METHODS.has(request.method) ? request.method : "other";
      const answer =
        request.ended === "sent"
          ? `${request.status} in ${request.ms} ms`
          : request.ended === "closed"
            ? `${request.status === undefined ? "no answer" : `${request.status}, cut off`}: closed after ${request.ms} ms`
            : "no answer yet";
      const line = `+${(request.at / 1000).toFixed(1)} s ${method} ${frontRoute(request.url)} -> ${answer}`;
      const gateway = request.gateway;
      if (!gateway || request.ended === "sent") return line;
      const waited = moment && moment.now - moment.opened - request.at;
      const side = gateway.failed
        ? `the gateway's connection failed after ${gateway.ms} ms`
        : gateway.status !== undefined
          ? `the gateway answered ${gateway.status} after ${gateway.ms} ms`
          : `the gateway hadn't answered ${waited === undefined ? "yet" : `after ${waited} ms`}`;
      // What the gateway did after `moment`, as a later fact.
      const later = moment?.afterwards?.[index]?.gateway;
      const unanswered = !gateway.failed && gateway.status === undefined;
      const after =
        !unanswered || later?.ms === undefined
          ? ""
          : later.failed
            ? `; its connection failed after ${later.ms} ms, after the step failed`
            : `; it answered ${later.status} after ${later.ms} ms, after the step failed`;
      if (!moment) return `${line}; ${side}`;
      const from = moment.opened + request.at;
      const to = from + (gateway.ms ?? moment.now - from);
      return [
        `${line}; ${side}${after}`,
        ...(moment.gatewayLog === null
          ? ["  The gateway's log then: (it couldn't be read)"]
          : gatewayLines(moment.gatewayLog, from, to, moment.opened)),
      ].join("\n");
    })
    .join("\n");
}

/** A line of the app's log that ends with exactly `pictureLogLine`'s record, which it captures. */
const PICTURE_LINE = new RegExp(
  `(?:^|\\s)(\\[picture\\] reason=(?:${PICTURE_REASONS.join("|")})(?: status=[1-5]\\d\\d)?)$`,
);

/**
 * The app's reasons a picture didn't load, from its log: each line that ends with exactly the
 * app's record (`[picture] reason=<one of PICTURE_REASONS>`, and ` status=<three digits>`), and
 * only that record. Any other line holding `[picture]` is dropped, whatever else it says.
 */
export function pictureReasons(log: string): string[] {
  return log.split(/\r?\n/).flatMap((line) => {
    const record = PICTURE_LINE.exec(line)?.[1];
    return record ? [record] : [];
  });
}

/**
 * A read for a failure's message, given `ms`: what it gave, or that it threw or ran past `ms`.
 * The read is also given its `deadline`, `ms` from now by `performance.now()`, the clock timers
 * keep: the timer that aborts its signal can run late, so the read can check the time itself. A read that fails past its deadline ran past
 * `ms`. Once `ms` has passed, the read's `signal` is aborted. A `stoppable` read (the screen's, whose
 * run is killed and waited for, `killedOnAbort`) is then waited for until it has ended, so it
 * isn't running when this returns; one that didn't end says why (`NotStopped`), and is never
 * taken as ended. Any other read is given as long again to end, and left to itself after that.
 */
export async function within<T>(
  read: (signal: AbortSignal, deadline: number) => T | Promise<T>,
  ms: number,
  stoppable = false,
): Promise<{ ok: true; value: T } | { ok: false; why: "threw" | "timed out" | NotStopped["why"] }> {
  const stop = new AbortController();
  const deadline = performance.now() + ms;
  const reading = Promise.resolve().then(() => read(stop.signal, deadline));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const done = await Promise.race([
      reading.then((value) => ({ ok: true as const, value })),
      late,
    ]);
    if (done) return done;
    stop.abort();
    const ended = reading.then(
      () => null,
      (error: unknown) => (error instanceof NotStopped ? error.why : null),
    );
    if (stoppable) return { ok: false, why: (await ended) ?? "timed out" };
    await closeWithin(
      ended.then(() => {}),
      ms,
    );
    return { ok: false, why: "timed out" };
  } catch {
    // Failed once its time had passed, before the timer ran: out of time, as one that ran past it.
    return { ok: false, why: performance.now() >= deadline ? "timed out" : "threw" };
  } finally {
    clearTimeout(timer);
  }
}

/** What F-557's check reads to explain a failure at the protected address. */
export type PictureFailureReads = {
  /**
   * Maestro's view of the screen, as text, read until `signal` is aborted, and by `deadline`
   * (`screenText`): once it is aborted, the read ends, or fails with `NotStopped`.
   */
  screen: (signal: AbortSignal, deadline: number) => Promise<string>;
  /** The front's requests, described (`describeFrontRequests`). */
  front: () => string;
  /** The app's log since the steps began. */
  log: () => string | Promise<string>;
};

/**
 * What F-557's check throws when its steps at the protected address failed with `error`,
 * Maestro's failure. When the screen says the picture didn't load, the front's requests and the
 * app's reasons are printed and added to `error`'s message, with `error` as the cause. When the
 * screen can't be read, they are printed and `error` is thrown as it was, as it is when the screen
 * shows another failure. Each read is given `ms`: one that throws or runs past it is noted in a
 * fixed line, and a read past it is stopped by its signal (`within`). The screen's read is waited
 * for until it has ended, or noted as not stopped. Anything else that fails here leaves `error`
 * as it was.
 */
export async function pictureFailure(
  error: unknown,
  reads: PictureFailureReads,
  ms = 60_000,
): Promise<unknown> {
  try {
    const screen = await within(reads.screen, ms, true);
    if (screen.ok && !screen.value.includes(SENT_PICTURE_LINES.failed)) return error;
    const front = await within(reads.front, ms);
    const log = await within(reads.log, ms);
    const reasons = log.ok ? pictureReasons(log.value) : [];
    const why = [
      "The protected front's requests:",
      front.ok ? front.value : `(they couldn't be described: it ${front.why})`,
      "The app's reason:",
      ...(!log.ok
        ? [`(the app's log couldn't be read: it ${log.why})`]
        : reasons.length > 0
          ? reasons
          : ["(none in the app's log)"]),
    ].join("\n");
    if (!screen.ok) {
      console.log(`F-557: the screen couldn't be read (it ${screen.why}).\n${why}`);
      return error;
    }
    console.log(`F-557: the picture didn't load.\n${why}`);
    return new Error(`${error instanceof Error ? error.message : String(error)}\n${why}`, {
      cause: error,
    });
  } catch {
    console.log("F-557: what explains the failure couldn't be gathered; Maestro's failure stands.");
    return error;
  }
}

/**
 * How long F-557 waits for its picture at the protected address, or for its line saying it didn't
 * load: the app's own limit for the read (`PICTURE_FETCH_MS`), and as long again for a loaded
 * runner's pace (#878).
 */
export const PICTURE_WAIT_MS = 2 * PICTURE_FETCH_MS;
/** F-557's tap on Try again under its picture that didn't load, as Maestro's output names it. */
export const PICTURE_TRY_AGAIN = "Tap Try again under the picture, once";
/** The wait after it, where a second failure fails F-557. */
export const PICTURE_AGAIN = "The picture loads after Try again; a second failure ends here";

/**
 * F-557's steps for its picture at the protected address once the task is open, by patterns of
 * the rows' text: `shown`, the picture's; `failed`, its line saying it didn't load; `moved`, the
 * redirected picture's line. `first` waits for the picture or its line, then needs the picture
 * and moved's line. `again` is a person's next try: one tap on the Try again that only a picture
 * that didn't load shows, as long a wait again, and moved's line, which `first` didn't reach.
 */
export function farPictureSteps(shown: string, failed: string, moved: string) {
  const row = (text: string) => ({ id: "sent-picture", text });
  return {
    first: [
      waitFor(row(`(?:${shown}|${failed})`), PICTURE_WAIT_MS),
      see(row(shown)),
      see(row(moved)),
    ],
    again: [
      { tapOn: { id: "sent-picture-retry", label: PICTURE_TRY_AGAIN } },
      {
        extendedWaitUntil: { visible: row(shown), timeout: PICTURE_WAIT_MS, label: PICTURE_AGAIN },
      },
      see(row(moved)),
    ],
  };
}

/**
 * Each way the front's `asked` requests break F-557's rules, in fixed words: they are exactly
 * `routes` (`frontRoute`), in any order, each a GET with no cookie, though each answer set one.
 * Each ticket request carries `issued`, the token the gateway gave this device, in its one
 * Authorization field, each bytes request none, and no address holds the token.
 */
function readProblems(
  asked: readonly FrontRequest[],
  issued: string | null,
  routes: readonly string[],
): string[] {
  const got = asked.map((request) => frontRoute(request.url)).sort();
  const want = [...routes].sort();
  const token = issued !== null && issued.length > 8 ? issued : null;
  const holds = (request: FrontRequest) =>
    request.url.includes(token!) ||
    [...new URL(request.url, "https://front").searchParams].some(
      ([name, value]) => name.includes(token!) || value.includes(token!),
    );
  const is = (request: FrontRequest, kind: string) => frontRoute(request.url).startsWith(kind);
  return [
    got.join() !== want.join() && `it was asked for ${got.join(", ") || "nothing"}`,
    asked.some((request) => request.method !== "GET") && "a request wasn't a GET",
    asked.some((request) => request.cookie !== undefined) && "a request carried a cookie",
    token === null && "the gateway gave this device no token there",
    asked.some(
      (request) =>
        is(request, "ticket") &&
        (request.authorizations !== 1 || request.authorization !== `Bearer ${token}`),
    ) && "a ticket request didn't carry the device's token in its one Authorization field",
    asked.some((request) => is(request, "media") && request.authorizations !== 0) &&
      "a bytes request carried an Authorization field",
    token !== null && asked.some(holds) && "an address held the token",
  ].filter((problem): problem is string => typeof problem === "string");
}

/**
 * Whether the gateway was only slow to answer `request`: its connection to the app closed with no
 * answer (the app gave up at `PICTURE_FETCH_MS`; an answer of the front's own always has one), the
 * connection to the gateway not failed, and the gateway's answer, if it has come since, a 200.
 */
const gatewaySlow = (request: FrontRequest) =>
  request.ended === "closed" &&
  request.status === undefined &&
  !request.gateway?.failed &&
  (request.gateway?.status ?? 200) === 200;

/**
 * How much of the app's limit (`PICTURE_FETCH_MS`) a read whose ticket the gateway answered with a
 * 200 may leave unused, by the front's clock, and still earn F-557 a tap on Try again: a tenth,
 * 3 s. The front sees less than the limit: the app's time starts before its ticket request
 * reaches the front, and its abort can stop a bytes request before the front sees it. In the one
 * CI capture of that shape, 29.3 s passed from the ticket to the bytes' close (#878). More would
 * let in a read the app gave up on for another reason, with time it didn't use.
 */
export const PICTURE_LEFT_MS = PICTURE_FETCH_MS / 10;

/**
 * Whether shot's first read, `read` (its requests in order), failed for a slow gateway alone, in
 * the shapes CI has shown, where `PICTURE_FETCH_MS` covers the ticket and the bytes together:
 * - its ticket alone, which the gateway was only slow to answer (`gatewaySlow`);
 * - its ticket, which the gateway answered with a 200, then no request for the bytes, or one the
 *   gateway was only slow to answer, the two using up all but `PICTURE_LEFT_MS` of the limit
 *   from the ticket's arrival to the end: the bytes request's close, or the ticket's answer.
 */
function slowGateway(read: readonly FrontRequest[]): boolean {
  const [ticket, bytes, ...more] = read;
  if (!ticket || more.length > 0 || frontRoute(ticket.url) !== "ticket for shot") return false;
  if (!bytes && gatewaySlow(ticket)) return true;
  const end = bytes ? bytes.at + (bytes.ms ?? 0) : ticket.at + (ticket.ms ?? 0);
  return (
    ticket.ended === "sent" &&
    ticket.gateway?.status === 200 &&
    (!bytes || (frontRoute(bytes.url) === "media for shot" && gatewaySlow(bytes))) &&
    end - ticket.at >= PICTURE_FETCH_MS - PICTURE_LEFT_MS
  );
}

/**
 * The requests of shot's first read that earn F-557 one tap on Try again (#878), from the front's
 * `asked` requests once its first steps at the protected address failed, or null: a read the
 * gateway was only slow to answer (`slowGateway`), with moved's ticket the only other request,
 * and the rules for the token and cookies kept (`readProblems`). So a ticket or bytes request the
 * front answered itself, an answer the gateway gave other than a 200, a connection to it that
 * failed, a read that ended with time left, a second bytes request, and a cookie or token where
 * none may be fail at once. The app's reason is checked once the picture shows
 * (`triedPictureAgain`): its log is slow to read.
 */
export function slowRead(
  asked: readonly FrontRequest[],
  issued: string | null,
): FrontRequest[] | null {
  const read = asked.filter((request) => frontRoute(request.url).endsWith(" for shot"));
  const routes = ["ticket for moved", ...read.map((request) => frontRoute(request.url))];
  return slowGateway(read) && readProblems(asked, issued, routes).length === 0 ? read : null;
}

/**
 * Each way the front's `asked` requests break F-557's rules once its picture showed, in fixed
 * words (`readProblems`): moved's ticket, shot's ticket and shot's bytes, each asked once. After
 * a tap on Try again for `slow` (`slowRead`), also each request of `slow`: one more ticket, and
 * the closed bytes request when there was one. `slow` must be shot's first requests, and still a
 * read the gateway was only slow to answer. The read that showed the picture asked for its ticket
 * and then its bytes.
 */
export function farReadProblems(
  asked: readonly FrontRequest[],
  issued: string | null,
  slow: readonly FrontRequest[] | null,
): string[] {
  const problems = readProblems(asked, issued, [
    "ticket for moved",
    "ticket for shot",
    "media for shot",
    ...(slow ?? []).map((request) => frontRoute(request.url)),
  ]);
  const shot = asked.filter((request) => frontRoute(request.url).endsWith(" for shot"));
  if (slow && (slow.some((request, index) => shot[index] !== request) || !slowGateway(slow)))
    problems.push("shot's first read isn't one the gateway was only slow to answer");
  const shown = shot.slice(slow?.length ?? 0).map((request) => frontRoute(request.url));
  if (problems.length === 0 && shown.join() !== "ticket for shot,media for shot")
    problems.push("shot's ticket wasn't asked for before its bytes");
  return problems;
}

/**
 * F-557's read of its picture at the protected address, by `run` (`steps`): `first`, from the
 * open task to the picture. When those steps fail and the front's requests say the gateway was
 * only slow to answer the picture's read (`slowRead`), `again`, one tap on Try again as a person
 * takes it (`farPictureSteps`), where a second failure fails. Resolves with that read's requests
 * when it tapped, or null. Any other failure is thrown as it was, with no tap.
 */
export async function readPictureFar(
  run: (name: string, commands: Step[]) => Promise<string>,
  front: Pick<Front, "requests" | "issued">,
  first: Step[],
  again: Step[],
): Promise<FrontRequest[] | null> {
  try {
    await run("picture-far", first);
    return null;
  } catch (error) {
    const slow = slowRead(front.requests, front.issued());
    if (!slow) throw error;
    await run("picture-far-again", again);
    return slow;
  }
}

/** The app's record for a picture whose read ran past `PICTURE_FETCH_MS`. */
const TOO_SLOW = pictureLogLine({ status: "failed", reason: "too-slow" });

/**
 * The run's notice for F-557's picture at the protected address, loaded after one tap on Try
 * again for `slow` (`readPictureFar`): that it tapped, and the front's line for each request of
 * that read, its time and the gateway's (`describeFrontRequests`), which names no address, path
 * or token. `reasons` are the app's since the steps began (`pictureReasons`): the tap was earned
 * only if the app gave up for the time alone, so none, or any other, is thrown.
 */
export function triedPictureAgain(
  slow: readonly FrontRequest[],
  reasons: readonly string[],
): ReportLine {
  if (reasons.length === 0 || reasons.some((reason) => reason !== TOO_SLOW))
    throw new Error(
      `F-557: the picture loaded after one tap on Try again, but the app's reason for its first failure wasn't ${TOO_SLOW}: ${reasons.join(", ") || "(none in the app's log)"}`,
    );
  return {
    message: `F-557: the picture at the protected address didn't load in time, and one tap on Try again loaded it. The slow ${slow.length === 1 ? "request" : "requests"}: ${describeFrontRequests(slow).split("\n").join("; then ")}`,
    type: "notice",
  };
}

/** This Mac's own address on its network, never loopback: en0's, or the first there is. */
function ownAddress(): string {
  const found = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter(
        (each) => each.family === "IPv4" && !each.internal && !each.address.startsWith("169.254."),
      )
      .map((each) => ({ name, address: each.address })),
  );
  const chosen = found.find((each) => each.name === "en0") ?? found[0];
  if (!chosen)
    throw new Error("This Mac has no network address but loopback for a protected address.");
  return chosen.address;
}

/** A throwaway CA and a leaf certificate for this Mac's non-loopback address. */
export function protectedCertificate() {
  const address = ownAddress();
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-front-"));
  const file = (name: string) => join(dir, name);
  const openssl = (args: string[]) => execFileSync("openssl", args, { stdio: "ignore" });
  openssl([
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-sha256"],
    ...[
      "-keyout",
      file("ca-key.pem"),
      "-out",
      file("ca.pem"),
      "-subj",
      "/CN=Clawtrate check authority",
    ],
    ...["-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"],
  ]);
  openssl([
    ...["req", "-newkey", "rsa:2048", "-nodes", "-sha256", "-subj", `/CN=${address}`],
    ...["-keyout", file("key.pem"), "-out", file("request.pem")],
  ]);
  writeFileSync(
    file("leaf.cnf"),
    [
      `subjectAltName=IP:${address}`,
      "extendedKeyUsage=serverAuth",
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature,keyEncipherment",
    ].join("\n"),
  );
  openssl([
    ...[
      "x509",
      "-req",
      "-in",
      file("request.pem"),
      "-CA",
      file("ca.pem"),
      "-CAkey",
      file("ca-key.pem"),
    ],
    ...["-set_serial", String(Date.now()), "-days", "1", "-sha256", "-extfile", file("leaf.cnf")],
    ...["-out", file("cert.pem")],
  ]);
  return {
    address,
    ca: file("ca.pem"),
    server: { key: readFileSync(file("key.pem")), cert: readFileSync(file("cert.pem")) },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * A protected address for the checks' gateway (F-557): `wss://<this Mac's network address>:<port>`,
 * which is `wss://` and not loopback, as the product's rule reads an address. It is a TLS front of
 * the check's own, listening on that address alone and taking connections from this Mac alone.
 * Its certificate comes from a throwaway authority that `openssl` makes in a temporary folder, and
 * only the check's own device trusts it (`simctl keychain add-root-cert`); the device goes with the
 * run. A WebSocket is relayed to the gateway. Each other request is recorded and served by the
 * gateway, with a cookie added to the answer, unless `answer` gives one of its own.
 */
export async function protectedFront(
  gatewayPort: number,
  answer: FrontAnswer = () => null,
  readGatewayLog: () => string | null = gatewayLog,
  {
    trust = true,
    redirectUpgrade,
    fromPhone,
    fromGateway,
  }: {
    trust?: boolean;
    redirectUpgrade?: string;
    fromPhone?: (frame: RelayFrame) => RelayFrame | null | Promise<RelayFrame | null>;
    fromGateway?: (frame: RelayFrame) => void;
  } = {},
): Promise<Omit<Front, "port"> & { url: string }> {
  const tls = protectedCertificate();
  const { address } = tls;
  if (trust) simctl("keychain", env.device, "add-root-cert", tls.ca);
  const front = await serveFront(
    createHttpsServer(tls.server),
    address,
    gatewayPort,
    answer,
    readGatewayLog,
    redirectUpgrade,
    fromPhone,
    fromGateway,
  );
  return {
    ...front,
    url: `wss://${address}:${front.port}`,
    close: async () => {
      await front.close();
      tls.close();
    },
  };
}

/** An answer of the check's own for a request to the front, by its address, or null. */
export type FrontAnswer = (url: URL) => { status: number; headers: Record<string, string> } | null;

/** A front that serves the gateway (`serveFront`). */
export type Front = {
  port: number;
  requests: FrontRequest[];
  /** Counts for the setup check. The payload of a credential is never recorded here. */
  setupTraffic(): { upgrades: number; bootstrapFrames: number };
  /**
   * Setup traffic counts, each upgraded socket's close side, and the gateway's last handshake
   * phase for those connections, read from `readGatewayLog` (`since` filters earlier lines).
   */
  setupHandshake(since?: number): SetupHandshakeCapture;
  desktopObservers(): number;
  /** Drops the picture streams while the phone stays connected to the gateway. */
  closeDesktopObservers(): number;
  /** Drops the connected phones and leaves the front listening for their reconnect. */
  dropPhones(): number;
  /** Which requests and replies crossed the most recent WebSockets. */
  rpcReport(from: number): string;
  /** The device token the gateway last issued over this address, or null. */
  issued: () => string | null;
  /**
   * The requests as they are now, copied, and the gateway's log as it is now, read at once: what
   * comes after is kept apart from them.
   */
  snapshot: () => FrontSnapshot;
  /**
   * The requests, described (`describeFrontRequests`) with lines from the gateway's log: as they
   * were at `asOf`, with what the gateway did since told apart, or as they are now.
   */
  describe: (asOf?: FrontSnapshot) => string;
  /** Closes the front, and ends each request to the gateway still running. */
  close: () => Promise<void>;
};

/** The front's requests, and the gateway's log (or null), as they were `at` (`Date.now()`). */
export type FrontSnapshot = { at: number; requests: FrontRequest[]; gatewayLog: string | null };

/**
 * The protected front's serving, on `server` at `address` (`protectedFront` gives it TLS): it
 * takes connections from `address` alone, relays a WebSocket to the gateway on `gatewayPort`, and
 * records each other request and passes it to the gateway (`passToGateway`), unless `answer`
 * gives one of its own. `readGatewayLog` reads the gateway's log for a snapshot.
 */
export async function serveFront(
  server: HttpServer,
  address: string,
  gatewayPort: number,
  answer: FrontAnswer = () => null,
  readGatewayLog: () => string | null = () => "",
  redirectUpgrade?: string,
  fromPhone?: (frame: RelayFrame) => RelayFrame | null | Promise<RelayFrame | null>,
  fromGateway?: (frame: RelayFrame) => void,
): Promise<Front> {
  const requests: FrontRequest[] = [];
  const sockets = new Set<Socket>();
  const upstreams = new Set<ClientRequest>();
  const opened = Date.now();
  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    const request: FrontRequest = {
      method: req.method ?? "",
      url: req.url ?? "",
      authorization: req.headers.authorization,
      authorizations: req.rawHeaders.filter(
        (field, i) => i % 2 === 0 && field.toLowerCase() === "authorization",
      ).length,
      cookie: req.headers.cookie,
      at: Date.now() - opened,
    };
    requests.push(request);
    trackAnswer(request, res, opened);
    const own = answer(new URL(req.url ?? "/", `https://${address}`));
    if (own) return void res.writeHead(own.status, own.headers).end();
    passToGateway(request, req, res, gatewayPort, opened, upstreams);
  });
  // The gateway socket is relayed frame by frame, as `relay` does, to keep the device token the
  // gateway issues in its `hello-ok`: the token a ticket request must carry.
  let upgrades = 0;
  let bootstrapFrames = 0;
  const issued: string[] = [];
  const relays = new Set<WebSocket>();
  const desktop = new Set<WebSocket>();
  const rpcSockets: {
    openedAt: number;
    closedAt: number | null;
    trace: ReturnType<typeof gatewayRpcTrace>;
  }[] = [];
  const setupSockets: SetupHandshakeSocket[] = [];
  const phones = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket: Socket, head: Buffer) => {
    upgrades += 1;
    if (redirectUpgrade) {
      socket.end(`HTTP/1.1 302 Found\r\nLocation: ${redirectUpgrade}\r\nConnection: close\r\n\r\n`);
      return;
    }
    phones.handleUpgrade(req, socket, head, (phone) => {
      const gateway = new WebSocket(`ws://127.0.0.1:${gatewayPort}${req.url ?? "/"}`);
      if (req.url?.startsWith(`${DESKTOP_OBSERVE_PATH}?`)) {
        // No RPC tracing on the binary stream. Its ticket and bytes stay between the sockets.
        desktop.add(phone);
        for (const [source, target] of [
          [phone, gateway],
          [gateway, phone],
        ] as const) {
          relays.add(source);
          source.on("message", (data, binary) => {
            if (target.readyState === WebSocket.OPEN) target.send(data, { binary });
          });
          source.once("close", (code, reason) => {
            relays.delete(source);
            desktop.delete(source);
            if (code === 1006 || target.readyState === WebSocket.CONNECTING) target.terminate();
            else target.close(code === 1005 ? undefined : code, reason);
          });
          source.on("error", () => target.terminate());
        }
        return;
      }
      const record: (typeof rpcSockets)[number] = {
        openedAt: Date.now(),
        closedAt: null,
        trace: gatewayRpcTrace(),
      };
      rpcSockets.push(record);
      if (rpcSockets.length > 3) rpcSockets.shift();
      const setupSocket: SetupHandshakeSocket = {
        openedAt: record.openedAt,
        closedAt: null,
        upstreamPort: null,
        firstClose: null,
        firstCloseCode: null,
      };
      setupSockets.push(setupSocket);
      const readUpstreamPort = () => {
        if (setupSocket.upstreamPort !== null) return;
        const ws = gateway as unknown as {
          _socket?: Socket;
          _req?: { socket?: Socket | null };
        };
        const localPort = ws._socket?.localPort ?? ws._req?.socket?.localPort;
        if (typeof localPort === "number") setupSocket.upstreamPort = localPort;
      };
      const markClosed = (side: "phone" | "gateway", code: number | null) => {
        readUpstreamPort();
        if (setupSocket.firstClose !== null) return;
        setupSocket.firstClose = side;
        setupSocket.firstCloseCode = code;
        setupSocket.closedAt = Date.now();
      };
      gateway.once("upgrade", (res) => {
        if (typeof res.socket.localPort === "number")
          setupSocket.upstreamPort = res.socket.localPort;
      });
      phone.once("close", () => (record.closedAt = Date.now()));
      const waiting: string[] = [];
      for (const each of [phone, gateway]) {
        relays.add(each);
        each.on("close", () => relays.delete(each));
      }
      gateway.on("open", () => {
        readUpstreamPort();
        for (const data of waiting.splice(0)) gateway.send(data);
      });
      // A frame `fromPhone` holds passes on when its promise settles; later frames don't wait.
      phone.on("message", async (data) => {
        const text = String(data);
        record.trace.request(text);
        try {
          const frame = JSON.parse(text) as {
            params?: { auth?: { bootstrapToken?: unknown } };
          };
          if (typeof frame.params?.auth?.bootstrapToken === "string") bootstrapFrames += 1;
          const reply = await fromPhone?.(frame as RelayFrame);
          if (reply) {
            const response = JSON.stringify(reply);
            record.trace.reply(response);
            phone.send(response);
            return;
          }
        } catch {
          // The relay passes through non-JSON messages as before.
        }
        if (gateway.readyState === WebSocket.OPEN) gateway.send(text);
        else waiting.push(text);
      });
      gateway.on("message", (data) => {
        const text = String(data);
        record.trace.reply(text);
        try {
          const frame = JSON.parse(text) as RelayFrame;
          fromGateway?.(frame);
          const token = (frame.payload?.auth as { deviceToken?: unknown } | undefined)?.deviceToken;
          if (typeof token === "string") issued.push(token);
        } catch {
          // Not a frame of the gateway's protocol: passed on as it is.
        }
        if (phone.readyState === WebSocket.OPEN) phone.send(text);
      });
      gateway.on("close", (code) => {
        markClosed("gateway", code);
        phone.close();
      });
      gateway.on("error", () => {
        markClosed("gateway", null);
        phone.terminate();
      });
      phone.on("close", (code) => {
        markClosed("phone", code);
        gateway.terminate();
      });
      phone.on("error", () => {
        markClosed("phone", null);
        gateway.terminate();
      });
    });
  });
  server.on("connection", (socket: Socket) => {
    if (socket.remoteAddress?.replace(/^::ffff:/, "") !== address) return void socket.destroy();
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, address, () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  const snapshot = (): FrontSnapshot => ({
    at: Date.now(),
    requests: structuredClone(requests),
    gatewayLog: readGatewayLog(),
  });
  return {
    port,
    requests,
    setupTraffic: () => ({ upgrades, bootstrapFrames }),
    setupHandshake: (since) => {
      const ports = setupSockets
        .map((entry) => entry.upstreamPort)
        .filter((localPort): localPort is number => localPort !== null);
      return {
        upgrades,
        bootstrapFrames,
        sockets: setupSockets.map((entry) => ({ ...entry })),
        gateway: gatewayHandshakePhase(readGatewayLog(), {
          ports,
          since,
          allowLatest: upgrades > 0,
        }),
      };
    },
    desktopObservers: () => desktop.size,
    closeDesktopObservers: () => {
      const observers = [...desktop];
      // Give the simulator a WebSocket close event over the protected connection.
      for (const phone of observers) phone.close(1011, "Desktop fixture stopped");
      return observers.length;
    },
    dropPhones: () => {
      const connected = [...phones.clients].filter((phone) => phone.readyState === WebSocket.OPEN);
      for (const phone of connected) phone.terminate();
      return connected.length;
    },
    rpcReport: (from) =>
      rpcSockets
        .flatMap(({ openedAt, closedAt, trace }, index) => [
          `TLS socket ${index + 1} opened at ${openedAt - from} ms (${closedAt === null ? "open" : `closed at ${closedAt - from} ms`})`,
          ...trace.describe(from),
        ])
        .join("\n"),
    issued: () => issued.at(-1) ?? null,
    snapshot,
    describe: (asOf = snapshot()) =>
      describeFrontRequests(asOf.requests, {
        opened,
        now: asOf.at,
        gatewayLog: asOf.gatewayLog,
        afterwards: requests,
      }),
    close: async () => {
      for (const each of relays) each.terminate();
      for (const socket of sockets) socket.destroy();
      endUpstreams(upstreams);
      await closeWithin(new Promise<void>((resolve) => server.close(() => resolve())));
    },
  };
}

/**
 * What a gateway answers a client offering protocols it does not speak, read
 * from the checks' real gateway: offered protocol 99, it names its own (4).
 */
export async function realMismatchReply(): Promise<{
  challenge: unknown;
  reply: { error?: { details?: Record<string, unknown> } };
}> {
  const socket = new WebSocket(env.gateway);
  return new Promise((resolve, reject) => {
    let challenge: unknown = null;
    socket.onerror = () => reject(new Error("socket error"));
    socket.onmessage = (event) => {
      const frame = JSON.parse(String(event.data)) as { type: string; event?: string; id?: string };
      if (frame.type === "event" && frame.event === "connect.challenge") {
        challenge = frame;
        socket.send(
          JSON.stringify({
            type: "req",
            id: "probe",
            method: "connect",
            params: {
              minProtocol: 99,
              maxProtocol: 99,
              client: { id: "gateway-client", version: "0.0.0", platform: "test", mode: "ui" },
              role: "operator",
              scopes: ["operator.read"],
              caps: [],
            },
          }),
        );
      } else if (frame.type === "res" && frame.id === "probe") {
        socket.close();
        resolve({ challenge, reply: frame as never });
      }
    };
  });
}

/**
 * A gateway on protocol 5: it challenges like the real one and answers every
 * connect with the real gateway's mismatch reply, naming protocol 5, then
 * closes the socket as the real one does (1002).
 */
export async function protocolFiveGateway(): Promise<{
  url: string;
  /** Every request method the app sent, in order: only connects may come. */
  methods: string[];
  close: () => Promise<void>;
}> {
  const methods: string[] = [];
  const { challenge, reply } = await realMismatchReply();
  const details = {
    ...reply.error?.details,
    expectedProtocol: 5,
    clientMinProtocol: 4,
    clientMaxProtocol: 4,
  };
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (socket) => {
    socket.send(JSON.stringify(challenge));
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data)) as { id?: string; method?: string; type?: string };
      if (frame.type === "req" && frame.method) methods.push(frame.method);
      if (frame.method !== "connect") return;
      socket.send(JSON.stringify({ ...reply, id: frame.id, error: { ...reply.error, details } }));
      socket.close(1002);
    });
  });
  const port = (server.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}`,
    methods,
    close: () => {
      for (const client of server.clients) client.terminate();
      return closeWithin(new Promise<void>((resolve) => server.close(() => resolve())));
    },
  };
}

/**
 * A gateway that refuses every connect with an error whose message repeats
 * everything the app sent, its credential included, as a hostile or broken
 * gateway could.
 */
export async function echoingGateway(): Promise<{ url: string; close: () => Promise<void> }> {
  const { challenge } = await realMismatchReply();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (socket) => {
    socket.send(JSON.stringify(challenge));
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data)) as { id?: string; method?: string; params?: unknown };
      if (frame.method !== "connect") return;
      socket.send(
        JSON.stringify({
          type: "res",
          id: frame.id,
          ok: false,
          error: {
            code: "INVALID_REQUEST",
            message: `Refused connect ${JSON.stringify(frame.params)}`,
          },
        }),
      );
      socket.close(1008);
    });
  });
  const port = (server.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}`,
    close: () => {
      for (const client of server.clients) client.terminate();
      return closeWithin(new Promise<void>((resolve) => server.close(() => resolve())));
    },
  };
}

/** A gateway frame, as far as a relay reads and changes it. */
export type RelayFrame = {
  type?: string;
  id?: string;
  method?: string;
  params?: Record<string, unknown>;
  ok?: boolean;
  payload?: Record<string, unknown>;
  error?: unknown;
};

/**
 * A loopback relay to a gateway. `fromPhone` sees each request the app sends and
 * may answer it itself instead of passing it on; `fromGateway` may change a reply
 * on its way back, knowing the method it answers. `drop` closes the app's
 * sockets, so it connects again.
 */
export async function relay(
  upstream: string,
  hooks: {
    fromPhone?: (frame: RelayFrame) => RelayFrame | null | Promise<RelayFrame | null>;
    /** Return false to hold this frame and forward it later, in wire order. */
    fromGateway?: (
      frame: RelayFrame,
      method: string | undefined,
      forward: () => void,
    ) => void | false | Promise<void | false>;
  },
): Promise<{ url: string; drop: () => void; close: () => Promise<void> }> {
  const sockets = new Set<WebSocket>();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (phone) => {
    const gateway = new WebSocket(upstream);
    sockets.add(gateway);
    const methods = new Map<string, string>();
    gateway.on("close", () => {
      sockets.delete(gateway);
      phone.close();
    });
    gateway.on("error", () => phone.close());
    phone.on("close", () => gateway.terminate());
    phone.on("error", () => gateway.terminate());
    phone.on("message", async (data) => {
      const frame = JSON.parse(String(data)) as RelayFrame;
      const answer = await hooks.fromPhone?.(frame);
      if (answer) {
        if (phone.readyState === WebSocket.OPEN) phone.send(JSON.stringify(answer));
        return;
      }
      if (frame.type === "req" && frame.id && frame.method) methods.set(frame.id, frame.method);
      if (gateway.readyState === WebSocket.OPEN) gateway.send(String(data));
      else if (gateway.readyState === WebSocket.CONNECTING)
        gateway.once("open", () => gateway.send(String(data)));
    });
    gateway.on("message", async (data) => {
      const frame = JSON.parse(String(data)) as RelayFrame;
      const forward = () => {
        if (phone.readyState === WebSocket.OPEN) phone.send(JSON.stringify(frame));
      };
      const method = frame.id === undefined ? undefined : methods.get(frame.id);
      if ((await hooks.fromGateway?.(frame, method, forward)) !== false) forward();
    });
  });
  const port = (server.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}`,
    drop: () => {
      for (const phone of server.clients) phone.terminate();
    },
    close: () => {
      for (const phone of server.clients) phone.terminate();
      for (const socket of sockets) socket.terminate();
      return closeWithin(new Promise<void>((resolve) => server.close(() => resolve())));
    },
  };
}

/**
 * Maestro's whole view of the screen as text: every label and value the app exposes. With
 * `signal`, the read, its second try included, is stopped and fails once it is aborted, and
 * no second try starts past `deadline` (`hierarchy`).
 */
export async function screenText(
  signal?: AbortSignal,
  deadline?: number,
  maestro?: MaestroRun,
): Promise<string> {
  return hierarchy(signal, deadline, maestro);
}

/** How many of the app's own data files hold each needle, as UTF-8 or UTF-16. */
export function containerHits(needles: string[]): number[] {
  const root = simctlRead(["get_app_container", env.device, env.bundle, "data"]).trim();
  const hits = needles.map(() => 0);
  const visit = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) {
        const bytes = readFileSync(path);
        needles.forEach((needle, i) => {
          if (bytes.includes(Buffer.from(needle)) || bytes.includes(Buffer.from(needle, "utf16le")))
            hits[i]! += 1;
        });
      }
    }
  };
  visit(root);
  return hits;
}

/** The folders the app's share step holds in its cache now (`src/host/share.ts`), by name. */
export function sharedFolders(): string[] {
  const data = simctlRead(["get_app_container", env.device, env.bundle, "data"]).trim();
  try {
    return readdirSync(join(data, "Library", "Caches", "clawtrate-share"));
  } catch {
    return [];
  }
}

/** Keep React Native's JavaScript warnings on this run's Simulator until the token checks read them. */
export function keepAppWarnings(run: SimctlRunner = xcrunSimctl): void {
  simctlOnce(
    [
      "spawn",
      env.device,
      "log",
      "config",
      "--subsystem",
      "com.facebook.react.log",
      "--category",
      "javascript",
      "--mode",
      "level:info,persist:info",
    ],
    run,
  );
}

/**
 * The app's own log lines from the last `sinceSeconds`, from the device's
 * unified log. The start is fixed once, as a date `log show` takes, so a read
 * that is asked again still begins where the first one did. With `timeoutMs`,
 * the read has that long in all, across its attempts and pauses (`simctlRead`). `style`
 * is the form `log show` gives it in. Either has the Info records, which `log show`
 * leaves out unless asked: React Native writes the app's warnings there
 * (`RCTLogTypeForLogLevel` in React/Base/RCTLog.mm), core's among them. Not the Debug
 * records: of the app's JavaScript, React Native writes only `console.debug` and
 * `console.trace` there, which the app never calls, and the device keeps none unless
 * its log is set to.
 */
export function appLog(
  sinceSeconds: number,
  timeoutMs?: number,
  run?: SimctlRunner,
  pause?: (ms: number) => void,
  now: () => number = Date.now,
  style: "compact" | "ndjson" = "compact",
): string {
  // UTC to the whole second, rounded down so the window holds all it was asked for.
  const from = new Date(now() - sinceSeconds * 1000).toISOString();
  const start = `${from.slice(0, 10)} ${from.slice(11, 19)}+0000`;
  return simctlRead(
    [
      "spawn",
      env.device,
      "log",
      "show",
      "--start",
      start,
      "--style",
      style,
      "--info",
      "--predicate",
      'process == "Clawtrate"',
    ],
    run,
    pause,
    timeoutMs === undefined ? undefined : { ms: timeoutMs, now },
  );
}

/** `appLog` as a JSON record a line, each with its time, zone and whole message (`connectionLines`). */
export const appLogRecords = (sinceSeconds: number, timeoutMs: number) =>
  appLog(sinceSeconds, timeoutMs, undefined, undefined, undefined, "ndjson");

/**
 * How long a check's whole read of the app's log may take, across its attempts and pauses: as
 * long as one attempt may. A read that hangs to that limit ends there, rather than three such
 * reads spending a quarter of an hour of the job's time.
 */
export const APP_LOG_TOTAL_MS = 5 * 60_000;

/**
 * `appLog` with `timeoutMs` in all, handing `note` a line on how long the read took and how many
 * attempts it made, whether it gave the log or failed, and how much it gave. The token checks add
 * the line to their result, as the evidence for APP_LOG_TOTAL_MS and the 64 MB a run may print.
 */
export function timedAppLog(
  sinceSeconds: number,
  timeoutMs: number,
  note: (line: string) => void,
  run: SimctlRunner = xcrunSimctl,
  pause?: (ms: number) => void,
  now: () => number = Date.now,
): string {
  const begun = now();
  let attempts = 0;
  let bytes: number | null = null;
  try {
    const log = appLog(
      sinceSeconds,
      timeoutMs,
      (args, limitMs) => {
        attempts += 1;
        return run(args, limitMs);
      },
      pause,
      now,
    );
    bytes = Buffer.byteLength(log);
    return log;
  } finally {
    const took = `${((now() - begun) / 1000).toFixed(1)} s of its ${timeoutMs / 1000} s`;
    const tries = `${attempts} ${attempts === 1 ? "attempt" : "attempts"}`;
    const mb = 1024 * 1024;
    const size =
      bytes === null ? "" : `: ${(bytes / mb).toFixed(1)} MB of its ${RUN_OUTPUT_LIMIT / mb} MB`;
    note(
      `The app's log ${bytes === null ? "failed after" : "was read in"} ${took}, in ${tries}${size}.`,
    );
  }
}

/**
 * Core's warning when a socket to the gateway fails before its handshake (`onConnectError`), as
 * the app logs it, at Info as React Native writes every warning. F-001's check causes it at the
 * address nothing listens on: refused, React Native's socket gives its error before its close.
 */
export const CONNECT_FAILED_WARNING = "[core] connection attempt failed: WebSocket error";

/**
 * Fails unless `log`, a read of the app's log for a token, holds `warning`, which `cause` is
 * expected to have made the app write.
 */
export function expectWarning(log: string, warning: string, cause: string): void {
  const message = `[com.facebook.react.log:javascript] ${warning}`;
  if (
    log
      .split("\n")
      .some((line) => /^\S+ \S+\s+I\s+Clawtrate\[/.test(line) && line.endsWith(message))
  )
    return;
  throw new Error(`The app log is missing the expected Info warning from ${cause}: "${warning}".`);
}

/** Check the whole log without putting its contents or the token in a failing test report. */
export function expectNoLogTokens(log: string, ...tokens: string[]): void {
  if (tokens.some((token) => log.includes(token)))
    throw new Error("The app logged a gateway token.");
}

/** One of the device's built-in displays, as CoreDevice reports it, in points. */
export type Display = {
  id: number;
  name: string;
  active: boolean;
  on: boolean;
  width: number;
  height: number;
  rotation: string;
};

/**
 * The device's built-in displays and which one is in use. iPhone Duo has two:
 * folded, the outer one is active and the inner one is off. With `limitMs`, a
 * read that has no answer by then fails.
 */
export function displays(limitMs?: number): Display[] {
  mkdirSync(OUTPUT, { recursive: true });
  const file = join(OUTPUT, "displays.json");
  // The JSON output is devicectl's stable one; its text output is not.
  const result = spawnSync(
    "xcrun",
    [
      "devicectl",
      "device",
      "info",
      "displays",
      "--device",
      env.device,
      "--quiet",
      "--json-output",
      file,
    ],
    { encoding: "utf8", timeout: limitMs, killSignal: "SIGKILL" },
  );
  if (result.status !== 0) throw new Error(`devicectl device info displays: ${result.stderr}`);
  const report = JSON.parse(readFileSync(file, "utf8")) as {
    result: {
      displays: Array<{
        displayId: number;
        name: string;
        active: boolean;
        backlightState: string;
        nativeSize: [number, number];
        pointScale: number;
        currentOrientation: string;
        type: Record<string, unknown>;
      }>;
    };
  };
  return report.result.displays
    .filter((d) => "integrated" in d.type)
    .map((d) => ({
      id: d.displayId,
      name: d.name,
      active: d.active,
      on: d.backlightState !== "off",
      width: d.nativeSize[0] / d.pointScale,
      height: d.nativeSize[1] / d.pointScale,
      rotation: d.currentOrientation,
    }));
}

/** What the app measured of its window (modules/clawtrate-layout logs each change), oldest first. */
export type MeasuredWindow = {
  width: number;
  height: number;
  hinge: boolean;
  sizeClass: "compact" | "regular";
  bar: "none" | "left" | "right";
  regions: number;
  safe: { top: number; bottom: number; left: number; right: number };
};

export function measuredWindows(sinceSeconds: number): MeasuredWindow[] {
  const pattern =
    /window (\d+)x(\d+) hinge=(true|false) sizeClass=(compact|regular) bar=(none|left|right) regions=(\d+) safe=(\d+),(\d+),(\d+),(\d+)/g;
  return [...appLog(sinceSeconds, APP_LOG_TOTAL_MS).matchAll(pattern)].map((m) => ({
    width: Number(m[1]),
    height: Number(m[2]),
    hinge: m[3] === "true",
    sizeClass: m[4] as MeasuredWindow["sizeClass"],
    bar: m[5] as MeasuredWindow["bar"],
    regions: Number(m[6]),
    safe: { top: Number(m[7]), bottom: Number(m[8]), left: Number(m[9]), right: Number(m[10]) },
  }));
}

/** A loopback port nothing listens on. */
export async function deadPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * With CLAWTRATE_IOS_SHOTS set, the screen as it is now, in light and in dark.
 * A screenshot is evidence for the report, never an assertion; the wait after
 * changing the appearance only lets the screen redraw. Pass a drawn appearance
 * when the caller already checked the rendered pixels in that mode. Without a name, only report
 * whether screenshots were requested.
 */
export async function shoot(name?: string, drawn?: "light" | "dark") {
  const dir = process.env.CLAWTRATE_IOS_SHOTS;
  if (!dir) return;
  if (name === undefined) return true;
  mkdirSync(dir, { recursive: true });
  for (const appearance of drawn ? [drawn] : ["light", "dark"]) {
    if (!drawn) {
      simctl("ui", env.device, "appearance", appearance);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    screenshot(join(dir, `${name}-${appearance}.png`));
  }
  if (drawn) return true;
  simctl("ui", env.device, "appearance", "light");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return true;
}
