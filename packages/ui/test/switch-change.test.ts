// A switch of a bot's settings whose answer was lost, or that was refused (#7303): its sentence goes
// once the record says something else. The real Ask before changes switch, whose saves the test ends.
import { createElement } from "react";
import { expect, it } from "vitest";
import { BotAskFirst } from "../src/bots/AskFirstSwitch.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
const LOST = "The engine didn't confirm it.";

async function shown(permissions: "ask" | "full") {
  let save = Promise.withResolvers<void>();
  const drawn = (now: "ask" | "full") =>
    createElement(BotAskFirst, {
      ...{ name: "Otto", agent: "claude", admin: true, changed: null, permissions: now },
      save: () => save.promise,
    });
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(drawn(permissions));
  });
  const one = (id: string) => tree.root.findAll((node) => node.props["data-testid"] === id)[0]!;
  return {
    line: () => textOf(one("bot-ask-first-line")),
    on: () => one("bot-ask-first-switch").props["aria-checked"],
    press: () =>
      act(async () => {
        save = Promise.withResolvers<void>();
        (one("bot-ask-first-switch").props.onClick as () => void)();
      }),
    fails: (why: string) => act(async () => save.reject(new Error(why))),
    record: (now: "ask" | "full") => act(() => tree.update(drawn(now))),
  };
}

it("#7303: a lost answer to Ask before changes is said until the record has the change", async () => {
  const at = await shown("full");
  const works = at.line();
  await at.press();
  await at.fails(LOST);
  expect([at.on(), at.line()]).toEqual([false, LOST]);
  await at.record("full");
  expect(at.line()).toBe(LOST);
  await at.record("ask");
  expect(at.on()).toBe(true);
  expect(at.line()).toContain("Otto asks you before");
  // Back as it was, by whoever: the sentence was about that press alone.
  await at.record("full");
  expect(at.line()).toBe(works);
});

it("#7303: a change the record had before its answer was lost says nothing of it", async () => {
  const at = await shown("full");
  await at.press();
  await at.record("ask");
  await at.fails(LOST);
  expect(at.on()).toBe(true);
  expect(at.line()).toContain("Otto asks you before");
});

it("#7303: a refusal stays until the next press", async () => {
  const at = await shown("full");
  const refusal = "Only the owner can change this.";
  await at.press();
  await at.fails(refusal);
  expect([at.on(), at.line()]).toEqual([false, refusal]);
  await at.press();
  expect(at.line()).not.toContain(refusal);
});
