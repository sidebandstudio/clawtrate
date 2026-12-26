// A new bot's setup ask on the engine (F-627), through the phone's own asks (`createSetupAsks`)
// and its session on a real engine in this process: a setup the engine refused is sent again by
// the next press, once however often it is pressed, with the setup's words, then settles; an ask
// taken before the refusal sends nothing, the refused one follows the bot's listed main
// conversation, and another bot's ask stays its own. One that went and whose answer was lost
// through a reconnect is in the main task once and offers no Retry. One refused at the bot's weekly
// limit keeps the engine's words. An ask is kept by its engine's id and its bot's making: it stays
// through Disconnect and Reconnect, shows on no other engine, and a bot made again under its id
// gets none of it. A first message's words stay kept on the iPhone until the engine has them. The
// asks' pages are in new-bot.test.ts. Every name and text is invented.

import { reviewOf, type ClawtrateState, type Task } from "@clawtrate/core";
import { createEngineSession, RETRY_FIRST_MS, type EngineClient } from "@clawtrate/engine-client";
import { describe, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../../packages/engine-client/test/engine.ts";
import { MADE_SETUP_ASK } from "../../../packages/ui/src/bots/setup-ask.ts";
import { botListStamp } from "../../../packages/ui/src/stamp.ts";
import { createDrafts, DRAFTS_KEY } from "../src/drafts.ts";
import { newBotSetup } from "../src/presentation/new-bot.ts";
import { createSetupAsks } from "../src/setup-asks.ts";
import { memoryStorage } from "./fixtures/waits.ts";

const JOB = "Keeps my reading list.";

describe("F-627 on the engine: a new bot's setup ask", () => {
  it("a refused setup is sent again by the next press, once, and another bot's ask stays unasked", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Set up."] }]]);
    // The engine refuses the first message this phone sends: it names no task it has.
    let refuse = true;
    const me = await peer(address, {
      rewrite: (frame) => {
        if (frame.kind !== "message.send" || !refuse) return;
        refuse = false;
        (frame.payload as Record<string, unknown>).taskId = "no-such-task";
      },
    });
    const first = await bot(me, "Ada");
    const second = await bot(me, "Bea", "Sorts books.");
    const main = (botId: string) =>
      until(me.client, (state) => state.tasksByBot[botId]?.find((task) => task.isMain));
    const ada = await main(first);
    const bea = await main(second);
    const session = createEngineSession(me.client);
    // The ask is pressed from the bot's main chat, open on the phone.
    await session.apply({ type: "openSession", key: ada.key });
    const commands: string[] = [];
    const ids: unknown[] = [];
    const asks = createSetupAsks(
      me.client.store.get,
      ((command) => {
        commands.push(command.type);
        if (command.type === "sendSetupMessage") ids.push(command.id);
        return session.apply(command);
      }) as Parameters<typeof createSetupAsks>[1],
      vi.fn(),
    );
    const at = stamp(me.client);
    asks.created(first, newBotSetup(first, JOB, at, true, true));
    const offered = asks.forTask(ada, me.client.state)!;
    expect(offered.state).toBe("send");
    const persons = () =>
      me.client.record(ada.key)?.messages.filter((message) => message.role === "person") ?? [];
    const sends = () =>
      me.sockets.flatMap((socket) => socket.sent).filter((f) => f.kind === "message.send");

    await Promise.all([offered.ask(), offered.ask()]);
    expect(commands).toEqual(["sendSetupMessage"]);
    expect(sends()).toHaveLength(1);
    // Refused: nothing of it is in the bot's main task.
    expect(persons()).toEqual([]);
    asks.reconcile();
    asks.created(second, newBotSetup(second, "Sorts books.", at, false, true));
    expect(asks.forTask(bea, me.client.state)?.state).toBe("unasked");
    // The ask taken before the refusal is stale: pressed again, it sends nothing.
    await offered.ask();
    expect(sends()).toHaveLength(1);
    // The bot's main conversation listed under another key, as when it is made again. A refused
    // setup was never sent, so it isn't bound to the first: it follows the listed main, as an
    // unsent one does (new-bot.test.ts), and the old key is offered nothing.
    const replacement: Task = { ...ada, key: "another-main", sessionId: "another-main" };
    const replaced = {
      ...me.client.state,
      tasksByBot: { ...me.client.state.tasksByBot, [first]: [replacement] },
    };
    expect(asks.forTask(replacement, replaced)?.state).toBe("unasked");
    expect(asks.forTask(ada, replaced)).toBeNull();

    const retry = asks.forTask(ada, me.client.state)!;
    expect(retry.state).toBe("unasked");
    await Promise.all([retry.ask(), retry.ask()]);
    expect(commands).toEqual(["sendSetupMessage", "sendSetupMessage"]);
    expect(sends()).toHaveLength(2);
    // The engine took it: the bot's main task holds the one message, and the ask settles.
    await until(me.client, () => persons().length === 1);
    await until(me.client, () => {
      asks.reconcile();
      return asks.forTask(ada, me.client.state) === null;
    });
    await retry.ask();
    expect(sends()).toHaveLength(2);
    // Both presses sent the setup's words; the engine keeps them as the message.
    expect(sends().map((frame) => (frame.payload as { text: string }).text)).toEqual([
      MADE_SETUP_ASK,
      MADE_SETUP_ASK,
    ]);
    expect(persons().map((message) => message.text)).toEqual([MADE_SETUP_ASK]);
    expect(asks.forTask(bea, me.client.state)?.state).toBe("unasked");
    // The retry went under the first press's id.
    expect(ids).toEqual([expect.any(String), ids[0]]);
  });

  it("#4899: refused at the bot's weekly limit, the ask comes back with the engine's words", async () => {
    const used = { tokens: { read: 1500, reread: 0, written: 0 } };
    const { address } = await engine([
      [
        { type: "say", pieces: ["Done."] },
        { type: "usage", of: "turn", count: used },
      ],
    ]);
    const me = await peer(address);
    const first = await bot(me, "Ada");
    const { key } = await me.apply({
      type: "createTask",
      botId: first,
      text: "Plan",
      label: "Plan",
    });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => me.client.record(key)?.turns[0]?.status === "finished");
    const limit = { tokens: 1000, pause: true, once: false };
    await me.apply({ type: "setBotWeekLimit", botId: first, limit, stamp: stamp(me.client) });
    const ada = await until(me.client, (state) =>
      state.tasksByBot[first]?.find((task) => task.isMain),
    );
    await me.apply({ type: "openSession", key: ada.key });
    const asks = createSetupAsks(
      me.client.store.get,
      me.apply as Parameters<typeof createSetupAsks>[1],
      vi.fn(),
    );
    asks.created(first, newBotSetup(first, JOB, stamp(me.client), true, true));
    await asks.forTask(ada, me.client.state)!.ask();
    expect(asks.forTask(ada, me.client.state)).toMatchObject({
      state: "unasked",
      refused: "Ada has used its 1,000 tokens this week. New work can start on Monday.",
    });
  });

  it("one that went and whose answer was lost through a reconnect is in the main task once, with no Retry", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Set up."] }]]);
    const me = await peer(address);
    const first = await bot(me, "Ada");
    const ada = await until(me.client, (state) =>
      state.tasksByBot[first]?.find((task) => task.isMain),
    );
    const session = createEngineSession(me.client);
    await session.apply({ type: "openSession", key: ada.key });
    await until(me.client, (state) => state.transcripts[ada.key]?.status === "ready");
    const asks = createSetupAsks(
      me.client.store.get,
      ((command) => session.apply(command)) as Parameters<typeof createSetupAsks>[1],
      vi.fn(),
    );
    asks.created(first, newBotSetup(first, JOB, stamp(me.client), true, true));
    const offered = asks.forTask(ada, me.client.state)!;
    const persons = () =>
      me.client.record(ada.key)?.messages.filter((message) => message.role === "person") ?? [];
    const sends = () =>
      me.sockets.flatMap((socket) => socket.sent).filter((f) => f.kind === "message.send");
    const answers = () => me.hold.frames.filter((each) => each.frame.t === "result").length;
    const answered = () =>
      new Promise<void>((resolve) => {
        me.hold.onHeld = () => answers() > 0 && resolve();
      });

    // The engine takes it, and its answer and the message's events are lost with the connection.
    me.hold.when = (frame) => frame.t === "result" || frame.t === "task.events";
    const held = answered();
    const pressed = offered.ask();
    await held;
    me.hold.frames = [];
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    // Still on its way: there is nothing to press.
    expect(asks.forTask(ada, me.client.state)).toBeNull();

    me.hold.when = null;
    me.clock.advance(RETRY_FIRST_MS);
    await pressed;
    await until(me.client, () => persons().length === 1);
    asks.reconcile();
    expect(asks.forTask(ada, me.client.state)).toBeNull();
    await offered.ask();
    // One message: the engine had taken it, so it is found in the chat and not sent again.
    expect(sends()).toHaveLength(1);
    expect(persons().map((message) => message.text)).toEqual([MADE_SETUP_ASK]);
  });

  it("#5927: a first message's words stay kept on the iPhone until the engine has them in the main task", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const first = await bot(me, "Ada");
    const ada = await listedMain(me.client, first);
    const session = createEngineSession(me.client);
    await session.apply({ type: "openSession", key: ada.key });
    await until(me.client, (state) => state.transcripts[ada.key]?.status === "ready");
    const storage = memoryStorage();
    const drafts = createDrafts(storage, me.client.store);
    await drafts.ready;
    const asks = createSetupAsks(
      me.client.store.get,
      ((command) => session.apply(command)) as Parameters<typeof createSetupAsks>[1],
      vi.fn(),
    );
    me.client.store.subscribe(asks.reconcile);
    const words = "Sort my inbox.";
    const box = drafts.place(me.client.state.connection, ada.key).key;
    const kept = () => storage.data.get(DRAFTS_KEY) ?? "";
    asks.created(first, {
      botId: first,
      stamp: stamp(me.client),
      text: words,
      state: "send",
      firstMessage: true,
      held: drafts.hold(box, words),
    });
    expect(kept()).toContain(words);
    await asks.forTask(ada, me.client.state)!.ask();
    const persons = () =>
      me.client.record(ada.key)?.messages.filter((message) => message.role === "person") ?? [];
    await until(me.client, () => persons().length === 1);
    await vi.waitFor(() => expect(kept()).not.toContain(words));
    expect(drafts.get(box)).toBe("");
  });

  it("#1604: a refused ask stays through Disconnect and Reconnect, shows on no other engine, and goes once back on its own", async () => {
    const home = await engine([[{ type: "say", pieces: ["Set up."] }]]);
    const away = await engine([]);
    let refuse = true;
    const me = await peer(home.address, {
      rewrite: (frame) => {
        if (frame.kind !== "message.send" || !refuse) return;
        refuse = false;
        (frame.payload as Record<string, unknown>).taskId = "no-such-task";
      },
    });
    const first = await bot(me, "Ada");
    const session = createEngineSession(me.client);
    const open = async () => {
      const task = await listedMain(me.client, first);
      await session.apply({ type: "openSession", key: task.key });
      return task;
    };
    let ada = await open();
    const asks = createSetupAsks(
      me.client.store.get,
      ((command) => session.apply(command)) as Parameters<typeof createSetupAsks>[1],
      vi.fn(),
    );
    // As the app does: every change of the client's state is seen.
    me.client.store.subscribe(asks.reconcile);
    asks.created(first, newBotSetup(first, JOB, stamp(me.client), true, true));
    await asks.forTask(ada, me.client.state)!.ask();
    expect(asks.forTask(ada, me.client.state)?.state).toBe("unasked");

    // Settings → Disconnect, then Reconnect: the same engine, on a new target.
    const target = me.client.state.connection.target;
    me.client.disconnect();
    await me.client.connect({ url: home.address });
    ada = await open();
    expect(me.client.state.connection.target).toBeGreaterThan(target);
    expect(asks.forTask(ada, me.client.state)?.state).toBe("unasked");

    // Another engine answers, with a bot under the same id: the ask isn't its.
    await me.client.connect({ url: away.address });
    expect(await bot(me, "Ada")).toBe(first);
    expect(asks.forTask(await listedMain(me.client, first), me.client.state)).toBeNull();

    await me.client.connect({ url: home.address });
    ada = await open();
    const back = asks.forTask(ada, me.client.state)!;
    expect(back.state).toBe("unasked");
    await Promise.all([back.ask(), back.ask()]);
    const persons = () =>
      me.client.record(ada.key)?.messages.filter((message) => message.role === "person") ?? [];
    await until(me.client, () => persons().length === 1);
    expect(persons().map((message) => message.text)).toEqual([MADE_SETUP_ASK]);
    await until(me.client, () => asks.forTask(ada, me.client.state) === null);
  });

  it("#1604: an ask kept while the bot list is missing is still offered once the list is there", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const first = await bot(me, "Ada");
    const asks = createSetupAsks(
      me.client.store.get,
      vi.fn() as Parameters<typeof createSetupAsks>[1],
      vi.fn(),
    );
    me.client.store.subscribe(asks.reconcile);
    const at = stamp(me.client);
    // The connection drops before the made line's Open: the same engine, with no list read yet.
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    asks.created(first, newBotSetup(first, JOB, at, false, true));

    me.clock.advance(RETRY_FIRST_MS);
    const ada = await listedMain(me.client, first);
    expect(asks.forTask(ada, me.client.state)?.state).toBe("unasked");
  });

  it.each([true, false])(
    "#1604: a bot deleted and made again under its id while the phone was away gets none of the old ask (automatic: %s)",
    async (automatic) => {
      const { address, clock } = await engine([]);
      const me = await peer(address);
      const someone = await peer(address);
      const first = await bot(me, "Ada");
      const second = await bot(me, "Bea", "Sorts books.");
      const send = vi.fn();
      const asks = createSetupAsks(
        me.client.store.get,
        send as Parameters<typeof createSetupAsks>[1],
        vi.fn(),
      );
      me.client.store.subscribe(asks.reconcile);
      const at = stamp(me.client);
      asks.created(first, newBotSetup(first, JOB, at, automatic, true));
      asks.created(second, newBotSetup(second, "Sorts books.", at, false, true));
      const before = await listedMain(me.client, first);
      expect(asks.forTask(before, me.client.state)?.state).toBe(automatic ? "send" : "unasked");

      // The app goes to the background. Another device deletes Ada for good, makes a new Ada,
      // which takes the same id, and a bot of its own.
      me.client.pause();
      const shown = await someone.apply({ type: "readBotDelete", botId: first });
      await someone.apply({
        type: "deleteBot",
        botId: first,
        stamp: stamp(someone.client),
        deleteFiles: true,
        reviewed: reviewOf(shown),
        typed: "Ada",
      });
      clock.advance(1000);
      expect(await bot(someone, "Ada", "Plans meals.")).toBe(first);
      const third = await bot(someone, "Cal", "Waters plants.");
      me.client.retry();

      const remade = await listedMain(me.client, first, (state) =>
        state.bots.some((each) => each.id === third),
      );
      expect(remade.key).not.toBe(before.key);
      expect(asks.forTask(remade, me.client.state)).toBeNull();
      expect(asks.forTask(await listedMain(me.client, second), me.client.state)?.state).toBe(
        "unasked",
      );
      expect(send).not.toHaveBeenCalled();
    },
  );
});

/** The bot's main task, once the bot list shown is of the connection now (and `also` holds). */
const listedMain = (
  client: EngineClient,
  botId: string,
  also: (state: ClawtrateState) => boolean = () => true,
) =>
  until(
    client,
    (state) =>
      botListStamp(state.connection, state.discovery) !== null &&
      also(state) &&
      state.tasksByBot[botId]?.find((task) => task.isMain),
  );
