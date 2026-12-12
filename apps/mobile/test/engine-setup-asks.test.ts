// A new bot's setup ask on the engine (F-627), through the phone's own asks (`createSetupAsks`)
// and its session on a real engine in this process: a setup the engine refused is sent again by
// the next press, once however often it is pressed, with the setup's words, then settles; an ask
// taken before the refusal sends nothing, the refused one follows the bot's listed main
// conversation, and another bot's ask stays its own. The asks' pages are in
// new-bot.test.ts. Every name and text is invented.

import type { Task } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { describe, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../../packages/engine-client/test/engine.ts";
import { MADE_SETUP_ASK } from "../../../packages/ui/src/bots/setup-ask.ts";
import { newBotSetup } from "../src/presentation/new-bot.ts";
import { createSetupAsks } from "../src/setup-asks.ts";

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
    const asks = createSetupAsks(
      me.client.store.get,
      ((command) => {
        commands.push(command.type);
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
  });
});
