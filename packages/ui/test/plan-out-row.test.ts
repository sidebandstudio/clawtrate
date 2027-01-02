// The row of a routine under Routines, skipped because its bot's plan was used up. With no chat its
// runs go to, only the row says so.
import type { Bot, Routine } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import type { RoutineActions } from "../src/routines/Actions.tsx";
import { ScheduleList } from "../src/routines/Schedule.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { bridgeOf, stateOf } from "./schedule-harness.ts";

setUpRailWorld();

const now = Date.UTC(2026, 11, 14, 15, 0);
const daily = {
  id: "backup",
  botId: "ada",
  name: "Nightly backup",
  enabled: true,
  schedule: { kind: "every", at: null, expr: null, tz: null, everyMs: 86_400_000 },
  runningAt: null,
  nextRunAt: now + 86_400_000,
  lastRunAt: now,
  lastStatus: "skipped",
  lastSkip: "plan-out",
  lastError: "Claude Code was used up.",
} as unknown as Routine;

async function line(routine: Routine) {
  const nothing = () => {};
  let tree!: Renderer;
  await act(async () => {
    const children = createElement(ScheduleList, {
      routines: [routine],
      bot: null,
      ownerOf: () => ({ id: "ada", name: "Ada" }) as Bot,
      now,
      admin: false,
      actions: { runs: {}, notes: {}, pending: {} } as unknown as RoutineActions,
      ...{ onOpen: nothing, onDetails: nothing, onOpenTask: nothing },
      ...{ onOpenBot: nothing, onMenu: nothing },
      announce: nothing,
    });
    tree = create(
      createElement(BridgeProvider, { bridge: bridgeOf(stateOf([routine])), children }),
    );
  });
  return textOf(tree.root.findAll((node) => node.props.className === "r-row-line")[0]!);
}

it("#5276: the row of a routine that never ran says its plan was used up", async () => {
  expect(await line(daily)).toMatch(/ · Skipped: Claude Code was used up$/u);
  const once = { ...daily, enabled: false, nextRunAt: null, schedule: { ...daily.schedule } };
  const at = { kind: "at" as const, at: new Date(now).toISOString(), everyMs: null };
  Object.assign(once.schedule, at);
  expect(await line(once)).toMatch(/ · Skipped: Claude Code was used up$/u);
  // Paused by the person, or run since, it says nothing of it.
  expect(await line({ ...daily, enabled: false })).not.toContain("Skipped");
  expect(await line({ ...daily, lastSkip: "busy" })).not.toContain("Skipped");
});
