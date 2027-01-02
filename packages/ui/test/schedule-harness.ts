// Routines → Schedule, drawn with made-up routines for a person in New York.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Routine,
  type WorkMachine,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import type { RoutineActions } from "../src/routines/Actions.tsx";
import { ScheduleList } from "../src/routines/Schedule.tsx";
import { ownerOf } from "../src/routines/schedule.ts";

/** The person's own zone, whichever the computer running this is in. */
export const livesInNewYork = () =>
  beforeEach(() => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        const options = real.call(this);
        return options.timeZone === own ? { ...options, timeZone: "America/New_York" } : options;
      });
    return () => spy.mockRestore();
  });

export const at = (iso: string) => Date.parse(iso);
/** Monday 16 November 2026, 8:45 AM in New York. */
export const NOW = at("2026-11-16T13:45:00Z");
export const bots = [
  { id: "otto", name: "Otto", role: "", status: "idle" },
  { id: "pip", name: "Pip", role: "", status: "idle" },
] as unknown as Bot[];
export const daily = (over: Partial<Routine> = {}): Routine => ({
  ...{ id: "r1", botId: "otto", name: "Daily report", enabled: true, text: "Write it." },
  schedule: {
    ...{ kind: "cron", expr: "15 8 * * *", tz: "America/New_York" },
    ...{ everyMs: null, at: null, name: null },
  },
  ...{ payload: "agentTurn", textCut: false, target: "isolated" },
  ...{ delivery: "none", deliveryChannel: null, nextRunAt: at("2026-11-17T13:15:00Z") },
  ...{ lastRunAt: null, lastStatus: null, lastError: null, runningAt: null },
  ...{ deleteAfterRun: false, gated: false, updatedAt: null },
  ...over,
});
export const inLondon = (over: Partial<Routine> = {}) =>
  daily({ schedule: { ...daily().schedule, tz: "Europe/London" }, ...over });

export const stateOf = (routines: Routine[]): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    ...{ status: "connected", canOperate: true, canManage: true, engine: true },
  } as ConnectionState,
  bots,
  routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines },
});
export const bridgeOf = (
  state: ClawtrateState,
  answer: (command: BridgeCommand) => unknown = () => new Promise(() => {}),
) =>
  ({
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => answer(command),
  }) as unknown as ClawtrateBridge;
export const html = (state: ClawtrateState, element: ReactElement) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, { bridge: bridgeOf(state), children: element }),
  );

export function list(
  routines: Routine[],
  now = NOW,
  actions: Partial<RoutineActions> = {},
  machines: WorkMachine[] = [],
  over: Partial<ClawtrateState> = {},
) {
  const state = stateOf(routines);
  const drawn = html(
    { ...state, ...over, connection: { ...state.connection, ...over.connection } },
    createElement(ScheduleList, {
      ...{ routines, machines, bot: null, now, admin: true },
      ownerOf: (id: string) => ownerOf(bots, id),
      actions: { pending: {}, notes: {}, runs: {}, ...actions } as unknown as RoutineActions,
      ...{ onOpen: () => {}, onDetails: () => {}, onOpenTask: () => {}, onOpenBot: () => {} },
      ...{ onMenu: () => {}, announce: () => {} },
    }),
  );
  return {
    /** What the page shows, without its tags. */
    text: drawn.replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " "),
    labels: [...drawn.matchAll(/aria-label="([^"]*)"/gu)].map(([, label]) =>
      label!.replaceAll("&#x27;", "'"),
    ),
    time: /<time[^>]*>(.*?)<\/time>/u.exec(drawn)![1]!.replace(/<[^>]+>/gu, ""),
  };
}
