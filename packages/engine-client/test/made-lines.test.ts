// A bot's own lines in its task on the engine: "<Maker> made <New bot>." with Open and Undo, and its
// own rename with Undo, drawn in place from the record, and Undo of a bot it deleted. Against a real engine in this process with
// the scripted agent, whose turn calls the engine's tool as the bot's agent would.
import type { ScriptStep } from "@clawtrate/agents";
import {
  botMainConversation,
  CHANGED_WHILE_CHOOSING,
  noDesktopUpdates,
  setupMessage,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineLine as Line,
} from "@clawtrate/core";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { openMadeBot } from "../../ui/src/bots/NewBotLine.tsx";
import {
  MADE_SETUP_ASK,
  QUIET_SETUP_ASK,
  setSetupAskHandler,
  type SetupAsk,
} from "../../ui/src/bots/setup-ask.ts";
import { EngineLine } from "../../ui/src/EngineLine.tsx";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** Longer than two lines of the line, and than the 300 characters the line keeps. */
const JOB = `Finds flights for the trips I plan. ${"Checks every airline and the dates around. ".repeat(8)}Then says which is best.`;

/** A turn held until the test lets it go, the time to call a tool as its agent. */
function held() {
  const gates: (() => void)[] = [];
  const clock = { sleep: () => new Promise<void>((resolve) => gates.push(resolve)) };
  const release = () => gates.splice(0).forEach((open) => open());
  const turn: ScriptStep[] = [
    { type: "pause", ms: 1 },
    { type: "say", pieces: ["Done."] },
  ];
  return { clock, release, turns: [turn, turn, turn] };
}

/** Ada, her main task open, and a way to run a turn there whose agent calls one tool. */
async function ada() {
  const { clock, release, turns } = held();
  const started = await engine(turns, { agent: { clock } });
  const me = await peer(started.address);
  const adaId = await bot(me, "Ada", undefined, "full");
  const key = botMainConversation(adaId, me.client.state.tasksByBot[adaId] ?? []).key;
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  /** The person asks; the agent calls `tool` with `args` in that turn, then ends it. */
  const turnCalling = async (tool: string, args: Record<string, string>) => {
    const runs = me.client.state.transcripts[key]?.runs.length ?? 0;
    await me.apply({ type: "sendMessage", key, text: "Please.", mode: "auto", attachmentIds: [] });
    await until(me.client, (state) => state.transcripts[key]?.runs[runs]?.state === "running");
    const tools = started.agent.opened.at(-1)?.toolServer;
    if (tools === undefined) throw new Error("no tool server was given");
    const answered = await fetch(tools.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tools.bearerToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool, arguments: args },
      }),
    });
    const { result } = (await answered.json()) as { result: { isError?: boolean } };
    expect(result.isError).toBeUndefined();
    release();
    await until(me.client, (state) => state.transcripts[key]?.runs[runs]?.state === "completed");
  };
  /** Ada makes Scout; the line's item once it shows. */
  const make = async () => {
    await turnCalling("make_bot", { name: "Scout", job: JOB });
    return lineOf(me, key, "bot-made");
  };
  return { started, me, adaId, key, turnCalling, make };
}

/** The first line of `kind` the task shows, once it does. */
async function lineOf<K extends Line["kind"]>(me: Peer, key: string, kind: K) {
  const item = await until(me.client, (state) =>
    state.transcripts[key]?.items.find((each) => each.engineLine?.kind === kind),
  );
  return item.engineLine as Extract<Line, { kind: K }>;
}

/** A bridge over the viewer's state as it is now. */
function bridgeOf(state: ClawtrateState, invoke: ClawtrateBridge["invoke"]): ClawtrateBridge {
  const refuse = () => Promise.reject(new Error("not in this test"));
  return {
    desktopUpdates: noDesktopUpdates,
    info: { kind: "desktop", version: "test" },
    getState: () => state,
    subscribe: () => () => {},
    send: refuse,
    invoke,
    attach: refuse,
  };
}

/** The line as the conversation draws it in Ada's task: its words, then its buttons. */
function drawn(state: ClawtrateState, line: Line) {
  const markup = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: bridgeOf(state, () => Promise.reject(new Error("not in this test"))),
      children: createElement(EngineLine, { line, bot: "Ada" }),
    }),
  );
  const text = (html: string) =>
    html
      .replace(/<[^>]+>/g, "")
      .replace(/&#x27;/g, "'")
      .trim();
  const buttons = [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]!));
  return { words: text(markup.replace(/<button.*<\/button>/s, "")), buttons, markup };
}

describe("the line a bot made a bot, on the engine", () => {
  it("shows in place with the maker's and the new bot's names and the job cut, with Open and Undo and no Close", async () => {
    const { me, key, make } = await ada();
    const line = await make();
    const items = me.client.state.transcripts[key]!.items;
    // The person's message, the line, then the reply: the line is where the record has it.
    expect(items.map((item) => item.role)).toEqual(["user", "system", "assistant"]);
    expect(items[1]!.blocks).toEqual([]);
    expect(line.jobCut).toBe(true);
    expect(line.job.length).toBeLessThanOrEqual(300);
    const { words, buttons, markup } = drawn(me.client.state, line);
    expect(words).toBe(`Ada made Scout.${line.job}…`);
    expect(markup).toContain('class="made-line-job"');
    expect(buttons).toEqual(["Open", "Undo"]);
    expect(markup).not.toContain('aria-label="Close"');
  });

  it("offers no Undo to a viewer who can't manage", async () => {
    const { me, make } = await ada();
    const line = await make();
    const state = me.client.state;
    const viewer = { ...state, connection: { ...state.connection, canManage: false } };
    expect(drawn(viewer, line).buttons).toEqual(["Open"]);
  });

  it("removes the bot with Undo, and the line then says so from the record, on a second client too", async () => {
    const { started, me, key, make } = await ada();
    const line = await make();
    const other = await peer(started.address);
    await connected(other.client);
    await other.apply({ type: "openSession", key });
    await lineOf(other, key, "bot-made");

    await me.apply({ type: "undoNewBot", run: line.makeId, stamp: stamp(me.client) });
    expect(me.client.state.bots.map((each) => each.name)).toEqual(["Ada"]);
    for (const viewer of [me, other]) {
      const undone = await until(viewer.client, (state) => {
        const shown = state.transcripts[key]?.items.find((each) => each.engineLine)?.engineLine;
        return shown?.kind === "bot-made" && shown.undone ? shown : null;
      });
      expect(drawn(viewer.client.state, undone)).toMatchObject({
        words: "Scout was removed.",
        buttons: [],
      });
    }
  });

  it("is refused once a person used the bot, in the engine's words, and the line stays", async () => {
    const { me, key, make } = await ada();
    const line = await make();
    await me.client.command("task.create", { botId: line.botId, title: "Trip" });

    await expect(
      me.apply({ type: "undoNewBot", run: line.makeId, stamp: stamp(me.client) }),
    ).rejects.toThrow(
      "Scout has been used since it was made, so this can't be undone. Remove it instead.",
    );
    const shown = await lineOf(me, key, "bot-made");
    expect(shown.undone).toBe(false);
    expect(me.client.state.bots.map((each) => each.name)).toEqual(["Ada", "Scout"]);
  });

  it("sends nothing for an Undo held to an earlier connection", async () => {
    const { started, me, key, make } = await ada();
    const line = await make();
    const earlier = stamp(me.client);
    me.client.disconnect();
    await me.client.connect({ url: started.address });
    await connected(me.client);
    await me.apply({ type: "openSession", key });

    await expect(
      me.apply({ type: "undoNewBot", run: line.makeId, stamp: earlier }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    const sent = me.sockets.flatMap((socket) => socket.sent);
    expect(sent.filter((frame) => frame.kind === "bot.make.undo")).toEqual([]);
  });

  it("opens with the ask to set up, that sentence alone, and the whole job read from the bot", async () => {
    const { me, make } = await ada();
    const line = await make();
    const asks: SetupAsk[] = [];
    const forget = setSetupAskHandler((ask) => asks.push(ask));
    try {
      await openMadeBot(
        { invoke: (command) => me.apply(command) },
        line.botId,
        "unused",
        null,
        () => true,
      );
    } finally {
      forget();
    }
    expect(asks).toEqual([
      { botId: line.botId, text: QUIET_SETUP_ASK, stamp: null, state: "unasked", job: JOB },
    ]);
    // The phone's, as it was.
    expect(MADE_SETUP_ASK).toBe("Set yourself up for the job you were made for.");
  });

  it("#8383: leaving the chat while a new bot’s job is read opens neither its setup prompt nor its chat", async () => {
    const job = Promise.withResolvers<{ job: string }>();
    const bridge = { invoke: () => job.promise } as unknown as Pick<ClawtrateBridge, "invoke">;
    const asks: SetupAsk[] = [];
    const forget = setSetupAskHandler((ask) => asks.push(ask));
    const opened: string[] = [];
    try {
      let here = true;
      const opening = openMadeBot(
        bridge,
        "scout",
        "main",
        (bot) => opened.push(bot),
        () => here,
      );
      here = false;
      job.resolve({ job: JOB });
      await opening;
      expect(asks).toEqual([]);
      expect(opened).toEqual([]);
    } finally {
      forget();
    }
  });

  it("leaves a gateway's ask as it was: the job in it, cut to 400 characters", () => {
    const long = "Finds flights. ".repeat(100).trim();
    expect(setupMessage(long)).toBe(
      `What you're for: ${long.slice(0, 400).trim()}\n\nPlease set yourself up for this. Say back in a few lines what you understood, ask me what you still need to know, and keep your job in your own files.`,
    );
  });
});

describe("a bot's own rename on the engine", () => {
  it("shows Undo, which puts the old name back, and the line then says so", async () => {
    const { me, adaId, key, turnCalling } = await ada();
    await turnCalling("rename_bot", { name: "Bea" });
    const line = await lineOf(me, key, "bot-renamed");
    await until(me.client, (state) => state.bots.find((each) => each.id === adaId)?.renameId);
    expect(drawn(me.client.state, line)).toMatchObject({
      words: "Ada renamed itself to Bea.",
      buttons: ["Undo: back to Ada"],
    });

    await me.apply({
      type: "undoBotName",
      botId: adaId,
      run: line.renameId,
      from: line.from,
      stamp: stamp(me.client),
    });
    expect(me.client.state.bots.find((each) => each.id === adaId)?.name).toBe("Ada");
    const undone = await until(me.client, (state) => {
      const shown = state.transcripts[key]?.items.find((each) => each.engineLine)?.engineLine;
      return shown?.kind === "bot-renamed" && shown.undone ? shown : null;
    });
    expect(drawn(me.client.state, undone)).toMatchObject({ words: "Back to Ada.", buttons: [] });
  });

  it("offers no Undo once another change came after it", async () => {
    const { me, adaId, key, turnCalling } = await ada();
    await turnCalling("rename_bot", { name: "Bea" });
    const line = await lineOf(me, key, "bot-renamed");
    await me.apply({
      type: "renameBot",
      botId: adaId,
      name: "Cleo",
      seen: "Bea",
      stamp: stamp(me.client),
    });
    await until(me.client, (state) => state.bots.find((each) => each.name === "Cleo"));
    expect(drawn(me.client.state, line).buttons).toEqual([]);
  });
});

describe("a bot a bot deleted, on the engine", () => {
  it("#3873: Undo resolves once the bot is back, and says why while its folder can't be", async () => {
    const { started, me, adaId, key, turnCalling } = await ada();
    const scout = await bot(me, "Scout");
    const called = turnCalling("delete_bot", { bot: "Scout" });
    const card = await until(me.client, (state) =>
      state.transcripts[key]?.approvals.find((each) => each.status === "pending"),
    );
    await me.apply({
      type: "resolveApproval",
      key,
      approvalId: card.id,
      decision: "allow-once",
      expiresInDays: null,
    });
    await called;
    const names = () => me.client.state.bots.map((each) => each.name);
    const line = () =>
      me.client.state.transcripts[key]!.items.find((each) => each.settingChange !== undefined)!;
    expect(names()).toEqual(["Ada"]);
    expect(line().blocks).toMatchObject([{ kind: "text", text: "Ada deleted Scout." }]);
    const { changeId } = line().settingChange!;
    const undo = () => me.apply({ type: "undoSetting", changeId, stamp: stamp(me.client) });

    const place = join(started.home, "bots", scout);
    mkdirSync(place);
    await expect(undo()).rejects.toMatchObject({
      message: `Another folder called ${scout} is in its place. Move or rename that folder, then try again.`,
      kind: "undo-unfinished",
    });
    expect(names()).toEqual(["Ada"]);
    expect(line().settingChange).toMatchObject({ undone: false, replaced: false });
    rmSync(place, { recursive: true });
    await me.client.command("bot.rename", { botId: adaId, name: "Scout" });
    await until(me.client, () => names()[0] === "Scout");
    await expect(undo()).rejects.toMatchObject({
      message: "Another bot is called Scout now. Rename it first, then press Undo.",
      kind: "undo-unfinished",
    });
    await me.client.command("bot.rename", { botId: adaId, name: "Ada" });
    await until(me.client, () => names()[0] === "Ada");
    await undo();
    expect(names()).toEqual(["Ada", "Scout"]);
    await until(me.client, () => line().settingChange!.undone);
    expect(line().blocks).toMatchObject([{ kind: "text", text: "Scout is back." }]);
  });
});
