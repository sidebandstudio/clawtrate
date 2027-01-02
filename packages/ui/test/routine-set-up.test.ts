// A routine whose run found its bot's agent program missing: its page and that run's page have the
// Set up its chat's card has, while that is still what the bot needs.
import type { ClawtrateState, EngineAgentKind, RoutineRun } from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { setAgentsPageHandler } from "../src/setup/agents-page.ts";
import { setUpTarget } from "../src/setup/SetUpButton.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { bridgeOf, daily, NOW, stateOf } from "./schedule-harness.ts";

setUpRailWorld();

const routine = daily({ lastRunAt: NOW, lastStatus: "error" });
const run = {
  ...{ jobId: routine.id, runId: "run-1", runAt: NOW, status: "error", sessionKey: null },
  ...{ failure: "not-found", elsewhere: false, error: "spawn ENOENT", summary: null },
} as unknown as RoutineRun;

/** Otto runs on `agent`, which the engine last found `state`. */
const world = (agent: EngineAgentKind = "codex", state = "not-found", more = {}) => {
  const held = stateOf([routine]);
  return {
    ...held,
    accounts: {
      ...held.accounts,
      bindings: [{ botId: "otto", provider: agent, account: `${agent}:${agent}` }],
      accounts: [
        {
          ...{ id: `${agent}:${agent}`, provider: agent, subscription: agent },
          status: state === "ready" ? "ok" : state,
        },
      ],
    },
    engineAgents: [{ agent, state, ...more }],
  } as unknown as ClawtrateState;
};

/** The Set up buttons on the routine's page, or on `of`'s own. */
async function shown(state: ClawtrateState, of?: RoutineRun) {
  const bridge = bridgeOf(state, ({ type }) =>
    type === "readRoutineRuns" ? { runs: [run], nextOffset: null } : new Promise(() => {}),
  );
  let tree!: Renderer;
  await act(async () => {
    const children = createElement(RoutinesView, {
      ...{ state, owner: state.connection.gatewayId, onNav: () => {}, onClose: () => {} },
      nav: { ...ROUTINES_HOME, routine: routine.id, ...(of && { run: of }) },
      ...{ onOpenTask: () => {}, narrow: false, phone: false },
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    });
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  return tree.root.findAll((node) => node.type === "button" && textOf(node) === "Set up");
}

describe("a routine whose bot's agent program is missing", () => {
  it("#9592: its page and its failed run's page have Set up, which opens setup at that program", async () => {
    const opened: unknown[] = [];
    const stop = setAgentsPageHandler((agent) => void opened.push(agent));
    for (const of of [undefined, run]) {
      const buttons = await shown(world(), of);
      expect(buttons).toHaveLength(1);
      await act(async () => (buttons[0]!.props.onClick as () => void)());
    }
    stop();
    expect(opened).toEqual(["codex", "codex"]);
  });

  it("#9592: no Set up once the program is there, or for another failure, computer or person", async () => {
    expect(await shown(world("codex", "ready"))).toEqual([]);
    const now = world();
    expect(setUpTarget(now, "otto", run)).toBe("codex");
    expect(setUpTarget(now, "otto", { ...run, failure: "other" })).toBeNull();
    // On another computer, or an engine that doesn't say where.
    expect(setUpTarget(now, "otto", { ...run, elsewhere: true })).toBeNull();
    expect(setUpTarget(now, "otto", { failure: "not-found" })).toBeNull();
    const away = now.bots.map((bot) => ({ ...bot, worksOn: "studio" }));
    expect(setUpTarget({ ...now, bots: away }, "otto", run)).toBeNull();
    for (const more of [{ canManage: false }, { cantRunComputer: true }, { onlyReads: true }]) {
      const connection = { ...now.connection, ...more } as ClawtrateState["connection"];
      expect(setUpTarget({ ...now, connection }, "otto", run)).toBeNull();
    }
    // As on the chat's card: a program whose setup isn't started from here has none.
    expect(setUpTarget(world("opencode"), "otto", run)).toBeNull();
    expect(setUpTarget(world("kiro", "not-found", { signsInBy: "code" }), "otto", run)).toBe(
      "kiro",
    );
  });
});
