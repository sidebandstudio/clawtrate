// An open Memory, Knowledge or Skills page on one device follows what another device or a run
// changed: the shell carries a number for each bot (`filesRev`) and for the profile (`profileRev`).
import { gatewayStamp, type BridgeCommand, type MemoryItems } from "@clawtrate/core";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";
import { team } from "./team.ts";

const itemsOf = async (who: Peer, botId: string) =>
  ((await who.apply({ type: "listMemoryItems", botId })) as MemoryItems).items;

async function twoDevices(turns: Parameters<typeof engine>[0] = []) {
  // A paused run stays under way.
  const agent = { clock: { sleep: () => new Promise<void>(() => {}) } };
  const e = await engine(turns, { agent });
  const [mac, phone] = [await peer(e.address), await peer(e.address)];
  const botId = await bot(mac, "Pip");
  const other = await bot(mac, "Wren");
  await until(phone.client, ({ bots }) => bots.length === 2);
  const revs = () => ({
    files: phone.client.bot(botId)?.filesRev ?? 0,
    other: phone.client.bot(other)?.filesRev ?? 0,
    profile: phone.client.state.connection.profileRev ?? 0,
    instructions: phone.client.bot(botId)?.instructionsRev ?? 0,
  });
  /** What moved on the phone once the Mac did `work`. */
  const moved = async (work: () => Promise<unknown>) => {
    e.clock.advance(1_000);
    const before = revs();
    await work();
    // The answer to a later read comes after the shell of the change.
    await phone.apply({ type: "listMemoryItems", botId });
    const now = revs();
    return (Object.keys(now) as (keyof typeof now)[]).filter((key) => now[key] !== before[key]);
  };
  const at = () => gatewayStamp(mac.client.state.connection);
  return { ...e, mac, phone, botId, revs, moved, at };
}

it("#8482: the other device hears of each change of a bot's memory, given files, skills and instructions, and of no other bot", async () => {
  const { mac, botId, moved, at } = await twoDevices();
  const memory = { botId, scope: "bot" as const };
  const apply = (command: BridgeCommand) => () => mac.apply(command);
  expect(await moved(apply({ type: "listMemoryItems", botId }))).toEqual([]);
  expect(
    await moved(apply({ type: "addMemoryItem", ...memory, text: "Water at dawn.", stamp: at() })),
  ).toEqual(["files"]);
  const [added] = await itemsOf(mac, botId);
  const item = { botId, id: added!.id, revision: added!.revision!, entryId: added!.entryId! };
  let undo: { undo: string; text: string } | undefined;
  expect(
    await moved(async () => {
      undo = await mac.apply({ type: "removeMemoryItem", ...item, stamp: at() });
    }),
  ).toEqual(["files"]);
  expect(await moved(apply({ type: "putMemoryItemBack", botId, ...undo!, stamp: at() }))).toEqual([
    "files",
  ]);
  const file = { botId, name: "prices.md" };
  expect(
    await moved(apply({ type: "addBotReference", ...file, text: "Tea 3", stamp: at() })),
  ).toEqual(["files"]);
  expect(await moved(apply({ type: "removeBotReference", ...file, stamp: at() }))).toEqual([
    "files",
  ]);
  const skill = { name: "prune", description: "Cuts back.", text: "To the second bud." };
  expect(await moved(apply({ type: "addBotSkill", botId, ...skill, stamp: at() }))).toEqual([
    "files",
  ]);
  const job = { type: "setBotJob", botId, job: "Plans the beds.", stamp: at() } as const;
  expect(await moved(apply(job))).toContain("instructions");
  expect(
    await moved(
      apply({ type: "addMemoryItem", botId, scope: "personal", text: "Likes tea.", stamp: at() }),
    ),
  ).toEqual(["files", "profile"]);
});

it("#8482: what a run remembers is heard while the run goes on", async () => {
  const save = { text: "The well is deep.", scope: "bot" };
  const { mac, phone, botId, moved } = await twoDevices([
    [
      { type: "tool", id: "saved", tool: "remember", input: save },
      { type: "pause", ms: 600_000 },
    ],
  ]);
  expect(
    await moved(async () => {
      await mac.apply({ type: "createTask", botId, text: "Hi", label: null });
      await until(phone.client, () => phone.client.bot(botId)?.filesRev);
    }),
  ).toEqual(["files"]);
  expect(phone.client.state.tasksByBot[botId]!.some((task) => task.status === "running")).toBe(
    true,
  );
  expect((await itemsOf(phone, botId)).map(({ text }) => text)).toEqual([save.text]);
});

it("#8482: many changes at once are heard twice at most, the last of them too", async () => {
  const { mac, phone, botId, clock, revs, at } = await twoDevices();
  const before = revs().files;
  const names = Array.from({ length: 12 }, (_, n) => `Note ${n}.`);
  for (const text of names)
    await mac.apply({ type: "addMemoryItem", botId, scope: "bot", text, stamp: at() });
  await itemsOf(phone, botId);
  expect(revs().files).toBe(before + 1);
  clock.advance(1_000);
  await until(phone.client, () => revs().files === before + 2);
  clock.advance(5_000);
  expect((await itemsOf(phone, botId)).map(({ text }) => text)).toEqual(names);
  expect(revs().files).toBe(before + 2);
});

it("#8482: in a team only the owner hears that their profile changed", async () => {
  const { owner, sam, botId } = await team(true, "manager");
  const add = (scope: "personal" | "bot", text: string) =>
    owner.apply({ type: "addMemoryItem", botId, scope, text, stamp: stamp(owner.client) });
  await add("personal", "Likes tea.");
  await until(owner.client, ({ connection }) => connection.profileRev);
  await add("bot", "Water at dawn.");
  await until(sam.client, () => sam.client.bot(botId)?.filesRev);
  expect(sam.client.state.connection).not.toHaveProperty("profileRev");
});
