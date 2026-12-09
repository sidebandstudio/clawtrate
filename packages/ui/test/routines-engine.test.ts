// The Routines page on the engine: the same page and controls as on a gateway, one routine on and
// one paused; a chosen bot has no check-ins of its own above its routines there. What the engine
// doesn't keep isn't drawn, and its own targets, outcomes and reasons are. Made-up routines.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type Routine,
  type RoutineRun,
  type Task,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Editor } from "../src/routines/Editor.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { runOutcome } from "../src/routines/schedule.ts";

// The server renderer can't draw a portal: draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

const bot = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const info: HostInfo = { kind: "desktop", version: "0.1.0", devGateway: null };
const routine = (id: string, name: string, enabled: boolean): Routine => ({
  id,
  botId: "otto",
  name,
  enabled,
  schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
  payload: "agentTurn",
  text: "Look at the garden beds.",
  textCut: false,
  canRecreate: true,
  target: "isolated",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: enabled ? Date.now() + 3_600_000 : null,
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
});
const run = (over: Partial<RoutineRun>): RoutineRun => ({
  jobId: "r1",
  runId: "run-1",
  runAt: Date.now() - 60_000,
  status: "ok",
  completion: null,
  error: null,
  summary: null,
  durationMs: null,
  model: null,
  provider: null,
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  sessionKey: null,
  manual: false,
  ...over,
});

/** The state on the engine, or a gateway's, with `routines` listed. */
function stateOf(
  engine: boolean,
  routines: Routine[],
  over: { connection?: Partial<ConnectionState>; tasks?: Task[] } = {},
): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canWrite: true,
      canAdmin: true,
      ...(engine ? { engine: true, scopes: ["owner"], computer: "this Mac" } : {}),
      ...over.connection,
    },
    bots: [bot],
    tasksByBot: over.tasks === undefined ? {} : { otto: over.tasks },
    routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines },
  };
}

function render(state: ClawtrateState, element: ReactElement): string {
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }));
}

const LISTED = [routine("r1", "Morning check", true), routine("r2", "Brought over", false)];

function view(state: ClawtrateState, nav: Partial<RoutinesNav> = {}): string {
  return render(
    state,
    createElement(RoutinesView, {
      state,
      info,
      nav: { ...ROUTINES_HOME, ...nav },
      onNav: () => {},
      onClose: () => {},
      onOpenTask: () => {},
      narrow: false,
      phone: false,
    }),
  );
}
const draw = (engine: boolean, chosen: string | null = null) =>
  view(stateOf(engine, LISTED), { bot: chosen });

const editor = (engine: boolean) => {
  // A dialog notes what had focus as it opens.
  vi.stubGlobal("document", { activeElement: null });
  onTestFinished(() => void vi.unstubAllGlobals());
  const state = stateOf(engine, LISTED);
  return render(
    state,
    createElement(Editor, {
      state,
      info,
      target: { mode: "new", botId: "otto" },
      onClose: () => {},
      onSaved: () => {},
    }),
  );
};

/** Each routine row's name and its switch's state, in order. */
const rows = (html: string) =>
  [...html.matchAll(/role="switch" aria-checked="(true|false)"[^>]*aria-label="([^"]+)"/g)].map(
    ([, on, label]) => `${label}: ${on}`,
  );

const options = (html: string, id: string) =>
  [...(html.match(new RegExp(`id="${id}"[^>]*>(.*?)</select>`))?.[1] ?? "").matchAll(
    /<option value="([^"]+)"[^>]*>([^<]+)</g,
  )].map(([, value, words]) => `${value}: ${words}`);

describe("the Routines page on the engine", () => {
  it("shows the list, its switches and New routine, as a gateway's does", () => {
    const engine = draw(true);
    const gateway = draw(false);
    expect(engine).toContain("New routine");
    expect(rows(engine)).toHaveLength(2);
    expect(rows(engine)).toEqual(rows(gateway));
    expect(engine.match(/data-testid="routine-row"/g)).toHaveLength(2);
  });

  it("leaves out a chosen bot's own check-ins on the engine only", () => {
    expect(draw(false, "otto")).toContain('data-testid="routines-check-ins"');
    expect(draw(true, "otto")).not.toContain('data-testid="routines-check-ins"');
  });

  it("offers the engine's two targets and no delivery in the editor; a gateway's is unchanged", () => {
    const engine = editor(true);
    expect(options(engine, "e-target")).toEqual([
      "isolated: A new task each run",
      "other: The same task every time",
    ]);
    expect(engine).not.toContain('id="e-results"');
    expect(engine).not.toContain('id="e-tz"');

    const gateway = editor(false);
    expect(gateway).not.toContain('id="e-target"');
    expect(gateway).toContain("A new conversation each time");
    expect(gateway).toContain('id="e-results"');
  });

  it("says a run that sent its message started, in no tone of its own", () => {
    expect(runOutcome(run({ status: "ok" }), true)).toEqual({ text: "Started", mark: null });
    expect(runOutcome(run({ status: "ok" }), false).text).toBe("Succeeded");
    const ran = { ...LISTED[0]!, lastRunAt: Date.now() - 60_000, lastStatus: "ok" as const };
    const label = (engine: boolean) =>
      view(stateOf(engine, [ran])).match(/aria-label="(Morning check[^"]*)"/)?.[1];
    expect(label(true)).toMatch(/started$/);
    expect(label(false)).toMatch(/succeeded$/);
  });

  it("shows a skipped or failed run's own reason under its outcome", () => {
    const reason = "Its last run has not finished.";
    const skipped = view(stateOf(true, LISTED), {
      routine: "r1",
      run: run({ status: "skipped", error: reason }),
    });
    expect(skipped).toContain("<strong>Skipped</strong>");
    expect(skipped).toContain(`<p data-testid="run-summary">${reason}</p>`);
    const failed = view(stateOf(true, LISTED), {
      routine: "r1",
      run: run({ status: "error", error: "That bot is not ready." }),
    });
    expect(failed).toContain("<strong>Failed</strong>");
    expect(failed).toContain("That bot is not ready.");
  });

  it("names a one-task routine's task, or says where it runs, never its id", () => {
    const one = (key?: string): Routine => ({
      ...LISTED[0]!,
      target: "other",
      ...(key === undefined ? {} : { sharedSessionKey: key }),
    });
    const task = { key: "task-7", botId: "otto", title: "Garden" } as unknown as Task;
    const page = (each: Routine) =>
      view(stateOf(true, [each], { tasks: [task] }), { routine: each.id });
    expect(page(one("task-7"))).toMatch(/data-testid="routine-task"[^>]*>Runs in “Garden”</);
    expect(page(one())).toContain("Runs in one task, made at its first run.");
    const gone = page(one("task-9"));
    expect(gone).toContain("Runs in one task.");
    expect(gone).not.toContain("task-9");
  });

  it("leaves out what the engine doesn't keep on a routine's page; a gateway's is unchanged", () => {
    const facts = (html: string) => [...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map(([, dt]) => dt);
    expect(facts(view(stateOf(true, LISTED), { routine: "r1" }))).toEqual([
      "Schedule",
      "Next run",
    ]);
    expect(facts(view(stateOf(false, LISTED), { routine: "r1" }))).toEqual([
      "Schedule",
      "Next run",
      "Runs in",
      "Results",
      "Triggers",
    ]);
  });

  it("says routines run only while the app is open, for an engine on this computer only", () => {
    const line = "Routines on this Mac run only while Clawtrate is open.";
    expect(draw(true)).toContain(line);
    const paired = stateOf(true, LISTED, { connection: { scopes: [], computer: "Ada's Mac" } });
    expect(view(paired)).not.toContain("only while Clawtrate is open");
    expect(draw(false)).not.toContain("only while Clawtrate is open");
  });
});
