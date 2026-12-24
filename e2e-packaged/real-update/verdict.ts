// The real update check's decisions, apart from the Mac they run on, so unit tests can run them
// (test/real-update-verdict.test.ts). check.ts and summary.ts use them on the hosted job.

/** An image's answer. `inconclusive`: the run couldn't test the candidate, or couldn't tell. */
export type Verdict = "passed" | "failed" | "inconclusive";

/** A release version (`0.1.1-beta.20261123.7`, `0.1.1`) as numbers to compare; null otherwise. */
function releaseParts(version: unknown): number[] | null {
  const match =
    typeof version === "string"
      ? /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+)\.(\d+))?$/.exec(version)
      : null;
  // A stable release follows every beta of its version.
  return match
    ? match.slice(1).map((part) => (part === undefined ? Infinity : Number(part)))
    : null;
}

/**
 * Whether the feed's offer is the candidate this run checks. The app reads the live feed itself,
 * so a release published while the run goes, or an explicit candidate the feed has moved past,
 * makes it offer a newer release: the check then can't say whether the candidate updates in
 * place, which is inconclusive, never a pass. Any other offer (no version, a malformed one, an
 * older one, the installed one) is the updater or the feed going wrong, which fails.
 */
export function offerVerdict(
  offered: unknown,
  expected: string | undefined,
): { verdict: "proceed" } | { verdict: "inconclusive" | "failed"; reason: string } {
  if (releaseParts(offered) && (!expected || offered === expected)) return { verdict: "proceed" };
  const reason = `offered ${String(offered)}, expected ${expected ?? "a version"}`;
  const got = releaseParts(offered);
  const want = releaseParts(expected);
  const at = got && want ? got.findIndex((part, i) => part !== want[i]) : -1;
  return at !== -1 && got![at]! > want![at]!
    ? { verdict: "inconclusive", reason }
    : { verdict: "failed", reason };
}

/** The time left until `deadline` (from `Date.now()`), never below zero. */
export function remaining(deadline: number, now = Date.now()): number {
  return Math.max(0, deadline - now);
}

/**
 * Settles with `work`, or rejects once `ms` pass without an answer; `abandon` then runs, so the
 * caller can drop what it was waiting on. The timer never outlives the call.
 */
export async function withinLimit<T>(
  what: string,
  ms: number,
  work: Promise<T>,
  abandon: () => void = () => {},
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abandon();
      reject(new Error(`no answer within ${ms} ms to ${what}`));
    }, ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** A window as `first-run/window-server.js` lists it. */
export interface SeenWindow {
  pid: number;
  owner: string | null;
  layer: number;
  bounds: { Width: number; Height: number };
}

/** How long the new version has to show its window, from when its process is first seen. */
export const WINDOW_MS = 30_000;

/**
 * An ordinary window of process `pid`: at the ordinary level, where no alert, menu bar item or Dock
 * icon is, and of a size a person can use.
 */
export const isWindowOf = (pid: number) => (window: SeenWindow) =>
  window.pid === pid &&
  window.layer === 0 &&
  window.bounds.Width >= 400 &&
  window.bounds.Height >= 300;

/** What a look saw; `windows` is null when the last lists couldn't be read. */
export type WindowLook = { shown: boolean; ms: number; windows: SeenWindow[] | null };

/**
 * Looks for a window of process `pid`, first seen at `since`, until it is there or `WINDOW_MS` have
 * passed. The windows are listed once more after that, so a slow Mac's window that came late is no
 * missing one; a list that can't be read then is asked for twice again.
 */
export async function lookForWindow(
  list: () => Promise<SeenWindow[]>,
  pid: number,
  since: number,
  now: () => number = Date.now,
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<WindowLook> {
  for (let late = 0; ;) {
    if (now() - since >= WINDOW_MS) late += 1;
    const windows = await list().catch(() => null);
    const shown = windows?.some(isWindowOf(pid)) ?? false;
    if (shown || (late > 0 && windows !== null) || late === 3)
      return { shown, ms: now() - since, windows };
    await wait(500);
  }
}

/** The windows in words: the process's own first, then the others at the ordinary level. */
function seenWindows(windows: SeenWindow[], pid: number): string {
  const listed = [
    ...windows.filter((window) => window.pid === pid),
    ...windows.filter((window) => window.pid !== pid && window.layer === 0),
  ];
  const words = listed.map(
    ({ pid: of, owner, layer, bounds }) =>
      `${owner ?? "unknown"} (process ${of}, layer ${layer}, ${bounds.Width}x${bounds.Height})`,
  );
  return words.length > 0 ? words.join(", ") : "none";
}

/**
 * The image's answer, the update itself being `inPlace` or not. A window open `before` the restart
 * has to be open `after` it, in process `pid`. Windows that couldn't be listed say nothing against
 * the release, and neither does a new version without a window where the previous one had none. A
 * window says nothing for it when the new version isn't in the data folder the previous one left
 * (`sameData`): it can't have read there how that one was closed.
 */
export function updateVerdict(update: {
  inPlace: boolean;
  pid: number | null;
  before: WindowLook;
  after: WindowLook | null;
  sameData: boolean;
}): { verdict: Verdict; outcome: string } {
  const { inPlace, pid, before, after, sameData } = update;
  if (!inPlace || pid === null || after === null)
    return { verdict: "failed", outcome: "not updated in place" };
  const untold = (why: string) =>
    ({ verdict: "inconclusive", outcome: `updated in place, but ${why}` }) as const;
  if (before.windows === null || after.windows === null)
    return untold("the windows on screen couldn't be listed");
  if (!before.shown) return untold("the previous version had no window open before it");
  if (!after.shown)
    return {
      verdict: "failed",
      outcome: `updated in place, but process ${pid} showed no window within ${WINDOW_MS / 1000} s; on screen: ${seenWindows(after.windows, pid)}`,
    };
  if (!sameData) return untold("into another data folder than the previous version's");
  return { verdict: "passed", outcome: "updated in place" };
}

/** How the app was without its window: whether it had its Dock icon, null when that wasn't said. */
export type Closed = { dock: boolean | null };

/**
 * The answer where the window was closed before the restart, `before` being null when it couldn't be:
 * the new version runs in the same data folder without a window, its Dock icon as it was. It says
 * nothing where the check couldn't close the window or read one of these. A window that opened or a
 * Dock icon that changed is a `warning`: it keeps nobody on an old version, as a failed update does.
 */
export function closedVerdict(update: {
  inPlace: boolean;
  pid: number | null;
  before: Closed | null;
  after: (Closed & { look: WindowLook }) | null;
  sameData: boolean;
}): { verdict: Verdict; outcome: string; warning?: true } {
  const { inPlace, pid, before, after, sameData } = update;
  if (!inPlace || pid === null || after === null)
    return { verdict: "failed", outcome: "not updated in place" };
  const updated = "updated in place with its window closed";
  const untold = (why: string) =>
    ({ verdict: "inconclusive", outcome: `updated in place, but ${why}` }) as const;
  if (before === null) return untold("the previous version's window couldn't be closed before it");
  if (!sameData) return untold("into another data folder than the previous version's");
  if (after.look.shown)
    return {
      verdict: "failed",
      warning: true,
      outcome: `${updated}, but process ${pid} opened one after ${after.look.ms} ms; on screen: ${seenWindows(after.look.windows ?? [], pid)}`,
    };
  if (after.look.windows === null) return untold("the windows on screen couldn't be listed");
  if (before.dock === null || after.dock === null) return untold("its Dock icon couldn't be read");
  if (before.dock !== after.dock)
    return {
      verdict: "failed",
      warning: true,
      outcome: `${updated}, but process ${pid} ${after.dock ? "has a Dock icon the previous version didn't have" : "has no Dock icon, and the previous version had one"}`,
    };
  return { verdict: "passed", outcome: `${updated}, and it stayed closed` };
}

/** What an image's result.json says, as far as the summary needs it. */
export interface ImageResult {
  verdict?: Verdict;
  /** A failure that leaves the run as it is (`closedVerdict`). */
  warning?: boolean;
  outcome?: string;
  error?: string;
  system?: string;
  offeredVersion?: string;
  installedVersion?: string;
  downloaded?: { install?: unknown };
}

export interface ImageSummary {
  verdict: Verdict;
  passed: boolean;
  /** Failed, but only a warning: the run's own verdict leaves it out. */
  warning: boolean;
  outcome: string;
  system: string | null;
  offered: string | null;
  installed: string | null;
  install: unknown;
}

export interface Summary {
  previous: string;
  candidate: string;
  verdict: Verdict;
  passed: boolean;
  images: Record<string, ImageSummary>;
}

/** One image's line in the summary. A missing or unreadable result is a failure. */
export function summarizeImage(result: ImageResult | null): ImageSummary {
  const verdict: Verdict =
    result?.verdict === "passed" || result?.verdict === "inconclusive" ? result.verdict : "failed";
  return {
    verdict,
    passed: verdict === "passed",
    warning: verdict === "failed" && result?.warning === true,
    outcome: result?.outcome ?? result?.error ?? "no result",
    system: /ProductVersion:\s*(\S+)/.exec(result?.system ?? "")?.[1] ?? null,
    offered: result?.offeredVersion ?? null,
    installed: result?.installedVersion ?? null,
    install: result?.downloaded?.install ?? {},
  };
}

/**
 * The run's answer: failed if any image failed, else inconclusive if any was, else passed. An
 * image that is only a warning doesn't count. The summary job exits non-zero only for failed.
 */
export function summarize(
  previous: string,
  candidate: string,
  results: Record<string, ImageResult | null>,
): Summary {
  const images = Object.fromEntries(
    Object.entries(results).map(([image, result]) => [image, summarizeImage(result)]),
  );
  const verdicts = Object.values(images)
    .filter((each) => !each.warning)
    .map((each) => each.verdict);
  const verdict: Verdict =
    verdicts.length === 0 || verdicts.includes("failed")
      ? "failed"
      : verdicts.includes("inconclusive")
        ? "inconclusive"
        : "passed";
  return { previous, candidate, verdict, passed: verdict === "passed", images };
}

/** The end of a result's name where the window was closed before the restart. */
const CLOSED = "-window-closed";

/** A result's name in words, with what became of the window before the restart. */
const caseWords = (name: string) =>
  name.endsWith(CLOSED)
    ? `${name.slice(0, -CLOSED.length)}, window closed before the restart`
    : `${name}, window open`;

/** The step summary: the run's answer, then one line per image and case. */
export function summaryMarkdown(summary: Summary): string {
  const word = { passed: "passed", failed: "FAILED", inconclusive: "inconclusive" }[
    summary.verdict
  ];
  return [
    `Real update ${summary.previous} to ${summary.candidate}: ${word}`,
    "",
    ...Object.entries(summary.images).map(
      ([image, each]) =>
        `- ${caseWords(image)} (${each.system ?? "unknown macOS"}): ${each.verdict}${each.warning ? " (a warning)" : ""}, ${each.outcome}`,
    ),
    "",
  ].join("\n");
}
