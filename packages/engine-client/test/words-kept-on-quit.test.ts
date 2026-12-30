// What a chat showed of a reply before the engine quit or restarted is in it at the next start
// (#5889): through the engine's own close, with a second engine on the same home, as a device that
// was away and one that opens the chat anew read it.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentEvent,
  type ScriptStep,
} from "@clawtrate/agents";
import type { Transcript } from "@clawtrate/core";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { refuse } from "../../engine/test/full-disk.ts";
import { bot, engine, peer, until } from "./engine.ts";

const PIECES = ["The ferns ", "need water ", "twice a we"];
const SHOWN = PIECES.join("");

/** A bot that plays `script`, then says no more until its session is closed; `last` comes as it is. */
function stopsMidway(script: readonly ScriptStep[], last?: (turnId: string) => AgentEvent) {
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  const agent = new ScriptedAgent({
    turns: [[...script, { type: "pause", ms: 1 }]],
    clock: { sleep: () => gate.promise },
  });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      let listener: (event: AgentEvent) => void = () => {};
      let turnId = "";
      return {
        subscribe(heard) {
          listener = heard;
          // Its last piece never comes: the words end where the pieces shown do.
          return session.subscribe((event) => {
            if ("turnId" in event) turnId = String(event.turnId);
            if (event.type !== "message" || event.streaming) heard(event);
          });
        },
        startTurn: (turn) => session.startTurn(turn),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        async close() {
          if (last) listener(last(turnId));
          await session.close();
        },
      };
    },
  };
  return new Map([["codex", adapter]]);
}

/** The bot's messages in a chat, in order. */
const words = (transcript: Transcript | undefined) =>
  (transcript?.items ?? [])
    .filter((item) => item.role === "assistant")
    .map((item) => item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join(""));

/** What `read` finds in the record of a home whose engine has closed. */
function recordOf<T>(home: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    return read(db);
  } finally {
    db.close();
  }
}

describe("a reply under way as the engine quits", () => {
  it("#5889: every word shown before an ordinary quit is in the chat at the next start, once, and as a reply cut short", async () => {
    const first = await engine([], {
      // As a program ends the words a run cut short: with what it had, called whole.
      agents: stopsMidway([{ type: "say", pieces: [...PIECES, "ek."], id: "reply" }], (turnId) => ({
        type: "message",
        turnId,
        id: "reply",
        text: SHOWN,
        streaming: false,
      })),
    });
    const me = await peer(first.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "When?", label: null });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.text === SHOWN);

    // No timer of the engine's runs here: its close waits for none.
    await first.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    const second = await engine([[]], { home: first.home });

    // The chat opened anew, as after the app's own start.
    const anew = await peer(second.address);
    await anew.apply({ type: "openSession", key });
    const opened = await until(
      anew.client,
      ({ transcripts }) => transcripts[key]?.status === "ready" && transcripts[key],
    );
    expect(words(opened)).toEqual([SHOWN]);
    // Cut short by the restart: never the whole reply its program called it as it was closed.
    expect(opened.runs).toMatchObject([{ state: "stopped", textComplete: false }]);

    // And in the chat that stayed open over the restart.
    me.routeTo(second);
    me.clock.advance(RETRY_FIRST_MS);
    const back = await until(
      me.client,
      ({ connection, transcripts }) =>
        connection.status === "connected" &&
        transcripts[key]?.status === "ready" &&
        !transcripts[key].behind &&
        transcripts[key],
    );
    expect(words(back)).toEqual([SHOWN]);
  });

  it("#7204: words the engine has and no window was sent yet are kept at a quit too", async () => {
    const first = await engine([], {
      agents: stopsMidway([{ type: "say", pieces: [...PIECES, "ek."], id: "reply" }]),
      paced: true,
    });
    const me = await peer(first.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "When?", label: null });
    const shown = (state: typeof me.client.state) => state.transcripts[key]?.runs[0]?.text;
    await until(me.client, (state) => shown(state) === PIECES[0]);
    // One that opens the chat now has all the words so far. This one still waits for the later ones.
    const late = await peer(first.address);
    await late.apply({ type: "openSession", key });
    await until(late.client, (state) => shown(state) === SHOWN);
    expect(shown(me.client.state)).toBe(PIECES[0]);
    await first.close();

    const second = await engine([[]], { home: first.home });
    const anew = await peer(second.address);
    await anew.apply({ type: "openSession", key });
    const opened = await until(
      anew.client,
      ({ transcripts }) => transcripts[key]?.status === "ready" && transcripts[key],
    );
    expect(words(opened)).toEqual([SHOWN]);
  });

  it("#5889: a thought under way at an ordinary quit is there as far as it came at the next start", async () => {
    const thought = { type: "work", id: "t", kind: "thinking", title: "Thinking" } as const;
    const first = await engine([], {
      agents: stopsMidway([
        { ...thought, detail: "The north bed" },
        { ...thought, detail: "The north bed is dry" },
      ]),
    });
    const me = await peer(first.address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "When?", label: null });
    const detail = () => me.client.record(key)?.items[0]?.detail;
    await until(me.client, () => detail() === "The north bed");
    await first.close();

    const second = await engine([[]], { home: first.home });
    const anew = await peer(second.address);
    await anew.apply({ type: "openSession", key });
    await until(anew.client, (state) => state.transcripts[key]?.status === "ready");
    expect(anew.client.record(key)!.items.map((item) => item.detail)).toEqual([
      "The north bed is dry",
    ]);
  });

  it("#5889: of several chats writing at once, each keeps its words though one can't be written, and no run ends", async () => {
    // A home whose record takes no more of the first chat's reply than its first piece.
    const before = await engine([]);
    await before.close();
    const { home } = before;
    recordOf(home, (db) =>
      db.exec(`CREATE TRIGGER no_room BEFORE INSERT ON events
        WHEN NEW.kind = 'bot.message' AND json_extract(NEW.payload_json, '$.text') <> '${PIECES[0]}'
          AND NEW.task_id IN (SELECT task_id FROM messages WHERE text = 'One?')
        BEGIN SELECT RAISE(ABORT, 'no room'); END`),
    );
    const first = await engine([], {
      home,
      agents: stopsMidway([{ type: "say", pieces: [...PIECES, "ek."] }]),
    });
    const me = await peer(first.address);
    const botId = await bot(me);
    const keys: string[] = [];
    for (const text of ["One?", "Two?", "Three?"])
      keys.push((await me.apply({ type: "createTask", botId, text, label: null })).key);
    await until(me.client, (state) =>
      keys.every((key) => state.transcripts[key]?.runs[0]?.text === SHOWN),
    );
    await first.close();

    const { written, statuses } = recordOf(home, (db) => {
      db.exec("DROP TRIGGER no_room");
      const texts = db.prepare(
        `SELECT json_extract(payload_json, '$.text') AS text FROM events
         WHERE task_id = ? AND kind = 'bot.message' ORDER BY sequence`,
      );
      return {
        written: keys.map((key) => texts.all(key).map(({ text }) => text)),
        statuses: db.prepare("SELECT DISTINCT status FROM turns").all(),
      };
    });
    // The first piece as it came, and the rest once, as the engine closed.
    expect(written).toEqual([[PIECES[0]], [PIECES[0], SHOWN], [PIECES[0], SHOWN]]);
    // For the next start to say that a restart stopped them.
    expect(statuses).toMatchObject([{ status: "running" }]);

    const second = await engine([[]], { home });
    const anew = await peer(second.address);
    for (const [at, key] of keys.entries()) {
      await anew.apply({ type: "openSession", key });
      const opened = await until(
        anew.client,
        ({ transcripts }) => transcripts[key]?.status === "ready" && transcripts[key],
      );
      expect(words(opened)).toEqual([at === 0 ? PIECES[0] : SHOWN]);
      expect(opened.runs).toHaveLength(1);
    }
  });

  it.each([
    ["there is room as it closes", true],
    ["it is full to the end", false],
  ])(
    "#5889 #5906: a run still going whose reports a full disk refused keeps them in order when %s, and the engine closes",
    async (_, hasRoom) => {
      const work = { type: "work", id: "w", kind: "command", title: "ls" } as const;
      const first = await engine([], {
        agents: stopsMidway([
          { ...work, status: "completed" },
          { type: "say", pieces: [...PIECES, "ek."] },
        ]),
      });
      const me = await peer(first.address);
      const botId = await bot(me);
      const room = refuse(
        (command) => command?.kind === "turn.item" || command?.kind === "turn.message",
      );
      const { key } = await me.apply({ type: "createTask", botId, text: "When?", label: null });
      await until(me.client, () =>
        Object.values(me.client.record(key)?.live ?? {}).some(({ text }) => text === SHOWN),
      );
      expect(me.client.record(key)!.messages.map(({ role }) => role)).toEqual(["person"]);
      if (hasRoom) room();
      await first.close();
      room();

      const { kinds, statuses } = recordOf(first.home, (db) => ({
        kinds: db
          .prepare(
            `SELECT kind, json_extract(payload_json, '$.text') AS text FROM events
             WHERE task_id = ? AND kind IN ('item.changed', 'bot.message') ORDER BY sequence`,
          )
          .all(key)
          .map(({ kind, text }) => [kind, text]),
        statuses: db.prepare("SELECT status FROM turns").all(),
      }));
      // What waited, in the order it came, and then the words the run still held.
      expect(kinds).toEqual(
        hasRoom
          ? [
              ["item.changed", null],
              ["bot.message", PIECES[0]],
              ["bot.message", SHOWN],
            ]
          : [],
      );
      expect(statuses).toMatchObject([{ status: "running" }]);

      const second = await engine([[]], { home: first.home });
      const anew = await peer(second.address);
      await anew.apply({ type: "openSession", key });
      const opened = await until(
        anew.client,
        ({ transcripts }) => transcripts[key]?.status === "ready" && transcripts[key],
      );
      expect(words(opened)).toEqual(hasRoom ? [SHOWN] : []);
      expect(opened.runs).toMatchObject([{ state: "stopped" }]);
      expect(second.agent.prompts).toEqual([]);
    },
  );
});
