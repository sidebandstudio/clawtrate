// A missed run's line in one window while another window decides about the same routine, on a real
// engine: what the press starts is what this window showed, once, in the chat its own record names.
import {
  fieldsOf,
  type BridgeCommand,
  type ClawtrateBridge,
  type Routine,
  type RoutineRun,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { useClawtrateState, BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { MissedRunLine } from "../src/EngineLine.tsx";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { act, bridgeFor, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const blue = "Count blue pots only.";
const green = "Count green pots only.";
const red = "Count red pots only.";

/** Two windows on one engine, and two routines of one name that each missed a run. */
async function windows() {
  const { address, clock, agent } = await engine([[{ type: "say", pieces: ["Counted."] }]]);
  const [here, there] = [await peer(address), await peer(address)];
  const botId = await bot(here);
  for (const each of [here, there])
    await until(each.client, (state) => state.routines.status === "loaded");
  const make = async (key: string) => {
    const made = await here.apply({
      type: "createRoutine",
      input: {
        ...{ botId, name: "Opening stock", text: blue, target: "isolated", delivery: "none" },
        schedule: {
          ...{ kind: "cron", expr: "30 0 * * *", tz: "UTC" },
          ...{ everyMs: null, at: null, name: null },
        },
      },
      key,
      stamp: stamp(here.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    return made.routine.id;
  };
  const id = await make("draft-1");
  const twin = await make("draft-2");
  // The clock starts at 00:16, so half past twelve is long past, and tomorrow's isn't due.
  clock.advance(6 * 3_600_000);
  const listed = (who = here, of = id) =>
    who.client.state.routines.routines.find((each) => each.id === of);
  for (const each of [here, there])
    await until(
      each.client,
      () => listed(each)?.lastSkip === "missed" && listed(each, twin)?.lastSkip === "missed",
    );
  const task = await until(here.client, (state) =>
    state.tasksByBot[botId]?.find((each) => each.routine?.id === id),
  );
  await here.apply({ type: "openSession", key: task.key });
  const line = await until(
    here.client,
    (state) =>
      state.transcripts[task.key]?.items.find((item) => item.missedRun?.routineId === id)
        ?.missedRun,
  );

  const opened: string[] = [];
  /** While set, the next press waits here on its way to the engine. */
  let hold: Promise<void> | null = null;
  const plain = bridgeFor(here);
  const bridge = {
    ...plain,
    invoke: async (command: BridgeCommand) => {
      if (command.type === "runRoutineNow") await hold;
      return plain.invoke(command as never);
    },
  } as ClawtrateBridge;
  const Line = () => {
    const { connection, transcripts } = useClawtrateState();
    const value = {
      ...{ connection, connected: true, taskKey: task.key, transcript: transcripts[task.key] },
      openTask: (_bot: string, key: string) => opened.push(key),
    } as unknown as CardEnv;
    return createElement(CardEnvContext.Provider, {
      value,
      children: createElement(MissedRunLine, { line, announce: () => {} }),
    });
  };
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Line) }));
  });
  const buttons = () => tree.root.findAll((node) => node.type === "button");
  const part = (testId: string) =>
    tree.root.findAll((node) => node.props["data-testid"] === testId)[0];
  const runs = async (of = id): Promise<RoutineRun[]> =>
    (await there.apply({ type: "readRoutineRuns", id: of, offset: 0 })).runs;
  return {
    ...{ id, twin, agent, there, opened, listed, runs },
    labels: () => buttons().map(textOf),
    said: (testId: string) => (part(testId) ? textOf(part(testId)!) : null),
    press: (label: string) =>
      act(async () => {
        const node = buttons().find((each) => textOf(each) === label)!;
        (node.props.onClick as (event: object) => void)({ detail: 1 });
      }),
    shows: (check: () => void) =>
      vi.waitFor(async () => {
        await act(async () => {});
        check();
      }),
    holdPress: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      hold = promise;
      return () => {
        hold = null;
        resolve();
      };
    },
    /** The other window saves another instruction. */
    async edit(text: string) {
      const original = fieldsOf((await there.apply({ type: "readRoutine", id })) as Routine);
      const saved = await there.apply({
        ...{ type: "updateRoutine", id, original, edit: { ...original, text } },
        ...{ expected: { ...original, updatedAt: null }, stamp: stamp(there.client) },
      } as Extract<BridgeCommand, { type: "updateRoutine" }>);
      expect(saved.status).toBe("saved");
    },
    /** The other window runs it, to its end. */
    async runThere() {
      const { listedOn } = there.client.state.routines;
      const ran = await there.apply({
        ...{ type: "runRoutineNow", id, listedOn, stamp: stamp(there.client) },
      });
      expect(ran.status).toBe("started");
      await until(there.client, () => listed(there)?.lastTurn === "done");
    },
  };
}

const ok = (runs: RoutineRun[]) => runs.filter((run) => run.status === "ok");

it("#6501: edits from another window, before and during a press, start nothing until seen, then exactly one run in the chat its record names", async () => {
  const page = await windows();
  await page.shows(() => expect(page.said("run-review-text")).toBe(blue));
  await page.edit(green);
  await page.shows(() => expect(page.labels()).toEqual(["Review"]));
  await page.press("Review");
  expect(page.said("run-review-text")).toBe(green);
  // The other window saves again while this press is on its way.
  const release = page.holdPress();
  await page.press("Run now");
  await page.edit(red);
  release();
  await page.shows(() => expect(page.labels()).toEqual(["Review"]));
  expect(page.said("run-note")).toBe("This routine changed, so the run didn't start.");
  expect(ok(await page.runs())).toEqual([]);
  await page.press("Review");
  expect(page.said("run-review-text")).toBe(red);
  await page.press("Run now");
  await page.shows(() => expect(page.labels()).toEqual(["Open chat"]));
  const [run, ...more] = ok(await page.runs());
  expect(more).toEqual([]);
  const chat = run?.sessionKey;
  if (!chat) throw new Error("The run names no chat.");
  await page.press("Open chat");
  expect(page.opened).toEqual([chat]);
  await page.there.apply({ type: "openSession", key: chat });
  const words = await until(page.there.client, (state) => {
    const items = state.transcripts[chat]?.items;
    return items?.length ? JSON.stringify(items) : null;
  });
  expect(words).toContain(red);
  expect(words).not.toContain(green);
  // The other routine of that name has only its own missed run.
  expect((await page.runs(page.twin)).map(({ status }) => status)).toEqual(["skipped"]);
});

it("#6501: a press on its way while another window runs the missed routine to its end starts no second run", async () => {
  const page = await windows();
  await page.shows(() => expect(page.labels()).toEqual(["Run now"]));
  const release = page.holdPress();
  await page.press("Run now");
  await page.runThere();
  release();
  await page.shows(() =>
    expect(page.said("run-note")).toBe("Couldn't start a run: the routine has changed since."),
  );
  await page.shows(() => expect(page.labels()).toEqual([]));
  expect(ok(await page.runs())).toHaveLength(1);
});

it("#6501: once another window has run a missed routine, its line here offers no second run", async () => {
  const page = await windows();
  await page.shows(() => expect(page.labels()).toEqual(["Run now"]));
  await page.runThere();
  await page.shows(() => expect(page.labels()).toEqual([]));
  expect(page.said("run-review")).toBeNull();
  expect(ok(await page.runs())).toHaveLength(1);
});
