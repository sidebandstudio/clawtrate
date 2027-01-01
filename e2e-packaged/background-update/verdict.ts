// The background update check's decisions, apart from the Mac they run on, so unit tests can run
// them (test/background-update.test.ts). check.ts and summary.ts use them on the hosted job.

import { BOT_NAME, CHAT_TITLE, REPLY, SAID } from "./engine.ts";

/**
 * `first`: the app is the first device on the engine. `let-in`: its connection was ended, and a
 * second device says yes to it. `rehearse`: the update and the presses alone.
 */
export const ROUNDS = ["first", "let-in"] as const;
export type Round = (typeof ROUNDS)[number] | "rehearse";
/** `rehearsed` is never a pass: a rehearsal checks only the update. */
export type Verdict = "passed" | "failed" | "rehearsed";

/** The app takes any of these as an automated launch, which keeps to a folder of its own. */
export const AUTOMATED = [
  "CI",
  "VITEST",
  "CLAWTRATE_E2E_RUN",
  "CLAWTRATE_AUTOMATED",
  "CLAWTRATE_SCREENSHOT",
  "CLAWTRATE_SETUP_SANDBOX",
] as const;

export const REHEARSED = "Only the update was tried. Nothing else was checked.";
/** A round that `from` gave nothing to check in. */
export const notChecked = (round: Round, from: string): string =>
  `The ${round === "let-in" ? "second" : "first"} round wasn't checked with v${from}.`;

/** One line of what window.applescript read. */
export interface Element {
  role: string;
  subrole: string;
  text: string;
}

export function readScreen(output: string): Element[] {
  return output.split("\n").flatMap((line) => {
    const [role = "", subrole = "", ...text] = line.split("\t");
    return role === "" ? [] : [{ role, subrole, text: text.join(" ").trim() }];
  });
}

export const shows = (screen: readonly Element[], words: string): boolean =>
  screen.some((element) => element.text.includes(words));

const isDialog = ({ role, subrole }: Element): boolean =>
  role === "AXSheet" || role === "AXDialog" || /Dialog/.test(subrole);

/** The first-run page, which an app with no bots opens over everything else, and its way past it. */
export const WELCOME = "Welcome to Clawtrate";
export const SKIP = "Skip for now";
export const welcomeIn = (screen: readonly Element[]): boolean =>
  screen.some((element) => isDialog(element) && element.text === WELCOME);

/** The welcome page's question that only an app on an engine of its own asks. */
export const WHERE = "Where your bots live";
export const asksWhere = (screen: readonly Element[]): boolean =>
  welcomeIn(screen) && screen.some(({ role, text }) => role === "AXHeading" && text === WHERE);

/**
 * What the window showed, for a wait that ended: the app's own headings and buttons, in a few
 * words. Nothing of the bot or its chat.
 */
export function showed(screen: readonly Element[] | null): string {
  if (screen === null) return "the window couldn't be read";
  const words = ["AXHeading", "AXButton"].flatMap((role) =>
    screen.flatMap((element) =>
      element.role === role &&
      element.text !== "" &&
      ![BOT_NAME, CHAT_TITLE, SAID, REPLY].some((own) => element.text.includes(own))
        ? [element.text.length > 40 ? `${element.text.slice(0, 40)}…` : element.text]
        : [],
    ),
  );
  if (words.length === 0) return "the window showed no heading or button";
  const few = [...new Set(words)].slice(0, 8).map((text) => `"${text}"`);
  return `the window showed ${few.join(", ")}`;
}

/** What stands in the window in place of the bots, or asks the person something about them. */
export const COVERS = [
  "Loading your bots",
  "Your bots on this Mac",
  "Clawtrate needs an update",
  "Clawtrate also runs in the background on this Mac",
  "Waiting for your yes on another device.",
  "This app can't be let",
  "Let a new device in?",
] as const;

/** Every question in the window: a dialog or a sheet, and a cover unless `covers` is false. */
export function questionsIn(screen: readonly Element[], covers = true): string[] {
  return screen.flatMap((element) => {
    const { text } = element;
    if (isDialog(element)) return [text || "a dialog"];
    return covers && COVERS.some((words) => text.includes(words)) ? [text] : [];
  });
}

/** A window as the window server lists it (first-run/window-server.js). */
export interface SystemWindow {
  pid: number;
  owner: string | null;
  layer: number;
  bounds: { Width: number; Height: number };
}

/** The app's own window, not its menu bar item or a small panel. */
export const appWindow = (windows: readonly SystemWindow[], pid: number): boolean =>
  windows.some(
    (window) =>
      window.pid === pid &&
      window.layer === 0 &&
      window.bounds.Width >= 400 &&
      window.bounds.Height >= 300,
  );

const ASKS =
  /^(?:SecurityAgent|UserNotificationCenter|CoreServicesUIAgent|Local Network Privacy|universalAccessAuthWarn)$/;

/** macOS's own questions: a keychain, a permission or a warning about an app. */
export const systemQuestions = (windows: readonly SystemWindow[]): string[] =>
  windows.flatMap(({ owner, bounds }) =>
    owner !== null && ASKS.test(owner) && bounds.Width >= 180 && bounds.Height >= 100
      ? [`a window of macOS (${owner})`]
      : [],
  );

export interface AppProcess {
  pid: number;
  ppid: number;
  command: string;
}

/** The processes of the app at `app`, out of `ps -axo pid=,ppid=,command=`. */
export const appProcesses = (ps: string, app: string): AppProcess[] =>
  ps.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match && match[3]!.startsWith(`${app}/`)
      ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3]! }]
      : [];
  });

/** The app's main processes: one, unless another copy hangs from before. */
export const mainProcesses = (processes: readonly AppProcess[], app: string): AppProcess[] => {
  const executable = `${app}/Contents/MacOS/Clawtrate`;
  return processes.filter(
    ({ command }) => command === executable || command.startsWith(`${executable} `),
  );
};

/** The engine the app starts for itself, which it has none of on this Mac's own. */
export const ownEngines = (processes: readonly AppProcess[]): AppProcess[] =>
  processes.filter(({ command }) => command.includes("--utility-sub-type=node.mojom.NodeService"));

export type Offer =
  | { step: "download" | "restart"; version: string; name: string }
  /** One press does both (#9097). The version is in the panel this button opens. */
  | { step: "panel"; name: string };

/**
 * What the update button's name offers: "Update available: Clawtrate 1.2.3", or the restart. An app
 * that updates with one press says "Update available" alone.
 */
export function offerIn(screen: readonly Element[]): Offer | null {
  for (const { role, text } of screen) {
    if (role !== "AXButton") continue;
    if (text === "Update available") return { step: "panel", name: text };
    const match = /^(Update available|Restart to Update): Clawtrate (\S+)$/.exec(text);
    if (match) {
      const step = match[1] === "Update available" ? "download" : "restart";
      return { step, version: match[2]!, name: text };
    }
  }
  return null;
}

/** The open panel of an app that updates with one press. */
export interface Panel {
  version: string;
  /** The engine that runs on its own comes along. */
  engine: boolean;
  /** The button that starts it. */
  press: string;
}

const BUTTONS = ["Update", "Update this Mac"];

/** That panel, once it is open and ready to start. */
export function panelIn(screen: readonly Element[]): Panel | null {
  const at = screen.findIndex(
    (element) => isDialog(element) && element.text === "An update is ready",
  );
  if (at < 0) return null;
  const panel = screen.slice(at);
  const version = panel.flatMap(({ role, text }) =>
    role === "AXStaticText" ? (/^Clawtrate (\d\S*)$/.exec(text)?.[1] ?? []) : [],
  )[0];
  const press = panel.find(({ role, text }) => role === "AXButton" && BUTTONS.includes(text));
  if (version === undefined || press === undefined) return null;
  const engine = panel.some(({ text }) => text === "App and engine");
  return { version, engine, press: press.text };
}

/** Whether the update ended without the new version. */
export const failedIn = (screen: readonly Element[]): boolean =>
  screen.some(({ role, text }) => role === "AXHeading" && text === "Couldn't update");

/**
 * What to do with a read while the update is waited for. The welcome page hides the Update button:
 * a rehearsal's app has no bots, and skips the page; in the other rounds the bots have to be there.
 */
export function towardOffer(
  screen: readonly Element[],
  round: Round,
): Offer | "skip" | "no bots" | null {
  if (welcomeIn(screen)) return round === "rehearse" ? "skip" : "no bots";
  return offerIn(screen);
}

/** The engine's service. */
export interface EngineIs {
  pid: number | null;
  start: string;
  engineId: string;
  version: string;
}

/** What the check saw once the app had updated itself. */
export interface Seen {
  to: string;
  installed: string;
  /** The new copy's signature meets the requirement of the one before. */
  signature: boolean;
  /** The process that runs is the installed copy's code. */
  runsInstalled: boolean;
  windowBefore: boolean;
  /** Looked at before anything was pressed or read. */
  windowAfter: boolean;
  /** The app's main processes, and those from before the update that still run. */
  mains: number;
  leftOver: number;
  /** The same process once everything was read. */
  stayedOpen: boolean;
  engineBefore: EngineIs;
  engineAfter: EngineIs | null;
  /** The version the update brings the engine to; null when the engine never stops. */
  engineTo: string | null;
  readable: boolean;
  questions: readonly string[];
  /** What of the chat the engine's record no longer holds as it was. */
  chatChanges: readonly string[];
  /** What only the app on this Mac's engine shows; null in a rehearsal. */
  joined: {
    device: string;
    devicesAfter: readonly { id: string; connected: boolean }[];
    ownEngines: number;
    botShown: boolean;
    chatShown: boolean;
  } | null;
}

/** Everything that isn't as it should be, in words anyone may read; empty when all of it is. */
export function problems(seen: Seen): string[] {
  const { engineBefore: before, engineAfter: after, joined } = seen;
  const wrong: (string | false)[] = [
    seen.installed !== seen.to && `the app is v${seen.installed}, not v${seen.to}`,
    !seen.signature && "the new app's signature doesn't meet the one before's",
    !seen.runsInstalled && "the app that runs isn't the one that was installed",
    !seen.windowBefore && "the app's window wasn't open before the update",
    !seen.windowAfter && "the app's window wasn't open after the update",
    seen.mains !== 1 && `${seen.mains} copies of the app run, not 1`,
    seen.leftOver > 0 && `${seen.leftOver} of the app's processes from before still run`,
    !seen.stayedOpen && "the app didn't stay open after the update",
    !seen.readable && "the app's window couldn't be read after the update",
    ...seen.questions.map((question) => `a question was on the screen: ${question}`),
    ...seen.chatChanges,
  ];
  if (after === null) wrong.push("the engine didn't answer after the update");
  else {
    const stopped = before.pid === null || after.pid !== before.pid || after.start !== before.start;
    wrong.push(after.engineId !== before.engineId && "another engine answers");
    if (seen.engineTo === null) {
      wrong.push(
        stopped && "the engine's process stopped during the update",
        after.version !== before.version &&
          `the engine is v${after.version}, not v${before.version} as before`,
      );
    } else {
      wrong.push(
        after.pid === null && "the engine doesn't run as its service",
        after.version !== seen.engineTo &&
          `the engine is v${after.version}, not v${seen.engineTo} like the app`,
      );
    }
  }
  if (joined !== null) {
    const [device, ...more] = joined.devicesAfter;
    wrong.push(
      device === undefined && "the app's device is gone from the engine",
      more.length > 0 && `the engine lists ${joined.devicesAfter.length} devices for the app`,
      device !== undefined && device.id !== joined.device && "the app came back as another device",
      device !== undefined && !device.connected && "the app isn't connected to the engine",
      joined.ownEngines > 0 && "the app started an engine of its own",
      !joined.botShown && "the bot isn't in the app's window",
      !joined.chatShown && "the chat's words aren't in the app's window",
    );
  }
  return wrong.filter((each) => each !== false);
}

/** What a round's result.json says, as far as the summary needs it. */
export interface RoundResult {
  verdict?: Verdict;
  why?: string;
  system?: string;
}

export interface Summary {
  from: string;
  to: string;
  verdict: Verdict;
  /** True only when both rounds passed: never for a rehearsal. */
  passed: boolean;
  rounds: Record<string, { verdict: Verdict; why: string; system: string | null }>;
}

/** The run's answer. A round that left no result failed, and so did a rehearsal that says it passed. */
export function summarize(
  from: string,
  to: string,
  rehearsal: boolean,
  results: Readonly<Record<string, RoundResult | null>>,
): Summary {
  const good: Verdict = rehearsal ? "rehearsed" : "passed";
  const wanted: readonly Round[] = rehearsal ? ["rehearse"] : ROUNDS;
  const rounds = Object.fromEntries(
    wanted.map((round) => {
      const result = results[round] ?? null;
      const verdict: Verdict = result?.verdict === good ? good : "failed";
      const why = result?.why ?? "The round left no result.";
      return [round, { verdict, why, system: result?.system ?? null }];
    }),
  );
  const verdict = Object.values(rounds).every((round) => round.verdict === good) ? good : "failed";
  return { from, to, verdict, passed: verdict === "passed", rounds };
}

/** The step summary: the run's answer, then a line for each round with the macOS it ran on. */
export function summaryMarkdown(summary: Summary): string {
  const rehearsal = "rehearse" in summary.rounds;
  const word = { passed: "passed", failed: "FAILED", rehearsed: "rehearsed" }[summary.verdict];
  return [
    `${rehearsal ? "Rehearsal of the background" : "Background"} update ${summary.from} to ${summary.to}: ${word}`,
    ...(rehearsal ? ["", REHEARSED] : []),
    "",
    ...Object.entries(summary.rounds).map(
      ([round, { verdict, why, system }]) =>
        `- ${round} (macOS ${system ?? "unknown"}): ${verdict}. ${why}`,
    ),
    "",
  ].join("\n");
}
