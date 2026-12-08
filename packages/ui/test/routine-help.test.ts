// A failed routine run's Get help (#1761): resolves the bot from the run's own recorded session,
// never from the routine's current owner when the routine changed owner or the run gives no
// evidence.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type HelpSubject,
  type HostInfo,
  type Routine,
  type RoutineRun,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { HelpProvider } from "../src/GetHelp.tsx";
import { RunView } from "../src/routines/RoutinesView.tsx";

const seen: Array<HelpSubject | undefined> = [];

vi.mock("../src/GetHelp.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  GetHelpButton: ({ subject }: { subject?: HelpSubject }) => {
    seen.push(subject);
    return createElement("button", { type: "button", "data-testid": "get-help" }, "Get help");
  },
}));

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null };
const bridge = {
  info,
  getState: () => initialState,
  subscribe: () => () => {},
  send: async () => {},
  invoke: async () => undefined,
} as unknown as ClawtrateBridge;

const bot: Bot = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};

const routine: Routine = {
  id: "routine-backup",
  botId: "pip",
  name: "Nightly backup check",
  enabled: true,
  schedule: {
    kind: "cron",
    expr: "30 3 * * *",
    tz: "America/New_York",
    everyMs: null,
    at: null,
    name: null,
  },
  target: "isolated",
  payload: "agentTurn",
  canRecreate: true,
  text: "Check last night's backup.",
  textCut: false,
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: null,
  lastRunAt: 1_795_000_000_000,
  runningAt: null,
  lastStatus: "error",
  lastError: "The model didn't answer within 120 seconds.",
  deleteAfterRun: false,
  gated: false,
  updatedAt: 1_795_000_000_000,
};

const failedRun = (sessionKey: string | null): RoutineRun => ({
  jobId: routine.id,
  runId: "run-1",
  runAt: 1_795_000_000_000,
  status: "error",
  completion: "failed",
  error: "The model didn't answer within 120 seconds.",
  summary: null,
  durationMs: 2_000,
  model: "dev-1",
  provider: "acme",
  inputTokens: 100,
  outputTokens: 0,
  totalTokens: 100,
  sessionKey,
  manual: false,
});

function renderRun(sessionKey: string | null, over: Partial<Routine> = {}) {
  seen.length = 0;
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(HelpProvider, {
        open: () => {},
        children: createElement(RunView, {
          gateway: "gw-a",
          routine: { ...routine, ...over },
          run: failedRun(sessionKey),
          bot,
          mainKey: "agent:pip:main",
          onOpenTask: () => {},
        }),
      }),
    }),
  );
  return seen[0];
}

describe("#1761: failed routine run Get help resolves the bot from the run", () => {
  it("opens Help about the bot and run recorded in an older run's session, not the routine's current owner", () => {
    expect(renderRun("agent:otto:cron:routine-backup:run:1")).toEqual({
      botId: "otto",
      routine: "routine-backup",
      routineRun: { runAt: 1_795_000_000_000, runId: "run-1" },
    });
    expect(renderRun("agent:otto:main")).toEqual({
      botId: "otto",
      routine: "routine-backup",
      routineRun: { runAt: 1_795_000_000_000, runId: "run-1" },
    });
  });

  it("opens Help with no bot claimed when the run gives no bot evidence", () => {
    expect(renderRun(null)).toEqual({
      botId: null,
      routine: "routine-backup",
      routineRun: { runAt: 1_795_000_000_000, runId: "run-1" },
    });
    expect(renderRun("unscoped-session")).toEqual({
      botId: null,
      routine: "routine-backup",
      routineRun: { runAt: 1_795_000_000_000, runId: "run-1" },
    });
  });

  it("marks a command routine's run with no session as a command, while an older run with a session still names its bot", () => {
    expect(renderRun(null, { payload: "other", target: "other" })).toEqual({
      botId: null,
      routine: "routine-backup",
      routineRun: { runAt: 1_795_000_000_000, runId: "run-1" },
      command: true,
    });
    expect(
      renderRun("agent:otto:cron:routine-backup:run:1", { payload: "other", target: "other" }),
    ).toEqual({
      botId: "otto",
      routine: "routine-backup",
      routineRun: { runAt: 1_795_000_000_000, runId: "run-1" },
    });
  });
});
