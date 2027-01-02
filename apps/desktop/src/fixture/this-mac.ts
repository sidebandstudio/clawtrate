import type { ThisMacUpdate, ThisMacUpdates, UpdateComputer } from "@clawtrate/core";

/** What the update adds, in the plain words of a release's list. */
export const THIS_MAC_NOTES = [
  "Update this Mac's app and engine together from the chat",
  "Your draft and its selection are back after a restart",
  "Search finds a bot's files by their words",
  "Routines show when they ran last",
  "Long chats open faster",
  "Pictures a bot makes open full size",
];

const MB = 1_048_576;

/** The fixture's page: its address, and the count of presses its checks read. */
const page = globalThis as unknown as {
  location: { search: string; pathname: string; replace(url: string): void };
  clawtrateThisMacCalls?: number;
  clawtrateDownloadPageCalls?: number;
};

/**
 * A stand-in for the host's update of this Mac, at the step `thisMac=` names:
 * ready · blocked · downloading · waiting · waiting-other · engine-waiting · engine · engine-restarting ·
 * engine-long · asking · restarting · next-quit · confirming · done · done-engine-left ·
 * failed-check|download|engine|restart|after-restart · failed-engine-updated ·
 * failed-room (too little free space for it) · failed-by-hand (two restarts in a row, now the download page).
 * broken: an answer the panel can't draw.
 * `thisMacWork=1`: two bots at work; `=asks`: one of them waits for an answer.
 * `thisMacEngine=separate`: this Mac runs its own engine service, which updates first.
 * A press walks the host's steps, one every `thisMacPace` ms (900 by default), then "restarts": the
 * page opens again at `thisMac=done`, as the app would. `thisMacFail=download|engine`: that step fails
 * once, and Try again goes on. `thisMacOthers=1`: another computer has an update too.
 */
export function thisMacStandIn(
  params: URLSearchParams,
  from: string,
  version: string,
): { thisMac: ThisMacUpdates; computers: () => Promise<UpdateComputer[]> } | null {
  const at = params.get("thisMac");
  if (!at) return null;
  const pace = Number(params.get("thisMacPace") ?? 900);
  const separate = params.get("thisMacEngine") === "separate";
  const work = params.get("thisMacWork");
  const working: ThisMacUpdate["working"] =
    work === "1" || work === "asks"
      ? [
          { bot: "Otto", title: "Backup check", asks: false },
          { bot: "Pip", title: "Weekly errands", asks: work === "asks" },
        ]
      : [];
  const ready: NonNullable<ThisMacUpdate["ready"]> = {
    id: "fixture-this-mac",
    version,
    app: version,
    engine: separate ? version : null,
    downloaded: false,
    blocked: at === "blocked" ? "mac-translocated" : null,
  };
  const running = { app: from, engine: separate ? from : null };
  const failed = (where: "check" | "download" | "engine" | "restart" | "after-restart") => ({
    kind: "failed" as const,
    at: where,
    version,
    reason: {
      check: "unreachable",
      download: "unreachable",
      engine: "failed",
      restart: "old-version",
      "after-restart": "no-answer",
    }[where],
    engineUpdated: null,
    again: true,
  });
  const idle = { kind: "idle" } as const;
  const scenes: Record<string, Partial<ThisMacUpdate>> = {
    ready: {},
    blocked: {},
    downloading: { step: { kind: "downloading", version, received: 48 * MB, expected: 120 * MB } },
    waiting: { step: { kind: "waiting", for: "bots" } },
    "waiting-other": { step: { kind: "waiting", for: "other" } },
    "engine-waiting": { step: { kind: "waiting", for: "engine-bots" } },
    engine: { step: { kind: "engine", version, restarting: false, long: false } },
    "engine-restarting": { step: { kind: "engine", version, restarting: true, long: false } },
    "engine-long": { step: { kind: "engine", version, restarting: false, long: true } },
    asking: { step: { kind: "asking" } },
    restarting: { step: { kind: "restarting", version } },
    "next-quit": { step: { kind: "next-quit", version } },
    confirming: { step: { kind: "confirming", version }, running: { app: version, engine: null } },
    done: {
      ready: null,
      running: { app: version, engine: separate ? version : null },
      last: { kind: "done", from, version, engineLeft: false },
    },
    "done-engine-left": {
      ready: null,
      running: { app: version, engine: from },
      last: { kind: "done", from, version, engineLeft: true },
    },
    "failed-check": { last: failed("check") },
    "failed-download": { last: failed("download") },
    "failed-engine": { last: failed("engine") },
    "failed-restart": { last: failed("restart") },
    "failed-after-restart": { last: failed("after-restart") },
    "failed-engine-updated": {
      running: { app: from, engine: version },
      last: { ...failed("restart"), engineUpdated: version },
    },
    "failed-room": {
      last: {
        ...failed("restart"),
        reason: "no-room",
        room: { needed: 2_960_000_000, free: 1_870_000_000 },
      },
    },
    "failed-by-hand": { last: { ...failed("restart"), again: false, byHand: true } },
    broken: { step: undefined as never },
  };
  if (!Object.hasOwn(scenes, at)) return null;
  let update: ThisMacUpdate = {
    revision: 1,
    running,
    ready,
    working,
    step: idle,
    last: null,
    ...scenes[at],
  };
  let failOnce = params.get("thisMacFail");
  const listeners = new Set<(now: ThisMacUpdate) => void>();
  /** Presses that reached the host, for the checks: a second press must start nothing. */
  page.clawtrateThisMacCalls = 0;
  const publish = (patch: Partial<ThisMacUpdate>) => {
    update = { ...update, ...patch, revision: update.revision + 1 };
    for (const listener of listeners) listener(update);
  };
  const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  let busy = false;
  /** A wait for bots ends by itself after a while, or at once with "Update now". */
  let hurry: (() => void) | null = null;
  let stopped = false;
  const fail = (where: "download" | "engine") => {
    failOnce = null;
    busy = false;
    publish({ step: idle, last: failed(where) });
  };
  async function run() {
    if (separate) {
      publish({ step: { kind: "engine", version, restarting: false, long: false } });
      await later(pace);
      if (failOnce === "engine") return fail("engine");
      publish({ step: { kind: "engine", version, restarting: true, long: false } });
      await later(pace);
      publish({ running: { app: from, engine: version } });
    }
    const total = 120 * MB;
    for (const share of [0.08, 0.34, 0.62, 0.9, 1]) {
      publish({
        step: {
          kind: "downloading",
          version,
          received: Math.round(total * share),
          expected: total,
        },
      });
      await later(pace / 3);
    }
    if (failOnce === "download") return fail("download");
    publish({ ready: { ...ready, downloaded: true } });
    if (update.working.length) {
      publish({ step: { kind: "waiting", for: "bots" } });
      await Promise.race([later(pace * 3), new Promise<void>((done) => (hurry = done))]);
      hurry = null;
      if (stopped) {
        stopped = false;
        busy = false;
        return;
      }
      publish({ working: [] });
    }
    publish({ step: { kind: "restarting", version } });
    await later(pace);
    // The app opens again on the new version, in the same window.
    const next = new URLSearchParams(page.location.search);
    next.set("thisMac", "done");
    next.delete("thisMacWork");
    next.delete("thisMacFail");
    page.location.replace(`${page.location.pathname}?${next}`);
  }
  const reply = (outcome: "started" | "stopped" | "seen" | "changed" | "refused") => ({
    outcome,
    now: update,
  });
  const others: UpdateComputer[] =
    params.get("thisMacOthers") === "1"
      ? [
          {
            kind: "engine",
            thisMac: false,
            name: "Studio Mac",
            homeId: "fixture-studio",
            engineId: "fixture-studio-engine",
            engineStartId: null,
            running: from,
            engineVersion: from,
            lastSeen: null,
            offered: version,
            checkedAt: null,
            work: [],
            reason: null,
          },
        ]
      : [];
  return {
    thisMac: {
      get: async () => update,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async update(id, how) {
        page.clawtrateThisMacCalls = (page.clawtrateThisMacCalls ?? 0) + 1;
        if (!update.ready || id !== update.ready.id) return reply("changed");
        if (update.ready.blocked) return reply("refused");
        if (busy) {
          if (how?.now && hurry) hurry();
          return reply("started");
        }
        busy = true;
        publish({ last: null });
        void run();
        return reply("started");
      },
      async stop() {
        if (!hurry) return reply("refused");
        stopped = true;
        hurry();
        publish({ step: idle });
        return reply("stopped");
      },
      async seen() {
        if (update.last?.kind !== "failed" || !update.last.byHand) publish({ last: null });
        return reply("seen");
      },
      // The app opens its own page in the browser.
      async openDownloadPage() {
        page.clawtrateDownloadPageCalls = (page.clawtrateDownloadPageCalls ?? 0) + 1;
      },
    },
    computers: async () => others,
  };
}
