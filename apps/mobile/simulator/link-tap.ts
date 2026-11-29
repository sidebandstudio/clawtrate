// How F-063 opens a link in Safari and waits for the listener's GET (#1195). On #1185's run the
// plain link's tap passed in Maestro and no GET came in 90 s, and nothing said whether the tap had
// opened anything. Two causes fit: the tap landed while the app was still coming to the front, or
// Safari came forward with its earlier page and was slow to load the new one. Here the check asks
// the device which, taps once more only when the app still shows the link, and waits longer only
// when Safari is in front.

import { mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  appLog,
  displays,
  env,
  screenText,
  simctlRead,
  steps,
  transcriptLinkTap,
  within,
} from "./harness.ts";

/** The system browser's bundle id. */
export const SAFARI = "com.apple.mobilesafari";

/** Where each step's Maestro output goes; the failed job's artifact keeps its `screenshots`. */
const OUTPUT = join(import.meta.dirname, "../build/maestro");

/** How long each wait and read may take. */
export type LinkBounds = {
  /** The GET after the tap. */
  firstMs: number;
  /** The GET after one more tap, or while Safari is in front. */
  secondMs: number;
  /** Whether Safari runs, from the device's process list. */
  safariMs: number;
  /** Maestro's view of the screen. */
  screenMs: number;
  /** The app's log since the tap. */
  logMs: number;
  /** The screenshot for the failed job's artifact. */
  shotMs: number;
};

export const LINK_BOUNDS: LinkBounds = {
  // A minute leaves a slow runner room to start Safari, and a tap that did nothing costs no more
  // than that. Each run's notice says how long the GET took, which shows whether it is enough.
  firstMs: 60_000,
  // Safari in front on a slow hosted runner, still loading the page: #1195's run had gone half an
  // hour. With the first minute this is the three minutes the first link had before.
  secondMs: 120_000,
  // Each read is cut at its bound, so a stalled device can't hold back the failure it explains.
  // The process list answers in about a second (harness.ts, READ_LIMIT_MS).
  safariMs: 30_000,
  screenMs: 60_000,
  logMs: 60_000,
  shotMs: 30_000,
};

/** How often the listener is asked whether the GET came. */
const POLL_MS = 500;
/** Seconds of the app's log read from before the tap: the read's window is in whole seconds. */
const LOG_BEFORE_TAP_S = 5;
/** The most of the app's lines about opening a link a message holds. */
const OPENING_LINES_SHOWN = 10;

/** A read's answer, or in fixed words why it gave none (`within`). */
export type Read<T> = { ok: true; value: T } | { ok: false; why: string };

/**
 * What Maestro's view of the screen shows: the app's chat with the link wholly in it (`link`), the
 * chat without it (`chat`), or no chat at all (`elsewhere`), as when Safari is in front.
 */
export type Front = "link" | "chat" | "elsewhere";

/** When the link's GET came, and what the device said when it hadn't come in the first bound. */
export type Seen =
  | { get: "in time" }
  | { get: "while asked" | "not yet"; safari: Read<boolean>; front: Read<Front> };

/**
 * What the check does next: nothing more (`tapped once`, `came late`), one more tap (`still in
 * front`), a longer wait with no tap (`Safari in front`), or fail at once (`neither readable`,
 * `nothing to wait for`).
 */
export type Move =
  | "tapped once"
  | "came late"
  | "still in front"
  | "Safari in front"
  | "neither readable"
  | "nothing to wait for";

/**
 * The rule. A GET within the first bound needs nothing more, and neither does one that came while
 * the device was asked. Otherwise the screen decides first. The chat with the link in view means
 * the tap did nothing: the app is still in front, so it is tapped once more, which asks for the
 * same GET and leaves the same state. The chat without the link means no GET is coming and the
 * tap can't be repeated where it was. With no chat on screen, a running Safari is taken to be in
 * front, loading: no tap, since one would land on Safari's page, and a longer wait. A Safari that
 * isn't running can't send the GET. When the screen couldn't be read, Safari decides the same way,
 * and when neither could be read, nothing argues for a tap or a wait.
 */
export function nextMove(seen: Seen): Move {
  if (seen.get === "in time") return "tapped once";
  if (seen.get === "while asked") return "came late";
  const { safari, front } = seen;
  if (front.ok && front.value === "link") return "still in front";
  if (front.ok && front.value === "chat") return "nothing to wait for";
  if (safari.ok) return safari.value ? "Safari in front" : "nothing to wait for";
  return front.ok ? "Safari in front" : "neither readable";
}

type Node = { attributes?: Record<string, string>; children?: Node[] };
type Bounds = { x1: number; y1: number; x2: number; y2: number };
const BOUNDS = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/;

/**
 * What Maestro's view of the screen (`hierarchy`, as JSON text) shows of the link `pattern`
 * matches, found as `transcriptLinkTap` finds it: the first element whose text matches, and the
 * transcript's view. Throws when the text holds no view.
 */
export function linkOnScreen(hierarchy: string, pattern: RegExp): Front {
  const tree = JSON.parse(hierarchy.slice(hierarchy.indexOf("{"))) as Node;
  let viewport: Bounds | undefined;
  let link: Bounds | undefined;
  const walk = (node: Node) => {
    const a = node.attributes ?? {};
    const m = BOUNDS.exec(a.bounds ?? "");
    if (m) {
      const bounds = { x1: +m[1]!, y1: +m[2]!, x2: +m[3]!, y2: +m[4]! };
      if (a["resource-id"] === "transcript") viewport ??= bounds;
      if (!link && (pattern.test(a.accessibilityText ?? "") || pattern.test(a.text ?? "")))
        link = bounds;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  if (!viewport) return "elsewhere";
  const inView =
    link !== undefined &&
    link.x1 >= viewport.x1 &&
    link.y1 >= viewport.y1 &&
    link.x2 <= viewport.x2 &&
    link.y2 <= viewport.y2;
  return inView ? "link" : "chat";
}

/** An app by its bundle id, printed only when it is Safari. */
const app = (bundle: string) => (bundle === SAFARI ? `"${SAFARI}"` : "(another app)");

/**
 * iOS's records in the app's process about leaving it for another app: FrontBoard's request to
 * open an app, its answer, and UIKit's deactivation of the app, which comes when another app takes
 * the front. Each is printed only from fixed words and what its pattern captured, so whatever else
 * its line holds is never printed.
 */
const OPENING_RECORDS: ReadonlyArray<[RegExp, (m: RegExpExecArray) => string]> = [
  [
    /\[FBSSystemService\](?:\[0x[\da-f]+\])? Sending request to open "([\w.-]+)"/,
    (m) => `[FBSSystemService] Sending request to open ${app(m[1]!)}`,
  ],
  [
    /\[FBSSystemService\](?:\[0x[\da-f]+\])? Request successful\b/,
    () => "[FBSSystemService] Request successful",
  ],
  [
    /\[FBSSystemService\](?:\[0x[\da-f]+\])? Error handling open request for ([\w.-]+)(?:.*?\bcode: (\d+) \((\w+)\))?/,
    (m) =>
      `[FBSSystemService] Error handling open request for ${app(m[1]!)}${m[2] ? `: code ${m[2]} (${m[3]})` : ""}`,
  ],
  [
    /\bDeactivation reason (added|removed): (\d+); deactivation reasons: (\d+) -> (\d+); animating application lifecycle event: ([01])\b/,
    (m) =>
      `Deactivation reason ${m[1]}: ${m[2]}; deactivation reasons: ${m[3]} -> ${m[4]}; animating application lifecycle event: ${m[5]}`,
  ],
];

/**
 * What the app's log says of opening a link. The app logs nothing itself when it opens one
 * (`openLink` in Markdown.tsx), so these are iOS's records in its process (`OPENING_RECORDS`),
 * each rebuilt from fixed words, digits and Safari's bundle id: no address, path or token can be
 * in them. Any other line is dropped.
 */
export function openingLines(log: string): string[] {
  return log.split(/\r?\n/).flatMap((line) => {
    for (const [pattern, said] of OPENING_RECORDS) {
      const m = pattern.exec(line);
      if (m) return [said(m)];
    }
    return [];
  });
}

/**
 * What a read is given (`within`): a `signal` aborted once its bound has passed, and its
 * `deadline`, a time as `performance.now()` gives it. A synchronous read stops itself by then.
 */
export type ReadLimit = { signal: AbortSignal; deadline: number };

/** The device as the link check asks it. */
export type LinkDevice = {
  /** Tap the link, as Maestro's steps under `name`. */
  tap: (name: string) => Promise<unknown>;
  /** Whether the listener has had the link's GET. */
  got: () => boolean;
  /** Whether Safari runs. */
  safari: (limit: ReadLimit) => boolean | Promise<boolean>;
  /** What the screen shows of the link. Once `signal` is aborted, the read ends. */
  front: (limit: ReadLimit) => Front | Promise<Front>;
  /** The app's log from the last `sinceSeconds`. */
  log: (sinceSeconds: number, limit: ReadLimit) => string | Promise<string>;
  /** Save the screen as a PNG at `file`. */
  screenshot: (file: string, limit: ReadLimit) => unknown;
  /** A line in the run's report, a notice on CI. */
  annotate: (message: string, type: "notice") => Promise<unknown>;
  /** The clock the waits keep, in milliseconds, and their pause between looks at the listener. */
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

/**
 * `read`, given `ms` (`within`): Maestro's view of the screen, `stoppable`, is killed at its bound
 * and waited for, so it isn't running when the check goes on to its next step. Why a read gave no
 * answer is said in fixed words, so no path or address from an error reaches the message.
 */
async function bounded<T>(
  read: (limit: ReadLimit) => T | Promise<T>,
  ms: number,
  stoppable = false,
): Promise<Read<T>> {
  const done = await within((signal, deadline) => read({ signal, deadline }), ms, stoppable);
  if (done.ok) return done;
  return { ok: false, why: done.why === "timed out" ? `timed out after ${ms / 1000} s` : done.why };
}

/** What the device said when the GET hadn't come, and where its screenshot went. */
type Asked = {
  safari: Read<boolean>;
  front: Read<Front>;
  log: Read<string[]>;
  shot: Read<unknown>;
  file: string;
};

/**
 * Ask the device, in this order: what the screen shows of the link, whether Safari runs, and what
 * the app's log since `tapped` says of opening it. The screen comes first, so a Safari it shows in
 * front is running by the time the process list is read. Then save the screen as `shot` under the
 * steps' own folder, where the failed job's artifact keeps it.
 */
async function ask(
  device: LinkDevice,
  bounds: LinkBounds,
  tapped: number,
  name: string,
  shot: string,
): Promise<Asked> {
  const front = await bounded(device.front, bounds.screenMs, true);
  const safari = await bounded(device.safari, bounds.safariMs);
  const since = Math.ceil((device.now() - tapped) / 1000) + LOG_BEFORE_TAP_S;
  const read = await bounded((limit) => device.log(since, limit), bounds.logMs);
  const log: Read<string[]> = read.ok ? { ok: true, value: openingLines(read.value) } : read;
  const file = join(OUTPUT, name, "screenshots", `${shot}.png`);
  const saved = await bounded((limit) => device.screenshot(file, limit), bounds.shotMs);
  return { safari, front, log, shot: saved, file };
}

const FRONT_WORDS: Record<Front, string> = {
  link: "the app is in front with the link in view",
  chat: "the app is in front in the chat, without the link wholly in view",
  elsewhere: "the app's chat isn't on screen",
};

/** What the device said, one line each, for a notice or a failure's message. */
function said({ safari, front, log, shot, file }: Asked): string[] {
  const lines = log.ok ? log.value : [];
  const more = lines.length - OPENING_LINES_SHOWN;
  const shown = [
    ...lines.slice(0, OPENING_LINES_SHOWN),
    ...(more > 0 ? [`(and ${more} more)`] : []),
  ];
  return [
    safari.ok
      ? safari.value
        ? "Safari runs"
        : "Safari isn't running"
      : `whether Safari runs couldn't be read: it ${safari.why}`,
    front.ok ? FRONT_WORDS[front.value] : `the screen couldn't be read: it ${front.why}`,
    !log.ok
      ? `the app's log couldn't be read: it ${log.why}`
      : lines.length === 0
        ? "the app's log since the tap says nothing of opening a link"
        : `the app's log since the tap: ${shown.join(" | ")}`,
    shot.ok
      ? `the screen is saved as ${relative(OUTPUT, file)}`
      : `the screen couldn't be saved: it ${shot.why}`,
  ];
}

/**
 * Tap a link in the transcript and wait for Safari's GET for it (#1195): `link.steps` names the
 * tap's steps, and `link.what` the link in the run's report. The GET has `bounds.firstMs`. When it
 * doesn't come, the device is asked (`ask`). `nextMove` decides: one more tap, named
 * "<steps>-again", or a longer wait with no tap, each said in a notice and given `bounds.secondMs`
 * from when the tap's steps end. A second miss fails, with what the device said both times and the
 * screenshots' paths, and so does a move that fails at once. A GET that came is said in a notice
 * too, with how long it took. A Maestro failure of the first tap is thrown as it was; of the
 * second, with what the device said, once the GET has had `bounds.secondMs` after it too. Resolves
 * with the number of taps that Maestro completed. The app is the process it was before the first
 * tap, since it was in front for the second, so the caller's `leaving()` from then still holds.
 */
export async function opensInSafari(
  link: { steps: string; what: string },
  device: LinkDevice,
  bounds: LinkBounds = LINK_BOUNDS,
): Promise<number> {
  const waitGet = async (ms: number) => {
    const end = device.now() + ms;
    for (;;) {
      if (device.got()) return true;
      if (device.now() >= end) return false;
      await device.sleep(POLL_MS);
    }
  };
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  /**
   * How long after a tap's steps ended it is now, and how long they took: the bound is the first. A
   * GET that came while they ran is seen as they end.
   */
  const after = (tap: string, began: number, ended: number) =>
    `${secs(device.now() - ended)} after ${tap}'s steps ended, which took ${secs(ended - began)}`;
  const what = `${link.what[0]!.toUpperCase()}${link.what.slice(1)}`;
  const notice = (message: string) => device.annotate(`${what}: ${message}`, "notice");
  const failure = (lines: string[], cause?: unknown) => {
    const head = `Timed out waiting for Safari's loopback GET for ${link.what}`;
    return new Error([head, ...lines].join("\n"), { cause });
  };

  const tapped = device.now();
  await device.tap(link.steps);
  // The bound is counted from here, after the steps that tapped, which can take minutes of their own.
  const tapEnded = device.now();
  const inTime = await waitGet(bounds.firstMs);
  const first = inTime ? null : await ask(device, bounds, tapped, link.steps, "first-miss");
  const move = nextMove(
    first
      ? { get: device.got() ? "while asked" : "not yet", safari: first.safari, front: first.front }
      : { get: "in time" },
  );
  const missed = first
    ? `No GET in ${bounds.firstMs / 1000} s after the tap. Then ${said(first).join("; ")}.`
    : "";
  switch (move) {
    case "tapped once":
      await notice(`Safari's GET was seen ${after("the tap", tapped, tapEnded)}.`);
      return 1;
    case "came late":
      await notice(`${missed} The GET came while the device was asked.`);
      return 1;
    case "neither readable":
      throw failure([
        missed,
        "Neither Safari's state nor the screen could be read, so nothing says whether to tap again or wait, and the check stops here.",
      ]);
    case "nothing to wait for":
      throw failure([
        missed,
        "With Safari not running, or the app in front without the link in view, no GET is coming and the tap can't be repeated where it was, so the check stops here.",
      ]);
    case "still in front":
    case "Safari in front":
      break;
  }

  const again = move === "still in front";
  const how = again ? "So it is tapped once more" : "So with Safari in front, it waits with no tap";
  await notice(`${missed} ${how}, up to ${bounds.secondMs / 1000} s more.`);
  const retapped = device.now();
  let retryFailed: { error: unknown } | null = null;
  if (again) {
    try {
      await device.tap(`${link.steps}-again`);
    } catch (error) {
      // The first tap's Safari may have come in front since the screen was read, so there is no
      // link to tap and its GET may still come: it has the same wait.
      retryFailed = { error };
    }
  }
  const retapEnded = device.now();
  if (await waitGet(bounds.secondMs)) {
    await notice(
      retryFailed
        ? `Safari's GET was seen ${after("the first tap", tapped, tapEnded)}. The second tap's steps failed.`
        : again
          ? `Safari's GET was seen ${after("the second tap", retapped, retapEnded)}.`
          : `Safari's GET was seen ${after("the tap", tapped, tapEnded)}, with Safari in front.`,
    );
    return again && !retryFailed ? 2 : 1;
  }
  const second = await ask(device, bounds, tapped, link.steps, "second-miss");
  const then = again ? "after tapping once more" : "more with Safari in front";
  const error = retryFailed?.error;
  const maestro = error instanceof Error ? error.message : String(error);
  throw failure(
    [
      missed,
      ...(retryFailed ? ["Tapping it once more failed:", maestro] : []),
      `No GET in ${bounds.secondMs / 1000} s ${then}. Then ${said(second).join("; ")}.`,
    ],
    error,
  );
}

/** The milliseconds left before `deadline`, for a synchronous read's own limit. */
const left = (deadline: number) => Math.max(1, Math.ceil(deadline - performance.now()));

/** A simctl read with `ms` in all, across its attempts. One that had no answer in time throws. */
const readWithin = (args: string[], ms: number) =>
  simctlRead(args, undefined, undefined, { ms, now: () => performance.now() });

/** The screen as a PNG by `deadline`: on iPhone Duo, of the display in use, as `shoot` takes it. */
function screenshotBy(file: string, deadline: number) {
  mkdirSync(dirname(file), { recursive: true });
  const active =
    process.env.CLAWTRATE_IOS_FORM === "duo"
      ? displays(left(deadline)).find((d) => d.active)
      : undefined;
  const display = active ? [`--display=${active.id}`] : [];
  readWithin(["io", env.device, "screenshot", ...display, file], left(deadline));
}

/**
 * The Simulator as `opensInSafari` asks it, for the link `pattern` matches in the transcript:
 * Maestro's steps tap it (`transcriptLinkTap`), `got` says whether the listener has its GET, the
 * device's process list says whether Safari runs, and Maestro's view of the screen what it shows.
 */
export function linkOnSimulator(
  pattern: RegExp,
  got: () => boolean,
  annotate: LinkDevice["annotate"],
): LinkDevice {
  return {
    tap: async (name) => steps(name, [await transcriptLinkTap(pattern)]),
    got,
    safari: ({ deadline }) =>
      readWithin(["spawn", env.device, "launchctl", "list"], left(deadline)).includes(
        `UIKitApplication:${SAFARI}`,
      ),
    front: async ({ signal, deadline }) =>
      linkOnScreen(await screenText(signal, deadline), pattern),
    log: (sinceSeconds, { deadline }) => appLog(sinceSeconds, left(deadline)),
    screenshot: (file, { deadline }) => screenshotBy(file, deadline),
    annotate,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
