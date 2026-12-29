// The word beside Send while a run goes on (#6772): "Now" only where the message joins that run, and
// "After" where it waits for its own. The real message field on a real engine, held against what each
// scripted agent was then given.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stamp } from "../../engine-client/test/engine.ts";
import { setUpRailWorld, storage } from "./rail-harness.ts";
import { ASKS, chat, world, type World } from "./send-identity.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

type Chat = Awaited<ReturnType<typeof chat>>;
type Change = (at: World, here: Chat) => Promise<unknown>;
const TEXT = "And the pots";
const NOTE = ["beds.txt", "Bed 3 is dry.\n"] as const;
const NOW = ["Now", "Tell it now"];
const AFTER = ["After", "Send when it's done"];
const AS_BEGUN = { where: "Codex", model: "gpt-a", fast: false };

const bot =
  (change: object): Change =>
  (at) =>
    at.bot(change);
/** The task's own choice, over its bot's. */
const task =
  (patch: object): Change =>
  (at, here) =>
    here.apply({
      ...{ type: "setTaskModel", stamp: stamp(at.owner.client), patch },
      task: { key: here.key, botId: at.finch, sessionId: here.key },
    } as never);

const shows = (here: Chat, what: string[]) =>
  here.settled(
    () => here.sends().join() === what.join(),
    `“${what.join()}”, not “${here.sends().join()}”`,
  );

it.each<[string, Change, object]>([
  ["the subscription", async (at) => at.bot({ subscription: at.work }), { where: "Work" }],
  ["the bot's computer", (at) => at.mill!.move(at.finch), { where: "mill" }],
  ["the bot's effort", bot({ effort: "high" }), {}],
  ["the bot's model", bot({ model: "gpt-b" }), { model: "gpt-b" }],
  ["the bot's Fast", bot({ fast: true }), { fast: true }],
  ["the task's own Fast", task({ fastMode: true }), { fast: true }],
])(
  "#6772: %s changed while a run goes on: the field says After, and the message runs once, on that",
  async (what, change, on) => {
    const at = await world({ mill: what === "the bot's computer" });
    const here = await chat(at, at.owner);
    await here.begin();
    await here.write(TEXT);
    await shows(here, NOW);
    at.quick();
    await change(at, here);
    await shows(here, AFTER);
    await here.press();
    await here.settled(() => here.turns().at(-1)?.status === "queued", "it to wait");
    // The run under way got nothing of it.
    expect(at.got.map(({ how, text }) => [how, text.includes(TEXT)])).toEqual([["run", false]]);
    expect(here.said.at(-1)).toBe("Sends when it's done");
    expect(await here.receipts(TEXT)).toEqual([{ how: "run", files: [], ...AS_BEGUN, ...on }]);
    expect(here.kept(TEXT)).toBe(1);
    expect(here.notices).toEqual([]);
  },
);

it("#6772: changed back before Send, the field says Now again, and the message joins the run", async () => {
  const at = await world();
  const here = await chat(at, at.owner);
  await here.begin();
  await here.write(TEXT);
  await at.bot({ subscription: at.work, model: "gpt-b", fast: true });
  await shows(here, AFTER);
  await at.bot({ subscription: "codex", model: "gpt-a", fast: false });
  await shows(here, NOW);
  await here.press();
  expect(await here.receipts(TEXT)).toEqual([{ how: "told", files: [], ...AS_BEGUN }]);
  expect(here.kept(TEXT)).toBe(1);
});

it("#6772: a message that waited before the change can still be told to the run it was sent for", async () => {
  const at = await world();
  const here = await chat(at, at.owner);
  await here.begin();
  await here.apply({
    ...{ type: "sendMessage", key: here.key, text: "The roses", mode: "queue", attachmentIds: [] },
  });
  await here.settled(() => here.offersNow(), "Tell it now");
  await here.write(TEXT);
  await at.bot({ fast: true });
  await shows(here, AFTER);
  expect(here.offersNow()).toBe(true);
  at.quick();
  await here.press();
  await here.settled(
    () => here.turns().filter((each) => each.status === "queued").length === 2,
    "both to wait",
  );
});

it("#6772: with a question open an answer goes on in the run that asked, whatever was changed", async () => {
  const at = await world({ first: ASKS });
  const here = await chat(at, at.owner);
  await here.begin();
  await here.asked();
  at.quick();
  await at.bot({ subscription: at.work, fast: true });
  await here.write(TEXT);
  await here.settled(() => here.line().includes("From the next message"), "the line");
  await shows(here, ["Answer", "Send answer"]);
  await here.press();
  expect(await here.receipts(TEXT)).toEqual([{ how: "answer", files: [], ...AS_BEGUN }]);
});

it.each([
  ["another computer", true, AFTER, "run"],
  ["the engine's own computer", false, NOW, "told"],
] as const)("#6772: a file for a run on %s", async (_, mill, says, how) => {
  const at = await world({ mill });
  if (mill) await at.mill!.move(at.finch);
  const here = await chat(at, at.owner);
  await here.begin();
  await here.write(TEXT);
  await shows(here, NOW);
  await here.attach(...NOTE);
  await shows(here, [...says]);
  at.quick();
  await here.press();
  const [got, ...more] = await here.receipts(TEXT);
  expect([got?.how, got?.files, more]).toEqual([how, [[...NOTE]], []]);
});
