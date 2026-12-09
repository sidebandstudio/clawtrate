// The composer's "@" menu through the session, against a real engine in this process.
import { describe, expect, it } from "vitest";
import { NOT_CONNECTED, NotAvailable } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const atMenu = (me: Peer, query?: string) =>
  me.apply({ type: "readComposerMenu", key: null, trigger: "@", ...(query ? { query } : {}) });

const row = (name: string) => ({ kind: "bot", name, description: null, insert: `@${name}` });

describe("the composer's menus on the engine", () => {
  it('lists the bots, filtered by what follows "@", and no check-in', async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const ada = await bot(me, "Ada");
    await bot(me, "Marlow");
    const schedule = { kind: "every", ms: 3_600_000, anchor: 10_000_000 };
    await me.client.command("checkin.create", {
      botId: ada,
      name: "Morning",
      text: "Hi",
      schedule,
    });

    expect(await atMenu(me)).toEqual([row("Ada"), row("Marlow")]);
    expect(await atMenu(me, "MAR")).toEqual([row("Marlow")]);
    expect(await atMenu(me, "morning")).toEqual([]);
    // "/" waits on the bot's commands, which the engine doesn't list.
    await expect(
      me.apply({ type: "readComposerMenu", key: null, trigger: "/" }),
    ).rejects.toBeInstanceOf(NotAvailable);
  });

  it("puts a bot in the message as the bot's turn is given it", async () => {
    const { address, agent } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const ada = await bot(me, "Ada");
    await bot(me, "Marlow");
    const [, marlow] = await atMenu(me);

    // A mention stays in the words as it was chosen, a space after it.
    const text = `Ask ${marlow!.insert} about the beds`;
    const { key } = await me.apply({ type: "createTask", botId: ada, text, label: null });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    // The text reaches the turn unchanged; `message_bot` takes a bot by its name.
    expect(agent.started.map((turn) => turn.text)).toEqual(["Ask @Marlow about the beds"]);
  });

  it("answers nothing while the connection is not up, then the engine's bots", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await bot(me, "Ada");
    const reconnecting = me.client.connect({ url: address });
    await expect(atMenu(me)).rejects.toThrow(NOT_CONNECTED);
    await reconnecting;
    await connected(me.client);
    await until(me.client, (state) => state.bots.length > 0);
    expect(await atMenu(me)).toEqual([row("Ada")]);
  });
});
