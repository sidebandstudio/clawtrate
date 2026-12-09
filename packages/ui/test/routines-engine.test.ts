// The Routines page on the engine: the same page and controls as on a gateway, one routine on and
// one paused; a chosen bot has no check-ins of its own above its routines there. Made-up routines.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Routine,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";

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

function draw(engine: boolean, chosen: string | null = null): string {
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canWrite: true,
      canAdmin: true,
      ...(engine ? { engine: true } : {}),
    },
    bots: [bot],
    routines: {
      ...initialState.routines,
      status: "loaded",
      schedulerOn: true,
      routines: [routine("r1", "Morning check", true), routine("r2", "Brought over", false)],
    },
  };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(RoutinesView, {
        state,
        info,
        nav: { ...ROUTINES_HOME, bot: chosen },
        onNav: () => {},
        onClose: () => {},
        onOpenTask: () => {},
        narrow: false,
        phone: false,
      }),
    }),
  );
}

/** Each routine row's name and its switch's state, in order. */
const rows = (html: string) =>
  [...html.matchAll(/role="switch" aria-checked="(true|false)"[^>]*aria-label="([^"]+)"/g)].map(
    ([, on, label]) => `${label}: ${on}`,
  );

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
});
