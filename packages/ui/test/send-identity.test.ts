// What the message field says before Send, against what each scripted agent was then given (#6723):
// a bot on another computer, files, and two people.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setUpRailWorld, storage } from "./rail-harness.ts";
import { ASKS, chat, LONG, world, type World } from "./send-identity.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

const TEXT = "And the pots";
const NOTE = ["beds.txt", "Bed 3 is dry.\n"] as const;
const COSTS = "GPT A · Fast, costs more";
/** To a Member, who isn't told where the bot works. */
const MAY_COST = "Fast, costs more if its computer has it";
const LATER = "Turn off from the next message";
const WORK = "Codex\u00a0·\u00a0Work";
/** The engine's own computer, by the name the test engine gives it. */
const HERE = "this computer";
const CONTINUES = "Your answer continues this run";
const NEXT = "From the next message:";

type Case = {
  name: string;
  /** The bot works on the other computer as the run begins. */
  there?: true;
  /** The chat is another person's, and the owner makes the change. */
  sams?: true;
  first?: typeof LONG;
  file?: true;
  /** What is changed once the run goes on; more than one, one after the other. */
  change?: ((at: World) => Promise<unknown>)[];
  line: string;
  got: { how: string; where: string; fast: boolean };
};
const toWork = (at: World) => at.bot({ subscription: at.work, fast: true });
const fast = (at: World) => at.bot({ fast: true });
const toMill = (at: World) => at.mill!.move(at.finch);
const back = (at: World) => at.mill!.back(at.finch, "codex");

const AGREE: Case[] = [
  {
    ...{ name: "here, nothing changed", line: "Runs on Codex" },
    got: { how: "told", where: "Codex", fast: false },
  },
  {
    // That computer has a sign-in of its own, whatever this one's is called.
    ...{ name: "on another computer, nothing changed", there: true },
    line: "Runs on Codex on Old mill",
    got: { how: "told", where: "mill", fast: false },
  },
  {
    ...{ name: "on another computer, Fast turned on", there: true, change: [fast] },
    line: `${COSTS}${LATER}Runs on Codex on Old mill`,
    got: { how: "run", where: "mill", fast: true },
  },
  {
    ...{ name: "here, its bot moved to another computer", change: [toMill] },
    line: "Runs on Codex on Old mill",
    got: { how: "run", where: "mill", fast: false },
  },
  {
    ...{ name: "here, its bot moved to another computer and back", change: [toMill, back] },
    line: "Runs on Codex",
    got: { how: "told", where: "Codex", fast: false },
  },
  {
    ...{ name: "here, a file with it, the bot changed", file: true, change: [toWork] },
    line: `${COSTS}${LATER}Runs on ${WORK}`,
    got: { how: "run", where: "Work", fast: true },
  },
  {
    ...{ name: "on another computer, a file with it, the bot changed", there: true, file: true },
    ...{ change: [fast], line: `${COSTS}${LATER}Runs on Codex on Old mill` },
    got: { how: "run", where: "mill", fast: true },
  },
  {
    ...{ name: "in Sam's chat, the owner changed the bot", sams: true, change: [toWork] },
    line: `${MAY_COST}${LATER}Runs on ${WORK}`,
    got: { how: "run", where: "Work", fast: true },
  },
  {
    ...{ name: "an answer in Sam's chat, the owner changed the bot", sams: true, first: ASKS },
    change: [toWork],
    line: `${CONTINUES}Runs on Codex${NEXT} ${MAY_COST}${LATER}Runs on ${WORK}`,
    got: { how: "answer", where: "Codex", fast: false },
  },
  {
    ...{ name: "an answer to a run on another computer, nothing changed", there: true },
    ...{ first: ASKS, line: `${CONTINUES}Runs on Codex on Old mill` },
    got: { how: "answer", where: "mill", fast: false },
  },
  {
    ...{ name: "an answer to a run on another computer, its bot moved here", there: true },
    ...{ first: ASKS, change: [(at) => at.mill!.back(at.finch, at.work)] },
    line: `${CONTINUES}Runs on Codex on Old mill${NEXT}Runs on ${WORK} on ${HERE}`,
    got: { how: "answer", where: "mill", fast: false },
  },
  {
    ...{ name: "an answer to a run here, its bot moved to another computer", first: ASKS },
    change: [toMill],
    line: `${CONTINUES}Runs on Codex on ${HERE}${NEXT}Runs on Codex on Old mill`,
    got: { how: "answer", where: "Codex", fast: false },
  },
];

it.each(AGREE)("#6723: $name: the field says what it goes on", async (each) => {
  const { there, sams, first = LONG, file, change = [] } = each;
  const moves = there || change.includes(toMill);
  const at = await world({ first, ...(moves && { mill: true }), ...(sams && { people: true }) });
  if (there) await toMill(at);
  const here = await chat(at, sams ? await at.person("Sam", "member") : at.owner);
  await here.begin();
  if (first === ASKS) await here.asked();
  at.quick();
  for (const make of change) await make(at);
  await here.write(TEXT);
  if (file) await here.attach(...NOTE);
  await here.settled(() => here.line() === each.line, `“${each.line}”, not “${here.line()}”`);
  await here.press();
  const files = file ? [[...NOTE]] : [];
  expect(await here.receipts(TEXT)).toEqual([{ ...each.got, model: "gpt-a", files }]);
  expect(here.line()).not.toContain(CONTINUES);
  expect(here.kept(TEXT)).toBe(1);
  expect(here.notices).toEqual([]);
});

it("#6723: Turn off in Sam's chat is for that chat: the owner's own stays fast, and so does the bot", async () => {
  const at = await world({ people: true });
  await at.bot({ fast: true });
  const mine = await chat(at, at.owner);
  const sams = await chat(at, await at.person("Sam", "member"));
  await sams.settled(() => sams.line().includes(MAY_COST), "Fast in Sam's");
  await sams.button("Turn off fast mode in this task from the next message");
  await sams.settled(() => !sams.line().includes("Fast"), "Fast to go");
  expect(mine.line()).toContain(COSTS);
  expect(at.owner.client.bot(at.finch)?.fast).toBe(true);
  at.quick();
  for (const [each, isFast] of [
    [sams, false],
    [mine, true],
  ] as const) {
    await each.write(TEXT);
    await each.press();
    const [got] = await each.receipts(TEXT);
    expect(got).toMatchObject({ how: "run", fast: isFast });
    at.got.length = 0;
  }
});
