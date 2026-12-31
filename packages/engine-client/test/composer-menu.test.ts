// The composer's "@" and "/" menus through the session, against a real engine in this process.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type AgentCommand, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { gatewayStamp, menuRowsOf } from "@clawtrate/core";
import { NOT_CONNECTED } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const atMenu = (me: Peer, query?: string) =>
  me
    .apply({ type: "readComposerMenu", key: null, trigger: "@", ...(query ? { query } : {}) })
    .then(menuRowsOf);

const row = (name: string) => ({
  kind: "bot",
  name,
  description: null,
  insert: `@${name}`,
  botId: expect.any(String),
});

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

  describe('"/"', () => {
    const REVIEW = { name: "review", kind: "command", description: "Review the changes" } as const;
    const DEPLOY = { name: "deploy", kind: "skill", hint: "<where>" } as const;
    const TIDY = { name: "tidy", kind: "command" } as const;
    /** A turn whose agent reports `commands`, then answers. */
    const reports = (commands: Extract<ScriptStep, { type: "commands" }>["commands"]) => [
      { type: "commands", commands } as const,
      { type: "say", pieces: ["Done."] } as const,
    ];

    const slashMenu = (me: Peer, key: string, query?: string) =>
      me
        .apply({ type: "readComposerMenu", key, trigger: "/", ...(query ? { query } : {}) })
        .then(menuRowsOf);
    const names = async (me: Peer, key: string, query?: string) =>
      (await slashMenu(me, key, query)).map((row) => row.name);
    const reads = (me: Peer) =>
      me.sockets.flatMap((each) => each.sent).filter((frame) => frame.kind === "bot.commands");

    /**
     * The bot's commandsRev once a shell carries one past `rev`: waited on the shell itself, since
     * the state leaves that field out and a shell that moves only it changes nothing there.
     */
    const revPast = (me: Peer, botId: string, rev: number) =>
      new Promise<number>((resolve) => {
        const check = () => {
          const now = me.client.bot(botId)?.commandsRev ?? 0;
          if (now <= rev) return;
          stop();
          resolve(now);
        };
        const stop = me.client.onShell(check);
        check();
      });

    /** A task of a new bot whose first turn has ended. */
    async function task(me: Peer) {
      const botId = await bot(me, "Ada");
      const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
      await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
      return { botId, key };
    }

    it("lists the skills, then the commands, filtered by what follows it", async () => {
      const { address } = await engine([reports([REVIEW, DEPLOY, TIDY])]);
      const me = await peer(address);
      const { key } = await task(me);

      expect(await slashMenu(me, key)).toEqual([
        { kind: "skill", name: "deploy", description: null, insert: "/deploy", source: "agent" },
        {
          kind: "command",
          name: "review",
          description: "Review the changes",
          insert: "/review",
          source: "agent",
        },
        { kind: "command", name: "tidy", description: null, insert: "/tidy", source: "agent" },
      ]);
      expect(await names(me, key, "VIE")).toEqual(["review"]);
      expect(await names(me, key, "nothing")).toEqual([]);
    });

    it("puts a row at the start of the message, and the bot's turn is given it", async () => {
      const { address, agent } = await engine([reports([REVIEW]), []]);
      const me = await peer(address);
      const { key } = await task(me);
      const [review] = await slashMenu(me, key);

      // A chosen row goes in front of the words, a space after it.
      const text = `${review!.insert} the beds`;
      await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
      await until(me.client, (state) => state.transcripts[key]?.runs[1]?.state === "completed");
      expect(agent.started.map((turn) => turn.text)).toEqual(["Hi", "/review the beds"]);
    });

    it("reads a bot's list again only when its commandsRev moves", async () => {
      const { address } = await engine([reports([REVIEW]), reports([REVIEW, TIDY])]);
      const me = await peer(address);
      const { botId, key } = await task(me);
      // The shell carries the list's first report.
      const rev = await revPast(me, botId, 0);

      expect(await names(me, key)).toEqual(["review"]);
      expect(await names(me, key, "rev")).toEqual(["review"]);
      expect(reads(me)).toHaveLength(1);

      // A shell that leaves commandsRev where it was reads nothing.
      await me.client.command("bot.rename", { botId, name: "Juno" });
      await until(me.client, () => me.client.bot(botId)?.name === "Juno");
      expect(me.client.bot(botId)).toMatchObject({ name: "Juno", commandsRev: rev });
      expect(await names(me, key)).toEqual(["review"]);
      expect(reads(me)).toHaveLength(1);

      await me.apply({ type: "sendMessage", key, text: "More", mode: "auto", attachmentIds: [] });
      await revPast(me, botId, rev);
      expect(await names(me, key)).toEqual(["review", "tidy"]);
      expect(reads(me)).toHaveLength(2);
    });

    describe("a skill of the bot's own its agent hasn't listed yet", () => {
      /** A bot on Claude Code whose first turn has ended, `during` running as the turn works. */
      async function claudeBot(commands: AgentCommand[] | null, during = (_bots: string) => {}) {
        let bots = "";
        const agent = new ScriptedAgent({
          turns: [
            [
              ...(commands === null ? [] : [{ type: "commands", commands } as const]),
              { type: "pause", ms: 1 },
              { type: "say", pieces: ["Done."] },
            ],
          ],
          clock: { sleep: async () => during(bots) },
        });
        const { address, home, clock } = await engine([], { agents: new Map([["claude", agent]]) });
        bots = join(home, "bots");
        const me = await peer(address);
        await connected(me.client);
        const { botId } = await me.apply({
          ...{ type: "createBot", name: "Ada", avatar: null, account: null, provider: "claude" },
          ...{ model: "", effort: null, job: "", stamp: gatewayStamp(me.client.state.connection) },
        });
        const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
        await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
        const add = (name: string) =>
          me.client.call("bot.skill.add", { botId, name, description: "Reads", text: "Read it." });
        /** The menu once the apps were told again of what changed. */
        const menu = () => {
          clock.advance(1000);
          return names(me, key);
        };
        return { me, botId, key, add, menu };
      }

      it("#8903: is in the menu as soon as a person adds it, and again after Undo of its removal", async () => {
        const { me, botId, key, add, menu } = await claudeBot([REVIEW]);
        await expect.poll(() => names(me, key)).toEqual(["review"]);
        await add("tide");
        await expect.poll(() => names(me, key)).toEqual(["tide", "review"]);
        expect((await slashMenu(me, key))[0]).toEqual({
          ...{ kind: "skill", name: "tide", description: "Reads", insert: "/tide", source: "bot" },
        });
        const { archived } = (await me.client.call("bot.skill.remove", {
          botId,
          name: "tide",
        })) as { archived: string };
        await expect.poll(menu).toEqual(["review"]);
        await me.client.call("bot.skill.undo", { botId, archived });
        await expect.poll(menu).toEqual(["tide", "review"]);
      });

      it("#8903: is in the menu of a bot whose agent hasn't listed anything", async () => {
        const { me, key, add } = await claudeBot(null);
        expect(await names(me, key)).toEqual([]);
        await add("tide");
        await expect.poll(() => names(me, key)).toEqual(["tide"]);
      });

      it("#8903: is in the menu once the turn in which the bot wrote it has ended", async () => {
        const { me, key } = await claudeBot([REVIEW], (bots) => {
          const [id] = readdirSync(bots).filter((name) => !name.startsWith("."));
          mkdirSync(join(bots, id!, "skills/tide"), { recursive: true });
          writeFileSync(join(bots, id!, "skills/tide/SKILL.md"), "Read it.\n");
        });
        await expect.poll(() => names(me, key)).toEqual(["tide", "review"]);
      });
    });

    it("answers no rows for a bot whose agent has reported none", async () => {
      const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
      const me = await peer(address);
      const { botId, key } = await task(me);
      expect(await me.client.read("bot.commands", { botId })).toEqual({ commands: [], at: null });
      expect(await slashMenu(me, key)).toEqual([]);
    });
  });
});
