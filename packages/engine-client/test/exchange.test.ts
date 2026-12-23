// The whole exchange between two bots (#4326), read through the client from a real engine whose
// scripted agents message each other, and the files it names, opened with their task not open here.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { fromBase64, type ExchangeRead } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { handedForSave } from "../src/commands/handed.ts";
import { bot, engine, peer, SECRET, stamp, until, type Peer } from "./engine.ts";

const PLAN = Buffer.from("Gate, then pier.\n");

type ReadPage = Extract<ExchangeRead, { status: "page" }>;

/**
 * Ada, whose one turn asks June twice and waits each time, and June, on a program of its own, who
 * hands over plan.txt with its first answer and prints the owner's secret in the second.
 */
async function exchanged() {
  const ask = (id: string, message: string) =>
    ({
      type: "tool",
      id,
      tool: "message_bot",
      input: { bot: "June", message, wait: true },
    }) as const;
  const ada = new ScriptedAgent({ turns: [[ask("one", "Where first?"), ask("two", "And then?")]] });
  const june = new ScriptedAgent({ turns: [] });
  let answers = 0;
  june.openSession = async (input = expect.fail("No folder.")) => {
    mkdirSync(input.cwd, { recursive: true });
    writeFileSync(join(input.cwd, "plan.txt"), PLAN);
    const first = answers++ === 0;
    return new ScriptedAgent({
      turns: [
        first
          ? [
              { type: "say", pieces: ["The gate."] },
              { type: "tool", id: "file", tool: "send_file", input: { path: "plan.txt" } },
            ]
          : [{ type: "say", pieces: [`The pier, with ${SECRET}.`] }],
      ],
    }).openSession(input);
  };
  const server = await engine([], {
    agents: new Map([
      ["codex", ada],
      ["claude", june],
    ]),
  });
  const me = await peer(server.address);
  const adaId = await bot(me, "Ada", undefined, "full");
  const { botId: juneId } = await me.apply({
    type: "createBot",
    name: "June",
    avatar: null,
    account: null,
    provider: "claude",
    model: "",
    effort: null,
    job: "Knows the harbour.",
    stamp: stamp(me.client),
  });
  await until(me.client, (state) => state.bots.some((each) => each.id === juneId));
  const { key } = await me.apply({
    type: "createTask",
    botId: adaId,
    text: "Ask June",
    label: null,
  });
  await me.apply({ type: "openSession", key });
  await until(
    me.client,
    (state) =>
      state.transcripts[key]?.runs
        .flatMap((run) => run.steps)
        .filter((step) => step.messaged?.replied).length === 2,
  );
  return { me, key, adaId, juneId, address: server.address, server };
}

const read = (me: Peer, key: string, botId: string, more = {}) =>
  me.apply({ type: "readExchange", key, botId, stamp: stamp(me.client), ...more });

describe("readExchange", () => {
  it("#4326: gives both bots' messages from the engine's record, a printed credential hidden, and opens and saves a file of the other bot's task", async () => {
    const { me, key, adaId, juneId } = await exchanged();
    const page = (await read(me, key, juneId)) as ReadPage;
    expect(page).toMatchObject({ status: "page", asked: 2, earlier: null });
    expect(page.messages.map((each) => each.botId)).toEqual([adaId, juneId, adaId, juneId]);
    const [first, gate, then, pier] = page.messages;
    expect([first!.text, gate!.text, then!.text]).toEqual([
      "Where first?",
      "The gate.",
      "And then?",
    ]);
    expect(pier!.text).toContain("The pier, with ");
    expect(pier!.text).not.toContain(SECRET);
    expect(gate!.files).toMatchObject([
      { name: "plan.txt", mimeType: "text/plain", sizeBytes: PLAN.length },
    ]);

    // One message and its reply, for the card about it.
    const card = (await read(me, key, juneId, { startedKey: then!.taskKey })) as ReadPage;
    expect(card).toEqual({ ...page, messages: [then, pier] });

    // June's task isn't open here.
    const taskKey = gate!.taskKey;
    expect(me.session.openTasks().has(taskKey)).toBe(false);
    const artifactId = gate!.files[0]!.artifactId!;
    const file = await me.apply({
      type: "readChatFile",
      key: taskKey,
      artifactId,
      stamp: stamp(me.client),
    });
    if (file.status !== "content") throw new Error(file.status);
    expect(Buffer.from(fromBase64(file.transfer.data)!)).toEqual(PLAN);
    const pieces: Uint8Array[] = [];
    for await (const piece of handedForSave(
      me.client,
      stamp(me.client),
      taskKey,
      artifactId,
    ).pieces())
      pieces.push(piece);
    expect(Buffer.concat(pieces)).toEqual(PLAN);
    // The card shows it in the task that asked, and it is read from June's all the same.
    const onCard = await me.apply({
      type: "readChatFile",
      key,
      artifactId,
      stamp: stamp(me.client),
    });
    if (onCard.status !== "content") throw new Error(onCard.status);
    expect(Buffer.from(fromBase64(onCard.transfer.data)!)).toEqual(PLAN);
    // Any other file of a task not open stays closed.
    await expect(
      me.apply({ type: "readChatFile", key: taskKey, artifactId: "f-0", stamp: stamp(me.client) }),
    ).rejects.toThrow("isn't open in this view");
  });

  it("#4326: pages back from the place an answer gave", async () => {
    const { key, juneId, address } = await exchanged();
    // Three at a time, so four are more than one page.
    const me = await peer(address, {
      rewrite: (frame) => {
        if (frame.kind === "task.exchange") Object.assign(frame.payload as object, { limit: 3 });
      },
    });
    await until(me.client, (state) => state.connection.status === "connected");
    await me.apply({ type: "openSession", key });
    const newest = (await read(me, key, juneId)) as ReadPage;
    expect(newest.messages).toHaveLength(3);
    const older = (await read(me, key, juneId, { before: newest.earlier })) as ReadPage;
    expect(older.messages.map((each) => each.text)).toEqual(["Where first?"]);
    expect(older).toMatchObject({ asked: 2, earlier: null });
  });

  it("#4444: says that older messages than the engine can place aren't given", async () => {
    const { me, key, juneId, server } = await exchanged();
    const all = (await read(me, key, juneId)) as ReadPage;
    expect(all).not.toHaveProperty("older");
    await server.close();
    // The first as an engine before migration 37 left it: with nothing that says which turn asked.
    const db = new DatabaseSync(join(server.home, "record.sqlite"));
    db.prepare("DELETE FROM handoffs WHERE task_id = ?").run(all.messages[0]!.taskKey);
    db.close();
    const again = await peer((await engine([], { home: server.home })).address);
    await until(again.client, (state) => state.connection.status === "connected");
    await again.apply({ type: "openSession", key });
    const messages = all.messages.slice(2);
    expect(await read(again, key, juneId)).toEqual({ ...all, asked: 1, messages, older: true });
  });

  it("#4326: a reply Ada waited for, once June's task is deleted, is said to be gone", async () => {
    const { me, key, juneId } = await exchanged();
    const before = (await read(me, key, juneId)) as ReadPage;
    const gone = before.messages[1]!.taskKey;
    await me.apply({ type: "deleteTask", key: gone, stamp: stamp(me.client) });
    const { messages } = (await read(me, key, juneId)) as ReadPage;
    expect(messages.map(({ text, replyGone }) => [text, replyGone])).toEqual([
      ["Where first?", true],
      ["And then?", undefined],
      [before.messages[3]!.text, undefined],
    ]);
  });

  it("#4326: an engine from before the read says it can't, another engine's stamp and a task not open are refused", async () => {
    const { key, juneId, address } = await exchanged();
    // The engine before it knows no such read, whatever it is called.
    const older = await peer(address, {
      rewrite: (frame) => {
        if (frame.kind === "task.exchange") frame.kind = "task.exchange.unknown";
      },
    });
    await until(older.client, (state) => state.connection.status === "connected");
    await expect(read(older, key, juneId)).rejects.toThrow("isn't open in this view");
    await older.apply({ type: "openSession", key });
    expect(await read(older, key, juneId)).toEqual({ status: "unsupported" });
    const elsewhere = { ...stamp(older.client), gatewayId: "0f0e0d0c-0b0a-4908-8706-050403020100" };
    await expect(read(older, key, juneId, { stamp: elsewhere })).rejects.toThrow();
  });
});
