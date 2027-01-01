// How long a reply may run, in Settings › General (#7306): what becomes of a typed number whose save
// fails, on the page, after a later change and on another page.
import type { ClawtrateBridge, ClawtrateState } from "@clawtrate/core";
import { initialState } from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { TellInRail } from "../src/newest-change.ts";
import { GeneralPage } from "../src/settings/GeneralPage.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

/** The page at 50 minutes: each save waits for the test's answer. */
async function page(checked = true) {
  let state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      engine: true,
      status: "connected",
      gatewayId: "garden",
      ...(checked && { checksTurnLimit: true }),
    },
    turnLimitMinutes: 50,
  };
  const listeners = new Set<(next: ClawtrateState) => void>();
  const saves: { minutes: number; seen?: number; answer(): void; refuse(): void }[] = [];
  const bridge = {
    getState: () => state,
    subscribe: (listener: (next: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: ({ minutes, seen }: { minutes: number; seen?: number }) =>
      new Promise<void>((resolve, reject) =>
        saves.push({
          minutes,
          ...(seen !== undefined && { seen }),
          answer() {
            state = { ...state, turnLimitMinutes: minutes };
            for (const listener of listeners) listener(state);
            resolve();
          },
          refuse: () => reject(new Error("No room.")),
        }),
      ),
    // The page's list of deleted bots, which has none here.
    invoke: async () => ({ bots: [] }),
    info: { kind: "desktop", version: "0.0.0-test" },
  } as unknown as ClawtrateBridge;
  const told: { text: string; on?: string }[] = [];
  const said: string[] = [];
  const general = () =>
    createElement(GeneralPage, {
      ...{ announce: (text: string) => void said.push(text), aboutYou: null },
      onOpenAboutYou() {},
    });
  const drawn = (children: ReactNode) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(
        TellInRail.Provider,
        { value: (notice) => void told.push(notice) },
        children,
      ),
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(drawn(general()));
  });
  const field = () => tree.root.findAllByProps({ "data-testid": "turn-limit" })[0]!;
  const key = (pressed: string) =>
    act(async () =>
      (field().props.onKeyDown as (event: unknown) => void)({ key: pressed, preventDefault() {} }),
    );
  return {
    ...{ saves, told, said, key },
    value: () => field().props.value,
    error: () => tree.root.findAllByProps({ role: "alert" }).map(textOf).join(),
    elsewhere: (minutes: number) =>
      act(async () => {
        state = { ...state, turnLimitMinutes: minutes };
        for (const listener of listeners) listener(state);
      }),
    blur: () => act(async () => (field().props.onBlur as () => void)()),
    type: async (value: string, enter = true) => {
      await act(async () =>
        (field().props.onChange as (event: unknown) => void)({ target: { value } }),
      );
      if (enter) await key("Enter");
    },
    away: () => act(async () => tree.update(drawn(null))),
    back: () => act(async () => tree.update(drawn(general()))),
    answer: (how: () => void) => act(async () => how()),
  };
}

it("#7306: a number that isn't saved stays with why, and Escape puts the saved one back", async () => {
  const at = await page();
  await at.type("20");
  // While it is saved it shows, never the one before.
  expect(at.value()).toBe("20");
  await at.answer(at.saves[0]!.refuse);
  expect([at.value(), at.error()]).toEqual(["20", "No room."]);
  await at.key("Enter");
  expect(at.saves.map(({ minutes }) => minutes)).toEqual([20, 20]);
  await at.answer(at.saves[1]!.answer);
  expect([at.value(), at.error()]).toEqual(["20", ""]);
  expect(at.said).toEqual(["Replies stop after 20 minutes"]);

  await at.type("30");
  await at.answer(at.saves[2]!.refuse);
  await at.key("Escape");
  expect([at.value(), at.error()]).toEqual(["20", ""]);
  expect(at.told).toEqual([]);
});

it("#9484: a limit of one minute is read out as 1 minute", async () => {
  const at = await page();
  await at.type("1");
  await at.answer(at.saves[0]!.answer);
  expect(at.said).toEqual(["Replies stop after 1 minute"]);
});

it("#7306: submitting the same limit twice keeps the number and its refusal, with one save", async () => {
  const at = await page();
  await at.type("20");
  await at.type("20");
  expect(at.saves).toHaveLength(1);
  await at.answer(at.saves[0]!.refuse);
  expect([at.value(), at.error()]).toEqual(["20", "No room."]);
  await at.key("Enter");
  expect(at.saves.map(({ minutes }) => minutes)).toEqual([20, 20]);
  await at.answer(at.saves[1]!.answer);
  expect([at.value(), at.error()]).toEqual(["20", ""]);
});

it("#7306: only the newest of two changes says that it failed, and the saved number typed again is one", async () => {
  const at = await page();
  await at.type("20");
  await at.type("50");
  expect(at.saves.map(({ minutes }) => minutes)).toEqual([20, 50]);
  await at.answer(at.saves[0]!.refuse);
  expect([at.value(), at.error()]).toEqual(["50", ""]);
  await at.answer(at.saves[1]!.answer);
  expect([at.value(), at.error(), at.told.length]).toEqual(["50", "", 0]);
});

it("#7306: a change that fails once the person is on another page is told there, about its engine", async () => {
  const at = await page();
  await at.type("20");
  await at.away();
  await at.answer(at.saves[0]!.refuse);
  expect(at.told).toMatchObject([
    { text: "Couldn't change how long a reply may run. No room.", on: "garden" },
  ]);
  await at.back();
  expect([at.value(), at.error()]).toEqual(["50", ""]);
});

it("#7517: a pending save cannot hide a newer recorded reply limit from a second edit", async () => {
  const at = await page();
  await at.type("20");
  await at.type("10", false);
  await at.elsewhere(90);
  await at.blur();
  expect(at.value()).toBe("10");
  expect(at.error()).toContain("90 minutes");
  await at.blur();
  expect(at.saves.map(({ minutes }) => minutes)).toEqual([20]);
  await at.key("Enter");
  expect(at.saves[1]).toMatchObject({ minutes: 10, seen: 90 });
  await at.answer(at.saves[1]!.answer);
  expect(at.error()).toBe("");
});

it("#7517: clicking another Settings page saves an unchanged older engine's reply limit", async () => {
  const at = await page(false);
  await at.type("10", false);
  await at.blur();
  await at.away();
  expect(at.saves.map(({ minutes }) => minutes)).toEqual([10]);
  expect(at.saves[0]?.seen).toBeUndefined();
  await at.answer(at.saves[0]!.answer);
  await at.back();
  expect([at.value(), at.error()]).toEqual(["10", ""]);
});

it("#7517: a newer limit already seen on an older engine needs confirmation", async () => {
  const at = await page(false);
  await at.type("10", false);
  await at.elsewhere(90);
  await at.blur();
  expect(at.value()).toBe("10");
  expect(at.error()).toContain("90 minutes");
  await at.blur();
  expect(at.saves).toHaveLength(0);
  await at.key("Enter");
  expect(at.saves.map(({ minutes }) => minutes)).toEqual([10]);
  expect(at.saves[0]?.seen).toBeUndefined();
});
