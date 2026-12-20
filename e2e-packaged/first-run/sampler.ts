// The check's view of the system's own windows (#1316): a window list and a process list, taken
// together as one moment. A sample is whole or it fails: on a retry both lists are taken again
// together, never one paired with an older other, and a failed sample is never an empty one.
import { setTimeout as sleep } from "node:timers/promises";
import type { Element } from "./verdict.ts";

export type Window = {
  id: number;
  pid: number;
  owner: string | null;
  title: string | null;
  layer: number;
  bounds: { X: number; Y: number; Width: number; Height: number };
};
export type Installer = { name: string; pid: number };

/** A sample's two lists: the window server's windows as JSON, and `ps`'s `pid comm` lines. */
export type SampleCommands = {
  windows: () => Promise<string>;
  processes: () => Promise<string>;
};

/**
 * The pauses between tries of a walk's sample: four tries in all, over at least 14 s of pauses,
 * plus each try's own limits (10 s for the window list, 5 s for the process list, taken at once).
 */
export const OBSERVATION_PAUSES_MS = [2_000, 4_000, 8_000] as const;

/** Which list of a sample failed on its last try, and how: fixed words, public. */
export const OBSERVATION_FAILURES = [
  "window-list-timeout",
  "window-list-failed",
  "process-list-timeout",
  "process-list-failed",
] as const;
export type ObservationFailure = (typeof OBSERVATION_FAILURES)[number];

/** A sample that failed every try. Its message, with the commands' own errors, stays on the runner. */
export class ObservationError extends Error {
  readonly failure: ObservationFailure;
  constructor(failure: ObservationFailure, message: string) {
    super(message);
    this.failure = failure;
  }
}

/** A command `execFile` ended at its own time limit: it kills the child and says so. */
export function timedOut(error: unknown): boolean {
  return typeof error === "object" && error !== null && "killed" in error && error.killed === true;
}

export const installerName = /(?:install )?command line developer tools/i;
const permissionOwner = /^(?:UserNotificationCenter|CoreServicesUIAgent|Local Network Privacy)$/i;

/** What one whole sample saw. */
export type Seen = {
  /** The system windows a person would have to answer, as elements the walk refuses. */
  elements: Element[];
  windows: Window[];
  installerProcesses: Installer[];
  alerts: Window[];
};

export function createSampler(
  commands: SampleCommands,
  options: {
    pauses?: readonly number[];
    wait?: (ms: number) => Promise<unknown>;
    now?: () => number;
    /** The walk starts no retry at or beyond this deadline, even after a late wake. */
    until?: () => number;
  } = {},
) {
  const pauses = options.pauses ?? OBSERVATION_PAUSES_MS;
  const wait = options.wait ?? sleep;
  const now = options.now ?? (() => performance.now());
  const until = options.until ?? (() => Infinity);
  const installers = new Map<number, Installer>();
  let retries = 0;
  let failure: ObservationFailure | null = null;

  function read(windowJson: Window[], processLines: string, appPid: number | undefined): Seen {
    const processes = new Map<number, string>();
    for (const line of processLines.split("\n")) {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (match) processes.set(Number(match[1]), match[2]!.split("/").at(-1)!);
    }
    const installerProcesses = [...processes].flatMap(([pid, name]) =>
      installerName.test(name) ? [{ pid, name }] : [],
    );
    for (const process of installerProcesses) installers.set(process.pid, process);
    const windows = windowJson.map((window) => ({
      ...window,
      owner: window.owner ?? processes.get(window.pid) ?? null,
    }));
    const alerts: Window[] = [];
    const elements = windows.flatMap((window) => {
      if (window.pid === appPid || !window.owner) return [];
      const isInstaller = installers.has(window.pid) || installerName.test(window.owner);
      const isPermissionWindow =
        permissionOwner.test(window.owner) &&
        window.bounds.Width >= 180 &&
        window.bounds.Height >= 100;
      if (!isInstaller && !isPermissionWindow) return [];
      alerts.push(window);
      return [
        {
          role: "SystemPermissionWindow",
          text: isInstaller
            ? `macOS command line developer tools installer (${window.owner})`
            : `macOS permission window owned by ${window.owner}${window.title ? `: ${window.title}` : ""}`,
        },
      ];
    });
    return { elements, windows, installerProcesses, alerts };
  }

  /**
   * One whole sample. With `retry`, a failed one is taken again, both lists together, after each
   * pause; without it (the reads around a picture) the first failure stands, so a picture is never
   * judged by a moment the sampler could not see whole.
   */
  async function sample(appPid: number | undefined, { retry = true } = {}): Promise<Seen> {
    const steps = retry ? pauses : [];
    for (let tries = 1; ; tries += 1) {
      const [windows, processes] = await Promise.allSettled([
        Promise.resolve()
          .then(commands.windows)
          .then((text) => {
            const list: unknown = JSON.parse(text);
            if (!Array.isArray(list)) throw new Error("The window list was not a list.");
            return list;
          }),
        Promise.resolve().then(commands.processes),
      ]);
      if (windows.status === "fulfilled" && processes.status === "fulfilled") {
        return read(windows.value, processes.value, appPid);
      }
      const [list, reason] =
        windows.status === "rejected"
          ? (["window-list", windows.reason] as const)
          : (["process-list", (processes as PromiseRejectedResult).reason] as const);
      const lost: ObservationFailure = `${list}-${timedOut(reason) ? "timeout" : "failed"}`;
      const pause = steps[tries - 1];
      if (pause !== undefined && now() + pause < until()) {
        await wait(pause);
        if (now() < until()) {
          retries += 1;
          continue;
        }
      }
      if (retry) failure ??= lost;
      const said = [windows, processes].map((result) =>
        result.status === "rejected" ? String(result.reason) : "answered",
      );
      throw new ObservationError(
        lost,
        `A system sample failed ${tries} times (${lost}); last window list: ${said[0]}; last process list: ${said[1]}`,
      );
    }
  }

  return {
    sample,
    installers: () => installers,
    /** What the walk's samples had to try again, and the list lost, for the public result. */
    lists: () => ({ retries, failure }),
  };
}
