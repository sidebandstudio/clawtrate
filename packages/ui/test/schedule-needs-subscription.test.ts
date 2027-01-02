// A routine whose bot came back from another computer with no subscription chosen here is skipped each
// time: its row under Routines → Schedule says so, with the way to choose one.
import type { Bot, Routine } from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import type { RoutineActions } from "../src/routines/Actions.tsx";
import { ScheduleList } from "../src/routines/Schedule.tsx";
import { ownerOf } from "../src/routines/schedule.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { bridgeOf, bots, daily, NOW, stateOf } from "./schedule-harness.ts";

setUpRailWorld();

const back = bots.map((bot): Bot => ({ ...bot, needsSubscription: true }));
const skipped = daily({
  ...{ lastRunAt: NOW, lastStatus: "skipped", lastSkip: "no-subscription" },
  lastError: "Otto needs a subscription chosen here before it can work.",
});

/** What the row says under its line, and its button there. */
async function row(routine: Routine, { admin = true, from = back } = {}) {
  const state = { ...stateOf([routine]), bots: from };
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: bridgeOf(state),
        children: createElement(ScheduleList, {
          ...{ routines: [routine], bot: null, now: NOW, admin },
          ownerOf: (id: string) => ownerOf(from, id),
          actions: { pending: {}, notes: {}, runs: {} } as unknown as RoutineActions,
          ...{ onOpen: () => {}, onDetails: () => {}, onOpenTask: () => {}, onOpenBot: () => {} },
          ...{ onMenu: () => {}, announce: () => {} },
        }),
      }),
    );
  });
  const note = tree.root.findAll(
    ({ type, props }) =>
      typeof type === "string" && props["data-testid"] === "routine-needs-subscription",
  )[0];
  return { text: note && textOf(note), button: note?.findAll(({ type }) => type === "button")[0] };
}

describe("a routine of a bot with no subscription chosen here", () => {
  const WORDS = "Otto needs a subscription on your computer before it can work.";

  it("#9582: its row says what its bot needs, and the press opens what that bot runs on", async () => {
    const { text, button } = await row(skipped);
    expect(text).toBe(`${WORDS}Choose a subscription`);
    const opened: string[] = [];
    const stop = setBotSettingsOpener((botId) => opened.push(botId));
    await act(async () => (button!.props.onClick as () => void)());
    stop();
    expect(opened).toEqual(["otto"]);
    // Before its first run there too: none of them can begin.
    expect((await row(daily())).text).toContain(WORDS);
  });

  it("#9582: someone who can't change bots reads it without the button", async () => {
    expect(await row(skipped, { admin: false })).toEqual({ text: WORDS, button: undefined });
  });

  it("#9582: a one-time one it skipped says it too, and a paused one or one with a choice made doesn't", async () => {
    const off = { enabled: false, nextRunAt: null };
    expect((await row({ ...skipped, ...off })).text).toContain(WORDS);
    expect((await row(daily(off))).text).toBeUndefined();
    expect((await row(skipped, { from: bots })).text).toBeUndefined();
    // Held for its bot team's chat, or waiting for its bot's folder: that comes first.
    expect((await row({ ...skipped, ...off, pausedReason: "team" })).text).toBeUndefined();
  });
});
