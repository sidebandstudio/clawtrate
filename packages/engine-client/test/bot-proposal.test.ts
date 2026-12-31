// A new bot a bot suggested, in the app: its card as the client folds it from a real engine in this
// process, and New bot's Create made from it.
import { BOT_PROPOSAL_ANSWERED, botMainConversation, DEFAULT_MODEL } from "@clawtrate/core";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openRecord } from "../../engine/src/record.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const JOB = "Plans the week around what is on it.";

/** The card in the chat, as the app holds it. */
const cardIn = (me: Peer, key: string) => {
  const item = me.client.state.transcripts[key]?.items.find(
    (each) => each.engineLine?.kind === "bot-proposed",
  );
  return item?.engineLine?.kind === "bot-proposed"
    ? { messageId: item.messageId!, line: item.engineLine }
    : undefined;
};

/** Ada suggests Maple in her main chat, which read a calendar before the engine started again. */
async function suggested() {
  const first = await engine([]);
  const maker = await peer(first.address);
  const ada = await bot(maker, "Ada", undefined, "full");
  const { key } = botMainConversation(ada, maker.client.state.tasksByBot[ada] ?? []);
  maker.client.disconnect();
  await first.close();
  const record = openRecord(join(first.home, "record.sqlite"));
  expect(record.countCalendarRead("one", ada, key)).toBe(true);
  record.close();
  const { address } = await engine(
    [[{ type: "tool", id: "make", tool: "make_bot", input: { name: "Maple", job: JOB } }]],
    { home: first.home },
  );
  const me = await peer(address);
  await connected(me.client);
  await me.apply({ type: "openSession", key });
  const text = "Make me a bot that plans my week";
  await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  const card = await until(me.client, () => cardIn(me, key));
  const names = () => me.client.state.bots.map(({ name }) => name);
  const create = (name: string) =>
    me.apply({
      type: "createBot",
      ...{ name, avatar: null, account: "codex:codex", provider: "codex", model: DEFAULT_MODEL },
      ...{ effort: null, job: "Plans my week." },
      proposal: { messageId: card.messageId, proposalId: card.line.proposalId },
      stamp: stamp(me.client),
    });
  return { home: first.home, address, me, ada, key, card, names, create };
}

describe("a new bot a bot suggested, in the app", () => {
  it("#5686: it is a card with the name and the job, and no bot is there", async () => {
    const { ada, card, names } = await suggested();
    expect(card.line).toEqual({
      ...{ kind: "bot-proposed", botId: ada, proposalId: card.line.proposalId },
      ...{ name: "Maple", job: JOB, receipt: null },
    });
    expect(names()).toEqual(["Ada"]);
  });

  it("#5686: once a bot is made from it the card names that bot, on every device, and it makes no second one", async () => {
    const { address, me, key, names, create } = await suggested();
    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    await until(other.client, () => cardIn(other, key));
    const { botId } = await create("Willow");
    const made = await until(me.client, (state) => state.bots.find((each) => each.id === botId));
    expect(made.createdAt).toEqual(expect.any(Number));
    const receipt = { botId, name: "Willow", createdAt: made.createdAt };
    for (const each of [me, other]) {
      await until(each.client, () => cardIn(each, key)?.line.receipt);
      expect(cardIn(each, key)?.line.receipt).toEqual(receipt);
    }
    await expect(create("Fern")).rejects.toThrow(BOT_PROPOSAL_ANSWERED);
    expect(names()).toEqual(["Ada", "Willow"]);
    // Opened anew, the card has it from the engine's record.
    const again = await peer(address);
    await again.apply({ type: "openSession", key });
    await until(again.client, () => cardIn(again, key));
    expect(cardIn(again, key)?.line.receipt).toEqual(receipt);
  });

  it("#5686: a bot whose folder couldn't be made gives the card back, to be used again", async () => {
    const { home, me, key, card, create } = await suggested();
    const root = join(home, "bots");
    chmodSync(root, 0o500);
    await create("Willow").catch(() => {});
    chmodSync(root, 0o700);
    await until(me.client, () => cardIn(me, key)?.line.receipt === null || undefined);
    expect(cardIn(me, key)).toEqual(card);
    const { botId } = await create("Fern");
    await until(me.client, () => cardIn(me, key)?.line.receipt);
    expect(cardIn(me, key)?.line.receipt).toEqual({
      botId,
      name: "Fern",
      createdAt: expect.any(Number),
    });
  });
});
