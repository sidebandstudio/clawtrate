// The engine's turn limit, a bot's label, reactions, a search of a bot's folder and a step's raw
// output, against a real engine in this process with its scripted agent.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { callArgs, CHANGED_WHILE_CHOOSING, parseBridgeCommand } from "@clawtrate/core";
import type { ScriptStep } from "@clawtrate/agents";
import {
  BOT_LABEL_MAX_CHARS,
  ITEM_INPUT_MAX_BYTES,
  REACTION_NOT_ONE,
} from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const SAY: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];

/** A bot's task that has had one turn of `turn`. */
async function task(turn: ScriptStep[] = SAY, more: ScriptStep[][] = []) {
  // A pause waits until the turn is stopped: only the engine's limit ends it.
  const e = await engine([turn, ...more], {
    agent: { clock: { sleep: () => new Promise(() => {}) } },
  });
  const me = await peer(e.address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text: "Go", mode: "auto", attachmentIds: [] });
  return { e, me, botId, key };
}

const frames = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
const earlier = (me: Peer) => ({
  ...stamp(me.client),
  gatewayId: "0f0e0d0c-0b0a-4908-8706-050403020100",
});

describe("OpenCode's free models, on the engine", () => {
  it("#6461: the computer remembers a choice and can be asked again only from a screen of that computer", async () => {
    const { me } = await task();
    await expect(me.apply({ type: "useFreeModels", stamp: earlier(me) })).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    expect(frames(me, "settings.set")).toHaveLength(0);
    await me.apply({ type: "useFreeModels", stamp: stamp(me.client) });
    await until(me.client, (state) => state.freeModelChoice === "chosen");
    await expect(me.apply({ type: "resetFreeModels", stamp: earlier(me) })).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    expect(frames(me, "settings.set")).toHaveLength(1);
    await me.apply({ type: "resetFreeModels", stamp: stamp(me.client) });
    await until(me.client, (state) => state.freeModelChoice === undefined);
    expect(frames(me, "settings.set").map((frame) => frame.payload)).toEqual([
      { freeModels: true },
      { resetFreeModels: true },
    ]);
  });

  it("#5467: choosing them is the engine's setting, and then its agents are looked at afresh", async () => {
    const { me } = await task();
    const before = frames(me, "agents.look").length;
    await me.apply({ type: "useFreeModels" });
    expect(frames(me, "settings.set").map((frame) => frame.payload)).toEqual([
      { freeModels: true },
    ]);
    expect(
      frames(me, "agents.look")
        .slice(before)
        .map((frame) => frame.payload),
    ).toEqual([{ fresh: true }]);
  });
});

describe("#6095: keeping the engine's computer awake", () => {
  it("#6095: the switch is the engine's, set from Settings, and only on one that can", async () => {
    const e = await engine([], { keepAwake: () => {} });
    const me = await peer(e.address);
    await until(me.client, (state) => state.staysAwake === true);
    const turn = (on: boolean, at = stamp(me.client)) => {
      const { hello } = me.client.state.connection;
      return me.apply({ type: "setStaysAwake", on, stamp: { ...at, hello } });
    };
    await turn(false);
    await until(me.client, (state) => state.staysAwake === false);
    await expect(turn(true, earlier(me))).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    await turn(true);
    await until(me.client, (state) => state.staysAwake === true);
    expect(frames(me, "settings.set").map((frame) => frame.payload)).toEqual([
      { staysAwake: false },
      { staysAwake: true },
    ]);

    const other = await task();
    await until(other.me.client, (state) => state.turnLimitMinutes === 50);
    expect(other.me.client.state).not.toHaveProperty("staysAwake");
  });
});

const held = (me: Peer) => ({ ...stamp(me.client), hello: me.client.state.connection.hello });

describe("the turn time limit, on the engine", () => {
  it("#7943: a reply limit never reaches another computer or a later connection", async () => {
    const { me } = await task();
    const here = held(me);
    const save = { type: "setTurnLimit", minutes: 11 };
    expect(() => parseBridgeCommand(save)).toThrow();
    for (const stale of [
      { ...here, ...earlier(me) },
      { ...here, target: here.target + 1 },
      { ...here, hello: here.hello + 1 },
    ]) {
      await expect(me.apply(parseBridgeCommand({ ...save, stamp: stale }))).rejects.toThrow(
        CHANGED_WHILE_CHOOSING,
      );
    }
    expect(frames(me, "settings.set")).toHaveLength(0);
    await me.apply(parseBridgeCommand({ ...save, stamp: here }));
    expect(frames(me, "settings.set").map((frame) => frame.payload)).toEqual([
      { turnLimitMinutes: 11 },
    ]);
  });

  it("#7943: a direct session can still set its own reply limit without a window stamp", async () => {
    const { me } = await task();
    await until(me.client, (state) => state.turnLimitMinutes === 50);
    await me.apply({ type: "setTurnLimit", minutes: 7 });
    await until(me.client, (state) => state.turnLimitMinutes === 7);
    expect(frames(me, "settings.set").map((frame) => frame.payload)).toEqual([
      { turnLimitMinutes: 7 },
    ]);
  });

  it("#7517: the engine refuses a limit changed since the device last saw it", async () => {
    const { e, me } = await task();
    const other = await peer(e.address);
    await until(other.client, (state) => state.turnLimitMinutes === 50);
    await me.apply({ type: "setTurnLimit", minutes: 90, stamp: held(me) });
    const save = { type: "setTurnLimit", minutes: 10, stamp: held(other) };
    await expect(other.apply(parseBridgeCommand({ ...save, seen: 50 }))).rejects.toThrow(
      "90 minutes",
    );
    await until(other.client, (state) => state.turnLimitMinutes === 90);
    expect(other.client.state.connection.checksTurnLimit).toBe(true);
    await other.apply(parseBridgeCommand({ ...save, seen: 90 }));
    await until(me.client, (state) => state.turnLimitMinutes === 10);
  });

  it("#3617: whether this person's role may set it is in the state while the engine says so", async () => {
    const { e, me } = await task();
    let member = true;
    const theirs = await peer(e.address, {
      reshape: (frame) => {
        if (frame.t === "shell" && member) frame.cantSetTurnLimit = true;
      },
    });
    await until(theirs.client, ({ connection }) => connection.cantSetTurnLimit === true);
    expect(theirs.client.state.turnLimitMinutes).toBe(50);
    member = false;
    await me.apply({ type: "setTurnLimit", minutes: 7, stamp: held(me) });
    await until(theirs.client, ({ connection }) => connection.cantSetTurnLimit === undefined);
    // With no team the engine says nothing of it.
    expect(me.client.state.connection).not.toHaveProperty("cantSetTurnLimit");
  });

  it("stops a turn at it on the engine; the turn reads as stopped by it from its record alone", async () => {
    const { e, me, key } = await task([{ type: "pause", ms: 600_000 }]);
    await me.apply({ type: "setTurnLimit", minutes: 1, stamp: held(me) });
    const running = await until(me.client, () =>
      me.client.record(key)?.turns.find((turn) => turn.status === "running"),
    );
    // Nothing on this side stops it: the run carries no limit while the record says nothing.
    expect(me.client.state.transcripts[key]?.runs[0]?.turnLimit).toBeUndefined();
    // In the steps the engine checks in: one long jump is a computer that slept (#8849).
    for (let ms = 0; ms < 65_000; ms += 5000) e.clock.advance(5000);
    await until(me.client, () =>
      me.client
        .record(key)
        ?.turns.find((turn) => turn.id === running.id && turn.status === "stopped"),
    );
    const run = me.client.state.transcripts[key]?.runs.find((each) => each.id === running.id);
    expect(me.client.record(key)?.turns[0]?.stopReason).toBe("limit");
    expect([run?.state, run?.turnLimit]).toEqual(["stopped", 1]);
    expect(frames(me, "turn.stop")).toEqual([]);
  });
});

describe("a bot's label, on the engine", () => {
  it("is cut as the engine cuts it, and shows as the bot's line", async () => {
    const { me, botId } = await task();
    const long = "Keeps the vegetable garden watered through the summer heat";
    const saved = await me.apply({
      type: "setBotLabel",
      botId,
      label: long,
      seen: null,
      stamp: stamp(me.client),
    });
    expect(saved.confirmed).toBe(true);
    const shown = await until(
      me.client,
      (state) => state.bots.find((each) => each.id === botId)?.theme,
    );
    expect(shown).toBe([...long].slice(0, BOT_LABEL_MAX_CHARS).join("").trim());
  });

  it("sends nothing when held to an earlier engine", async () => {
    const { me, botId } = await task();
    const label = { type: "setBotLabel", botId, label: "Beds", seen: null } as const;
    await expect(me.apply({ ...label, stamp: earlier(me) })).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    expect(frames(me, "bot.update")).toEqual([]);
  });
});

describe("a reaction, on the engine", () => {
  it("is put on a message and shown as the person's own; one that isn't an emoji is refused", async () => {
    const { me, key } = await task();
    const reply = await until(me.client, () =>
      me.client.record(key)?.messages.find((message) => message.role === "bot"),
    );
    const react = { type: "setReaction", key, messageId: reply.id, remove: false } as const;
    await me.apply({ ...react, emoji: "👍" });
    await until(me.client, (state) => state.transcripts[key]?.reactions?.[reply.id]?.length === 1);
    expect(me.client.state.transcripts[key]?.reactions?.[reply.id]).toEqual([
      { emoji: "👍", count: 1, mine: true },
    ]);
    await expect(me.apply({ ...react, emoji: "ok" })).rejects.toThrow(REACTION_NOT_ONE);
    await me.apply({ ...react, emoji: "👍", remove: true });
    await until(me.client, (state) => state.transcripts[key]?.reactions?.[reply.id] === undefined);
  });
});

describe("a search of a bot's folder, on the engine", () => {
  it("finds a file whose name holds the query", async () => {
    const { e, me, botId } = await task();
    const folder = join(e.home, "bots", botId, "notes");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "bed-plan.md"), "Tomatoes\n");
    const found = await me.apply({ type: "searchFiles", query: "bed", botId });
    expect(found).toMatchObject({ status: "searched", botId, truncated: false });
    expect(found.status === "searched" && found.paths).toEqual(["notes/bed-plan.md"]);
  });
});

describe("a command's place, on the engine", () => {
  it("is the engine's computer: its transcript says where commands ran (#2374)", async () => {
    const { me, key } = await task();
    await until(me.client, (state) => state.transcripts[key]?.runs[0]);
    const { connection, transcripts } = me.client.state;
    expect(connection.computer).toBeTruthy();
    expect(transcripts[key]?.runsOn).toBe(connection.computer);
  });
});

describe("a step's raw output, on the engine", () => {
  it.each([
    { kind: "command", title: "cat AGENTS.md", detail: "# Ada\nKeep the beds watered." },
    // A command whose call named no command line, titled by its tool's name.
    { kind: "command", title: "Bash", detail: null },
    { kind: "file_change", title: "a.ts, b.ts, c.ts and 2 more", detail: null },
    { kind: "search", title: "TODO", detail: null },
  ] as const)(
    "F-093: uses the recorded $kind title and result without inventing arguments",
    async ({ kind, title, detail }) => {
      const work: ScriptStep[] = [
        {
          type: "work",
          id: "w1",
          kind,
          title,
          ...(detail === null ? {} : { detail }),
          ...(kind === "file_change"
            ? {
                changes: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"].map((path) => ({
                  path,
                  kind: "changed",
                })),
              }
            : {}),
          status: "completed",
        },
        ...SAY,
      ];
      const { me, key } = await task(work);
      const item = await until(me.client, () => me.client.record(key)?.items[0]);
      const stepId = `tool:${item.id}`;
      const read = await me.apply({ type: "readStepRaw", key, stepId });
      expect(read).toEqual({
        status: "available",
        raw: {
          source: "history",
          runId: item.turnId,
          // A command's arguments are its recorded command line; no other kind's are kept.
          call:
            kind === "command" && title !== "Bash"
              ? { kind, title, arguments: { command: title } }
              : { kind, title },
          result: detail,
        },
      });
      const step = await until(me.client, (state) =>
        state.transcripts[key]?.runs.flatMap((run) => run.steps).find((step) => step.id === stepId),
      );
      expect(step.argsText).toBeNull();
      // Raw names what Readable reads the command from.
      if (kind === "command" && read?.status === "available") {
        // What the engine says the command does stands beside it, and never in Raw.
        const { does, ...given } = step.args as Record<string, unknown>;
        expect(callArgs(read.raw) ?? {}).toEqual(given);
        expect(does).toEqual(title === "cat AGENTS.md" ? { reads: title } : undefined);
      }
    },
  );

  it("#6966: a refused app's step says what went wrong, and only Raw what the bot was told to do", async () => {
    const told = "Give exactly one of jsx, html, path or edits.";
    const input = { name: "Water" };
    const { me, key } = await task([{ type: "tool", id: "make", tool: "make_app", input }, ...SAY]);
    const step = await until(me.client, (state) =>
      state.transcripts[key]?.runs
        .flatMap((run) => run.steps)
        .find(({ status }) => status === "failed"),
    );
    expect(step).toMatchObject({
      engineTool: "make_app",
      result: {
        text: "The bot left out something the app needs, or gave something that doesn't fit.",
      },
    });
    expect(JSON.stringify([me.client.record(key), me.client.state])).not.toContain(told);
    const read = await me.apply({ type: "readStepRaw", key, stepId: step.id });
    expect(read).toMatchObject({
      ...{ status: "available", raw: { call: { input }, result: told } },
    });
  });

  it("#5760: reads the call of the run named, when two runs use one id; without a run, the first", async () => {
    const long = (word: string) => `${word} `.repeat(5_000).trim();
    const turn = (word: string): ScriptStep[] => [
      {
        type: "work",
        id: "call_1",
        kind: "command",
        title: `cat ${word}.md`,
        input: { command: `cat ${word}.md` },
        detail: long(word),
        status: "completed",
      },
      ...SAY,
    ];
    const { me, key } = await task(turn("beds"), [turn("paths")]);
    const ended = (count: number) =>
      until(me.client, () => {
        const turns = me.client.record(key)?.turns.filter((each) => each.status === "finished");
        return turns?.length === count ? turns : undefined;
      });
    await ended(1);
    await me.apply({ type: "sendMessage", key, text: "More", mode: "auto", attachmentIds: [] });
    const runs = (await ended(2)).map((each) => each.id);
    // Both runs hold a step of that one id, neither with its payload.
    const steps = me.client.state.transcripts[key]!.runs.map((run) => [run.id, run.steps] as const);
    expect(steps.map(([id]) => id)).toEqual(runs);
    const stepId = steps[0]![1][0]!.id;
    for (const [, each] of steps) expect(each).toMatchObject([{ id: stepId, raw: null }]);
    const read = (runId?: string) =>
      me.apply({ type: "readStepRaw", key, stepId, ...(runId === undefined ? {} : { runId }) });
    const whole = (runId: string, word: string) => ({
      status: "available",
      raw: { runId, call: { input: { command: `cat ${word}.md` } }, result: long(word) },
    });
    expect(await read(runs[1])).toMatchObject(whole(runs[1]!, "paths"));
    expect(await read(runs[0])).toMatchObject(whole(runs[0]!, "beds"));
    expect(await read()).toMatchObject(whole(runs[0]!, "beds"));
    expect(await read("another-run")).toBeNull();
  });

  it("F-093: shows the call's input and folder as the agent gave them, sent once (#2420)", async () => {
    const input = { command: "ls -la", cwd: "/work/otto" };
    const step = { type: "work", id: "w1", kind: "command", title: "ls -la", input } as const;
    const work: ScriptStep[] = [
      { ...step, status: "running" },
      { ...step, detail: "a.txt", status: "completed" },
      ...SAY,
    ];
    const { e, me, key } = await task(work);
    const item = await until(me.client, () =>
      me.client.record(key)?.items.find((each) => each.status === "completed"),
    );
    const read = await me.apply({ type: "readStepRaw", key, stepId: `tool:${item.id}` });
    expect(read).toEqual({
      status: "available",
      raw: {
        source: "history",
        runId: item.turnId,
        call: { kind: "command", title: "ls -la", input },
        result: "a.txt",
      },
    });
    // The program gave it twice; the record and every follower get it once.
    await e.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const events = db
      .prepare("SELECT payload_json FROM events WHERE kind = 'item.changed'")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)) as Record<string, unknown>);
    db.close();
    expect(events.map((event) => [event.status, event.input])).toEqual([
      ["running", input],
      ["completed", undefined],
    ]);
  });

  it("F-093: keeps no input for a file change: its paths and contents stay out (#2420)", async () => {
    const work: ScriptStep[] = [
      {
        type: "work",
        id: "w1",
        kind: "file_change",
        title: "a.ts",
        input: { file_path: "/work/otto/a.ts", content: "export {};" },
        changes: [{ path: "a.ts", kind: "made" }],
        status: "completed",
      },
      ...SAY,
    ];
    const { me, key } = await task(work);
    const item = await until(me.client, () => me.client.record(key)?.items[0]);
    const read = await me.apply({ type: "readStepRaw", key, stepId: `tool:${item.id}` });
    expect(read).toMatchObject({ status: "available", raw: { call: { kind: "file_change" } } });
    expect(JSON.stringify(read)).not.toContain("/work/otto");
    expect(JSON.stringify(read)).not.toContain("export {}");
  });

  it("F-093: says an input too long to keep was cut, and shows the command line (#2420)", async () => {
    const command = `echo ${"x".repeat(ITEM_INPUT_MAX_BYTES)}`;
    const work: ScriptStep[] = [
      {
        type: "work",
        id: "w1",
        kind: "command",
        title: command,
        input: { command },
        status: "completed",
      },
      ...SAY,
    ];
    const { me, key } = await task(work);
    const item = await until(me.client, () => me.client.record(key)?.items[0]);
    const read = await me.apply({ type: "readStepRaw", key, stepId: `tool:${item.id}` });
    expect(read).toEqual({
      status: "cut-by-gateway",
      raw: {
        source: "history",
        runId: item.turnId,
        call: { kind: "command", title: command, arguments: { command } },
        result: null,
      },
      receivedChars: 0,
      reason:
        "The engine keeps a call's input up to 64 KB. This call's input was longer, so it isn't here.",
    });
  });
});
