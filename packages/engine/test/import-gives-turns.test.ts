// While chats are brought over, everything else of the engine goes on between two of them: the
// person sees how far it is, a Stop is heard, and other bots answer. A chat itself is whole before
// anybody can write in it. Nothing here measures time: each check is the order things came in.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { agentDatabase, message, write, writeChat } from "../../import/test/make-home.ts";
import {
  botEffectHandlers,
  CHAT_BATCH_MESSAGES,
  checkBots,
  createBotResolver,
  createTurnRunner,
  importEffectHandlers,
  importReaders,
  Live,
  type ImportRow,
  type StoredEvent,
} from "../src/index.ts";
import { openTestRecord } from "./helpers.ts";
import { owner, serve } from "./socket.ts";

/** Enough chats that what comes in with the first is long settled before the last. */
const CHATS = 30;
/** The main chat's messages: three pages of them. */
const MAIN = CHAT_BATCH_MESSAGES * 2 + 20;

/** A made-up home of one bot, Pebble: `CHATS` short chats, then its long main chat, the newest. */
function madeHome(): string {
  const root = tempDir("oc-many-");
  const dir = join(root, ".openclaw");
  const entries = { main: { default: true, identity: { name: "Pebble" } } };
  write(
    join(dir, "openclaw.json"),
    JSON.stringify({ meta: { lastTouchedVersion: "2026.11.13" }, agents: { entries } }),
  );
  write(join(dir, "workspace/AGENTS.md"), "# Pebble\n");
  const db = agentDatabase(join(dir, "agents/main/agent/openclaw-agent.sqlite"));
  const rows = (count: number, name: string) =>
    Array.from({ length: count }, (_, n) => ({
      seq: n + 1,
      event: message(`m${n}`, n % 2 ? "assistant" : "user", `${name} ${n}`),
    }));
  db.exec("BEGIN");
  for (let n = 0; n < CHATS; n++) {
    const windows = [{ id: `s-${n}`, rows: rows(2, `Chat ${n}, line`) }];
    writeChat(db, `agent:main:telegram:direct:${n}`, { label: `Chat ${n}` }, windows, n + 1);
  }
  writeChat(db, "agent:main:main", {}, [{ id: "s-main", rows: rows(MAIN, "Main") }], CHATS + 10);
  db.exec("COMMIT");
  db.close();
  return root;
}

/** An engine with a bot of its own, Scout, that answers, and the person's app connected to it. */
async function engine(clock: "goes on" | "stands still" = "goes on") {
  const importFrom = { home: madeHome(), env: {} };
  const home = tempDir("engine-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const record = openTestRecord(join(home, "record.sqlite"), { newId: randomUUID });
  checkBots({ record, botsRoot });
  const say = (text: string) => [{ type: "say" as const, pieces: [text] }];
  const agent = new ScriptedAgent({ turns: [say("Here I am."), say("Still here.")] });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot, rules: "" }),
    live: new Live(),
    clock: {
      now: Date.now,
      after(ms: number, fn: () => void) {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    },
  });
  onTestFinished(() => runner.close());
  // The import's own clock goes on by itself, so each look at it finds the next counts due. It stays
  // behind the worker's, which would wait for work asked for at a time still to come.
  let tick = Date.now() - 86_400_000;
  const step = clock === "goes on" ? 1000 : 0;
  const options = { record, botsRoot, importFrom, engineHome: home, now: () => (tick += step) };
  const worker = record.startWorker({
    handlers: {
      ...runner.handlers,
      ...botEffectHandlers(record, botsRoot),
      ...importEffectHandlers(options),
    },
  });
  const readers = importReaders(options);
  const server = await serve(record, { readers });
  const peer = await owner(server.port);
  const commit = (kind: string, payload: object) =>
    record.commit({ id: randomUUID(), kind, payload: payload as never, at: Date.now() }).receipt;
  commit("bot.create", { name: "Scout", job: "", agent: "codex", permissions: "full" });
  await worker.drain();
  const scout = record.shell().bots[0]!.id;
  const mainOf = (botId: string) =>
    record.shell().tasks.find((task) => task.botId === botId && task.isMain)!.id;

  const read = (kind: string, payload: object) =>
    (readers[kind]!(payload as never) as { value: unknown }).value;
  const start = () => {
    const [found] = (read("import.homes", {}) as { homes: { id: string }[] }).homes;
    const { bots } = read("import.preview", { home: found!.id }) as { bots: { source: string }[] };
    const payload = { home: found!.id, bots: bots.map((bot) => bot.source), agent: "codex" };
    return commit("import.start", payload).made[0]!;
  };
  const result = (importId: string) => read("import.result", { importId }) as ImportRow;
  /** What the person's app sends, over its connection. */
  const send = (kind: string, payload: object) =>
    peer.send({ t: "command", id: randomUUID(), kind, payload });
  /** Runs `then` once, right after the first chat of the import is whole. */
  const afterFirstChat = (then: () => void) => {
    const stop = record.subscribe((event: StoredEvent) => {
      if (event.kind !== "message.sent" || !isLine(event)) return;
      stop();
      then();
    });
  };
  const isLine = ({ payload }: StoredEvent) =>
    (payload.line as { kind?: string } | undefined)?.kind === "fresh-start";
  return { record, worker, peer, scout, mainOf, start, result, send, commit, afterFirstChat };
}

describe("while many chats are brought over", () => {
  it("#5873: the app is told how far it is, and a Stop pressed then ends it there", async () => {
    const e = await engine();
    e.peer.send({ t: "follow", stream: "shell" });
    const importId = e.start();
    const over = e.worker.drain().then(() => undefined);
    const seen = (async () => {
      for (;;) {
        const { import: running } = (await e.peer.next()) as {
          import?: { chats: { done: number } };
        };
        if ((running?.chats.done ?? 0) > 0) return running!.chats.done;
      }
    })();
    // Told while it runs: before it, the import would have ended first.
    expect(await Promise.race([seen, over])).toBeGreaterThan(0);
    e.send("import.stop", { importId });
    await over;
    const { status, progress, bots } = e.result(importId);
    expect(status).toBe("stopped");
    expect(progress.chats.done).toBeLessThan(CHATS + 1);
    expect(bots[0]!.came.chats).toBe(progress.chats.done);
    // What came before the Stop is whole, and the next one brings the rest, once.
    const again = e.start();
    await e.worker.drain();
    expect(e.result(again)).toMatchObject({ status: "done" });
    const { tasks } = e.record.shell();
    expect(tasks.filter((task) => task.title.startsWith("Chat "))).toHaveLength(CHATS);
  });

  it("#5873: the app isn't sent its whole list again for each chat, only with the counts", async () => {
    const e = await engine("stands still");
    e.peer.send({ t: "follow", stream: "shell" });
    const listed: number[] = [];
    let isOver = false;
    const seen = (async () => {
      while (!isOver) {
        const { tasks, import: running } = (await e.peer.next()) as {
          tasks: { title: string }[];
          import?: object;
        };
        const chats = tasks.filter((task) => task.title.startsWith("Chat ")).length;
        listed.push(chats);
        isOver = chats > 0 && running === undefined;
      }
    })();
    e.start();
    await e.worker.drain();
    await seen;
    // No counts came due: every list with a chat in it was sent with the bot or the import over.
    expect(new Set(listed.filter((chats) => chats > 0))).toEqual(new Set([CHATS]));
  });

  it("#5873: another bot answers before it is over", async () => {
    const e = await engine();
    const scouts = e.mainOf(e.scout);
    e.afterFirstChat(() => e.send("message.send", { taskId: scouts, text: "Are you there?" }));
    const order: string[] = [];
    e.record.subscribe((event) => {
      if (event.kind === "turn.ended" && event.taskId === scouts) order.push("answered");
      if (event.kind === "import.ended") order.push("over");
    });
    const importId = e.start();
    await e.worker.drain();
    expect(order).toEqual(["answered", "over"]);
    const { status, bots } = e.result(importId);
    expect(status).toBe("done");
    expect(bots[0]!.came.chats).toBe(CHATS + 1);
    const said = e.record.snapshot(scouts).messages.map((each) => each.text);
    expect(said).toEqual(["Are you there?", "Here I am."]);
  });

  it("#5873: a chat is whole before anything written in it, and its main chat comes first", async () => {
    const e = await engine();
    // Sent into the bot's main task as its first chat begins to come over, whichever that is.
    const stop = e.record.subscribe((event) => {
      if (event.kind !== "import.main" && event.kind !== "import.task") return;
      stop();
      const pebble = e.record.view((state) => state.task(event.taskId!))!.botId;
      e.send("message.send", { taskId: e.mainOf(pebble), text: "Good morning!" });
    });
    const importId = e.start();
    await e.worker.drain();
    const { status, bots } = e.result(importId);
    expect(status).toBe("done");
    const { messages } = e.record.snapshot(e.mainOf(bots[0]!.botId!));
    const texts = messages.map((each) => each.text);
    // The snapshot's last page: the end of what was brought over, its line, then what was said here.
    const line = messages.findIndex((each) => each.role === "system");
    expect(texts.slice(line - 1, line)).toEqual([`Main ${MAIN - 1}`]);
    expect(texts.slice(line + 1)).toEqual(["Good morning!", "Here I am."]);
  });

  it("#5873: a bot deleted meanwhile gets nothing more, and says so once", async () => {
    const e = await engine();
    let pebble = "";
    e.afterFirstChat(() => {
      pebble = e.record.shell().bots.find((bot) => bot.name === "Pebble")!.id;
      e.send("bot.remove", { botId: pebble });
    });
    const importId = e.start();
    await e.worker.drain();
    const { status, bots } = e.result(importId);
    expect(status).toBe("done");
    expect(e.record.view((state) => state.bot(pebble))?.status).toBe("removed");
    expect(bots[0]!.left).toEqual({ botRemoved: 1 });
    expect(bots[0]!.came.chats).toBeLessThan(CHATS + 1);
    // Brought over again, it is a bot of its own with every chat.
    const again = e.start();
    await e.worker.drain();
    const [fresh] = e.result(again).bots;
    expect(fresh).toMatchObject({ made: true, came: { chats: CHATS + 1 }, left: {} });
    expect(fresh!.botId).not.toBe(pebble);
  });

  it("#5873: Undo of a chat waits for the end, and leaves one renamed meanwhile", async () => {
    const e = await engine();
    // Pebble is here with its main chat; the rest comes with the import that is watched.
    e.afterFirstChat(() => e.commit("import.stop", { importId: first }));
    const first = e.start();
    await e.worker.drain();
    expect(e.result(first)).toMatchObject({ status: "stopped", bots: [{ came: { chats: 1 } }] });

    let renamed = "";
    let early: string | null = "";
    e.afterFirstChat(() => {
      renamed = e.record.shell().tasks.find((task) => task.title === "Chat 0")!.id;
      early = e.commit("import.undo.task", { importId, taskId: renamed }).error;
      e.send("task.rename", { taskId: renamed, title: "Mine now" });
    });
    const importId = e.start();
    await e.worker.drain();
    expect(early).toBe("That import is still running.");
    const added = Object.keys(e.result(importId).bots[0]!.added!);
    expect(added).toHaveLength(CHATS);
    const undone = added.map((taskId) => e.commit("import.undo.task", { importId, taskId }).error);
    expect(undone.filter((error) => error !== null)).toEqual([
      "That chat changed after it was brought over.",
    ]);
    const kept = e.record.shell().tasks.filter((task) => !task.isMain);
    expect(kept.map((task) => [task.id, task.title])).toEqual([[renamed, "Mine now"]]);
  });
});
