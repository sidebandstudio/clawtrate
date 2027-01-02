import {
  emptyActivity,
  initialState,
  LIVE_UPDATES_NOT_STARTED,
  type BotHome,
  type ClawtrateState,
  type ConnectionStatus,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { rowTime, stampTime } from "../src/format.ts";
import { reloadCommand } from "../src/Shell.tsx";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DETAIL_SHOWN_CHARS,
  detailText,
  refreshNoteShown,
  refreshNoteWords,
  StatusStrip,
  stripFor,
  taskInSync,
} from "../src/StatusStrip.tsx";
import { waitStage } from "../src/OtherComputer.tsx";

function state(
  status: ConnectionStatus,
  discovery: ClawtrateState["discovery"]["status"] = "ready",
): ClawtrateState {
  return {
    ...initialState,
    connection: { ...initialState.connection, status, gatewayUrl: "ws://127.0.0.1:19001" },
    discovery: { status: discovery, error: null, detail: null, partial: false, tasksRead: null },
  };
}

const failed: Transcript = {
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: "agent:otto:a",
  status: "error",
  items: [{ id: "1", role: "user", timestamp: 1, blocks: [], model: null }],
  error: "timed out",
  hasMore: false,
  live: null,
  loadedAt: 100,
};

const KEY = "agent:otto:a";

/** A state with the open task's transcript, connected at `connectedAt`. */
function withTask(base: ClawtrateState, transcript: Transcript, connectedAt = 500): ClawtrateState {
  return {
    ...base,
    connection: { ...base.connection, connectedAt },
    transcripts: { [KEY]: transcript },
  };
}

describe("the status strip (visual-language.md, section 11)", () => {
  it("counts down while reconnecting, for reconnecting and connecting alike", () => {
    for (const status of ["reconnecting", "connecting"] as const) {
      expect(stripFor(state(status), "dropped", null)).toMatchObject({
        tone: "busy",
        countdown: true,
        action: "retry",
      });
    }
  });

  describe("on the engine, while it is away", () => {
    const engine = (
      status: ConnectionStatus,
      change: Partial<ClawtrateState["connection"]> = {},
    ): ClawtrateState => {
      const base = state(status);
      return {
        ...base,
        connection: {
          ...base.connection,
          engine: true,
          computer: "homelab",
          otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
          ...change,
        },
      };
    };

    it("is a calm wait with its bot at work: connecting, then still connecting, with no countdown", () => {
      for (const status of ["reconnecting", "connecting"] as const) {
        expect(stripFor(engine(status), "dropped", null, "opening")).toEqual({
          tone: "busy",
          text: "Connecting to homelab…",
          more: null,
          action: "retry",
          countdown: false,
          scene: true,
        });
        expect(stripFor(engine(status), "dropped", null, "slow")?.text).toBe(
          "Still connecting to homelab…",
        );
      }
      // This Mac's own engine says its name the same way.
      const here = state("reconnecting");
      const mac = {
        ...here,
        connection: { ...here.connection, engine: true as const, computer: "this Mac" },
      };
      expect(stripFor(mac, "dropped", null, "opening")?.text).toBe("Connecting to this Mac…");
    });

    it("over a machine's kept view: the wait while it is away, nothing once it is connected", () => {
      const saved = { at: 1, tasks: [], url: null };
      expect(stripFor(engine("reconnecting", { saved }), "none", null, "slow")).toMatchObject({
        text: "Still connecting to homelab…",
        scene: true,
      });
      const gaveUp = { since: 1, failed: 3, gaveUp: { why: "unreachable" as const } };
      expect(
        stripFor(engine("disconnected", { saved, wait: gaveUp }), "none", null, "unreached"),
      ).toMatchObject({ text: "Can't reach homelab", action: "tryAgain" });
      expect(stripFor(engine("connected", { saved }), "dropped", null, "opening")).toBeNull();
    });

    it("this Mac's own engine away past the limit: it stopped responding, and Restart engine", () => {
      const here = state("reconnecting");
      const mac = {
        ...here,
        connection: { ...here.connection, engine: true as const, computer: "this Mac" },
      };
      expect(stripFor(mac, "dropped", null, "unreached")).toEqual({
        tone: "danger",
        text: "Clawtrate's engine stopped responding",
        short: "Engine stopped responding",
        more: null,
        action: "restart",
        countdown: false,
      });
    });

    it("#8836: a full disk is said at once, with what helps and Try again, and names this computer only beside others", () => {
      const here = state("reconnecting");
      const home = (name: string, current: boolean): BotHome => ({
        ...{ id: name, name, kind: "here", current, connected: false },
        ...{ gatewayId: name, bots: [], tasksByBot: {} },
      });
      const said = (botHomes?: BotHome[], status = here.connection.status) => {
        const connection = {
          ...{ ...here.connection, status, engine: true as const },
          ...{ computer: "this Mac", diskFull: true as const },
        };
        return stripFor(
          { ...here, ...(botHomes && { botHomes }), connection },
          ...(["dropped", null, waitStage(connection, 0)] as const),
        );
      };
      const strip = {
        tone: "danger",
        text: "The disk is full",
        more: "Make some room and your bots come back by themselves.",
        action: "tryAgain",
        countdown: false,
        whole: true,
      };
      expect(said()).toEqual(strip);
      expect(said([home("This Mac", true)])).toEqual(strip);
      const studio: BotHome = { ...home("Studio", false), kind: "code" };
      expect(said([home("This Mac", true), studio])).toEqual({
        ...strip,
        text: "The disk is full on this Mac",
      });
      // A name the person gave this one.
      const called = { ...home("This Old Mac", true), called: "This Old Mac" };
      expect(said([called, studio])?.text).toBe("The disk is full on This Old Mac");
      // Back: nothing of it stays.
      expect(said([home("This Mac", true), studio], "connected")?.text).toBe("Connected");
    });

    it("says it can't reach the machine only once the host gave up, with what to check and Try again", () => {
      const gaveUp = { since: 1, failed: 3, gaveUp: { why: "unreachable" as const } };
      for (const status of ["reconnecting", "disconnected"] as const) {
        expect(stripFor(engine(status, { wait: gaveUp }), "dropped", null, "unreached")).toEqual({
          tone: "danger",
          text: "Can't reach homelab",
          more: "Check that homelab is awake with Clawtrate open, and online.",
          action: "tryAgain",
          countdown: false,
        });
      }
      const unknown = {
        ...gaveUp,
        gaveUp: { why: "host-unknown" as const },
      };
      expect(
        stripFor(engine("reconnecting", { wait: unknown }), "dropped", null, "unreached"),
      ).toMatchObject({
        text: "homelab is waiting for your OK",
        more: null,
        action: "computer",
      });
      // Back: the strip catches up as before, and the scene is gone.
      expect(stripFor(engine("connected"), "dropped", null, "opening")).toMatchObject({
        text: "Connected",
        more: "catching up",
      });
      expect(stripFor(engine("connected"), "dropped", null, "opening")?.scene).toBeUndefined();
    });
  });

  it("#4281: another computer in use that ended its session has no strip: never Can't reach, and nothing to retry", () => {
    const base = state("error");
    const ended = (name: string): ClawtrateState => ({
      ...base,
      connection: {
        ...base.connection,
        engine: true,
        computer: name,
        // As the host shows one that ended: no address.
        gatewayUrl: null,
        error: { code: "DEVICE_SESSION_ENDED", message: "Pair it again.", hint: null },
        otherComputer: { name, host: name, current: true, here: "this Mac" },
      },
    });
    for (const phase of ["dropped", "none"] as const)
      expect(stripFor(ended("homelab"), phase, null)).toBeNull();
    // Any other failure there says what stopped it, and tries again.
    const other = ended("homelab");
    expect(
      stripFor({ ...other, connection: { ...other.connection, error: null } }, "dropped", null),
    ).toMatchObject({ text: "Couldn't connect to homelab", action: "tryAgain" });
  });

  it("names the gateway it cannot reach", () => {
    expect(stripFor(state("error"), "dropped", null)).toMatchObject({
      tone: "danger",
      text: "Can't reach 127.0.0.1:19001",
    });
  });

  it("says catching up, then synced, only after a drop", () => {
    expect(stripFor(state("connected", "loading"), "dropped", null)?.more).toBe("catching up");
    expect(stripFor(state("connected"), "synced", null)?.text).toBe("Synced");
    expect(stripFor(state("connected", "loading"), "none", null)).toBeNull();
    expect(stripFor(state("connected"), "none", null)).toBeNull();
  });

  it("reports a task that failed to sync after a drop, and leaves other failures to the conversation", () => {
    expect(stripFor(withTask(state("connected"), failed), "dropped", KEY)).toMatchObject({
      text: "Couldn't sync this task",
      action: "reload",
    });
    expect(stripFor(withTask(state("connected"), failed), "none", KEY)).toBeNull();
  });

  it("waits for the open task to reload after a drop before it can say Synced", () => {
    const cached: Transcript = { ...failed, status: "ready", error: null, loadedAt: 100 };
    // Loaded before the latest connect: still catching up, though bots and tasks are back.
    expect(taskInSync(withTask(state("connected"), cached, 500), KEY)).toBe(false);
    expect(stripFor(withTask(state("connected"), cached, 500), "dropped", KEY)?.more).toBe(
      "catching up",
    );
    // Reloaded since then: in sync.
    expect(taskInSync(withTask(state("connected"), { ...cached, loadedAt: 600 }, 500), KEY)).toBe(
      true,
    );
    // A transcript still loading is not in sync either.
    const loading: Transcript = { ...cached, status: "loading", loadedAt: null };
    expect(taskInSync(withTask(state("connected"), loading, 500), KEY)).toBe(false);
    // With no task open, bots and tasks are all there is to sync.
    expect(taskInSync(state("connected"), null)).toBe(true);
  });

  it("reports a failed discovery while connected", () => {
    expect(stripFor(state("connected", "error"), "none", null)).toMatchObject({
      tone: "danger",
      action: "retry",
    });
  });

  it("#592: bots and tasks that couldn't be loaded: the gateway's words are behind the disclosure, never the headline", () => {
    const detail =
      "Could not load tasks: AgentDatabaseRegistryChangedError: Agent database registry ownership is changing during discovery";
    const failed = state("connected", "error");
    const strip = (error: string | null) =>
      stripFor({ ...failed, discovery: { ...failed.discovery, error, detail } }, "dropped", null);
    // The gateway gave no reason: only that they couldn't be loaded.
    expect(strip(null)).toMatchObject({
      text: "Couldn't load bots and tasks",
      more: null,
      detail,
      action: "retry",
    });
    // The gateway marked its answer as passing: it says so.
    expect(strip("The gateway wasn't ready.")).toMatchObject({
      more: "The gateway wasn't ready.",
      detail,
    });
  });

  it("#592: the gateway's message is a disclosure outside the live region, named for what it shows", () => {
    const strip = {
      tone: "danger" as const,
      text: "Couldn't load bots and tasks",
      more: null,
      detail: "Could not load tasks:\u0007 busy\n\n\n\nTry later",
      action: "retry" as const,
      countdown: false,
    };
    const render = (detailOpen: boolean) =>
      renderToStaticMarkup(
        createElement(StatusStrip, {
          strip,
          retryAt: null,
          onRetry: () => {},
          onReload: () => {},
          detailOpen,
        }),
      );
    const closed = render(false);
    // Named the same everywhere; its words show beside Retry, its chevron alone on a phone.
    expect(closed).toMatch(
      /<button type="button" class="button strip-detail-toggle" aria-label="Gateway&#x27;s message" aria-expanded="false" aria-controls="[^"]+"><span class="strip-long">Gateway&#x27;s message<\/span><svg[^>]*class="icon strip-short"/,
    );
    expect(closed).not.toContain("status-strip-detail");
    // The strip's own text, which its live region announces, holds none of the gateway's words.
    expect(closed).not.toContain("busy");
    const open = render(true);
    const id = /aria-controls="([^"]+)"/.exec(open)![1]!;
    expect(open).toContain('aria-expanded="true"');
    // The panel follows the strip, outside its live region, as text.
    const [inStrip, after] = open.split("</div><div");
    expect(inStrip).not.toContain("busy");
    expect(after).toContain(`id="${id}"`);
    expect(after).toContain('role="region" aria-label="Gateway&#x27;s message"');
    expect(after).toContain("<p>Could not load tasks: busy\n\nTry later</p>");
  });

  it("#592: a task whose live updates didn't start says so: in the strip after a drop, in the note otherwise", () => {
    const unsubscribed: Transcript = { ...failed, error: LIVE_UPDATES_NOT_STARTED };
    expect(stripFor(withTask(state("connected"), unsubscribed), "dropped", KEY)).toMatchObject({
      text: "Couldn't sync this task",
      more: LIVE_UPDATES_NOT_STARTED,
      action: "reload",
    });
    expect(refreshNoteWords(unsubscribed)).toBe(LIVE_UPDATES_NOT_STARTED);
    expect(refreshNoteShown(withTask(state("connected"), unsubscribed), "none", unsubscribed)).toBe(
      true,
    );
    // A reload that failed says that.
    expect(stripFor(withTask(state("connected"), failed), "dropped", KEY)?.more).toBeNull();
    expect(refreshNoteWords(failed)).toBe(
      "Couldn't refresh this conversation. Showing what was loaded before.",
    );
  });

  it("#592: after a drop, the open task's failed reload is the conversation's note when bots and tasks failed too", () => {
    const both = withTask(state("connected", "error"), failed);
    // The strip says bots and tasks couldn't be loaded; the note says the task's own failure.
    expect(stripFor(both, "dropped", KEY)?.text).toBe("Couldn't load bots and tasks");
    expect(refreshNoteShown(both, "dropped", failed)).toBe(true);
    // Bots and tasks fine: the strip says the task couldn't sync, and no note repeats it.
    expect(refreshNoteShown(withTask(state("connected"), failed), "dropped", failed)).toBe(false);
  });

  it("#592: the gateway's message is cleaned and bounded", () => {
    expect(detailText("  a\u0000b\tc  ")).toBe("a b c");
    const long = detailText("x".repeat(5_000));
    expect(long).toHaveLength(DETAIL_SHOWN_CHARS);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("times", () => {
  const now = new Date(2026, 10, 16, 17, 40).getTime();
  it("reads today, yesterday, the weekday and the date on a row", () => {
    expect(rowTime(new Date(2026, 10, 16, 17, 36).getTime(), now)).toMatch(/5:36\s?PM/);
    expect(rowTime(new Date(2026, 10, 15, 9, 2).getTime(), now)).toBe("Yesterday");
    expect(rowTime(new Date(2026, 10, 12, 9, 2).getTime(), now)).toMatch(/^\w{3}$/);
    expect(rowTime(new Date(2026, 10, 2, 9, 2).getTime(), now)).toMatch(/Nov\s2/);
  });

  it("stamps the transcript with the day and the time", () => {
    expect(stampTime(new Date(2026, 10, 16, 17, 36).getTime(), now)).toMatch(/^Today 5:36\s?PM$/);
    expect(stampTime(new Date(2026, 10, 15, 9, 2).getTime(), now)).toMatch(/^Yesterday 9:02\s?AM$/);
  });
});

describe("reloadCommand", () => {
  it("F-105: carries the transcript error on failed loads and refreshes, and omits it otherwise", () => {
    // Refresh that failed (items kept).
    expect(reloadCommand(KEY, failed)).toEqual({
      type: "reloadSession",
      key: KEY,
      failed: "timed out",
    });
    // Initial load that failed (no items).
    expect(reloadCommand(KEY, { ...failed, items: [] })).toEqual({
      type: "reloadSession",
      key: KEY,
      failed: "timed out",
    });
    // Refused open or reopen (no transcript yet).
    expect(reloadCommand(KEY, undefined)).toEqual({ type: "reloadSession", key: KEY });
    // Ready transcript carries no failure.
    expect(reloadCommand(KEY, { ...failed, status: "ready", error: null })).toEqual({
      type: "reloadSession",
      key: KEY,
    });
  });
});
