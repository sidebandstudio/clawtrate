// The composer's "@" menu through the session, against a real engine in this process.
import { GATEWAY_CHANGED_MESSAGE, type MenuRow } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { NotAvailable } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const atMenu = (me: Peer, query?: string) =>
  me.apply({ type: "readComposerMenu", key: null, trigger: "@", ...(query ? { query } : {}) });

/** A check-in of the bot, every hour: its id. */
async function checkIn(me: Peer, botId: string, name: string) {
  const schedule = { kind: "every", ms: 3_600_000, anchor: 10_000_000 };
  const { made } = await me.client.command("checkin.create", {
    botId,
    name,
    text: "Look in.",
    schedule,
  });
  return made[0]!;
}

const row = (kind: MenuRow["kind"], name: string, description: string | null = null) => ({
  kind,
  name,
  description,
  insert: `@${name}`,
});

describe("the composer's menus on the engine", () => {
  it('lists the bots, then the check-ins, filtered by what follows "@"', async () => {
    const { address, clock } = await engine([]);
    const me = await peer(address);
    const ada = await bot(me, "Ada");
    await bot(me, "Marlow");
    await checkIn(me, ada, "Morning");
    // Listed oldest first.
    clock.advance(1);
    const weekly = await checkIn(me, ada, "Weekly review");
    await me.client.command("checkin.disable", { checkInId: weekly });

    expect(await atMenu(me)).toEqual([
      row("bot", "Ada"),
      row("bot", "Marlow"),
      row("routine", "Morning"),
      row("routine", "Weekly review", "Paused"),
    ]);
    expect(await atMenu(me, "MAR")).toEqual([row("bot", "Marlow")]);
    expect(await atMenu(me, "review")).toEqual([row("routine", "Weekly review", "Paused")]);
    // "/" waits on the bot's commands, which the engine doesn't list.
    await expect(
      me.apply({ type: "readComposerMenu", key: null, trigger: "/" }),
    ).rejects.toBeInstanceOf(NotAvailable);
  });

  it("puts each row in the message as the bot is given it", async () => {
    const { address, agent } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const ada = await bot(me, "Ada");
    await bot(me, "Marlow");
    await checkIn(me, ada, "Morning");
    const [, marlow, morning] = await atMenu(me);

    // A mention stays in the words as it was chosen, a space after it.
    const text = `Ask ${marlow!.insert} about ${morning!.insert} today`;
    const { key } = await me.apply({ type: "createTask", botId: ada, text, label: null });
    // The bot is given the names as its tools take them: another bot's, a check-in's.
    const done = await until(
      me.client,
      (state) => state.transcripts[key]?.runs[0]?.state === "completed",
    );
    expect(done).toBe(true);
    expect(agent.started.map((turn) => turn.text)).toEqual(["Ask @Marlow about @Morning today"]);
  });

  it("answers no bots of an engine the connection left while the check-ins were read", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await bot(me, "Ada");
    me.cut.after = (frame) => {
      if (frame.kind === "checkins.list")
        queueMicrotask(() => void me.client.connect({ url: address }));
      return false;
    };
    await expect(atMenu(me)).rejects.toThrow(GATEWAY_CHANGED_MESSAGE);
  });
});
