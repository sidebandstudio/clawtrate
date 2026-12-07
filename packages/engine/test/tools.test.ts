import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  MAX_BOT_CHAIN,
  MAX_TASKS_PER_TURN,
  TASK_FILE_CHUNK_BYTES,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
  type ToolEndpoint,
} from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, rawRequest, serve, type Frame } from "./socket.ts";

/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

/** Resolves with the first committed event that matches. */
const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/**
 * A record with two ready bots, Ada and Bo, in a bots folder, a turn runner whose scripted agent
 * holds each turn until `release`, the tool endpoint on the engine's server, and a worker.
 */
async function engine(options: { listening?: boolean } = {}) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  let released = false;
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 10 }, () => HOLD),
    clock: {
      sleep: () =>
        released ? Promise.resolve() : new Promise<void>((resolve) => held.push(resolve)),
    },
  });
  const home = tempDir("engine-home-");
  const endpoint = createToolEndpoint({ record, botsRoot: root, home, clock });
  onTestFinished(() => endpoint.close());
  // Each answered request, so a test can wait until the endpoint has seen a call end.
  const closed: Promise<void>[] = [];
  const tools: ToolEndpoint = {
    ...endpoint,
    handle(request, response: ServerResponse) {
      closed.push(new Promise((resolve) => response.once("close", () => setImmediate(resolve))));
      endpoint.handle(request, response);
    },
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
    live: new Live(),
    clock,
    tools,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(root), ...runner.handlers },
    now: clock.now,
  });
  const server = await serve(record, { tools, clock, readers: endpoint.readers() });
  if (options.listening === false) await server.close();
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  for (const name of ["Ada", "Bo"]) commit("bot.create", { name, job: "", agent: "codex" });
  await worker.drain();

  /** A task of the bot with a turn running, held, and its session's token. */
  const working = async (botId = "ada") => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
    const opened = agent.opened.length;
    const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
    commit("message.send", { taskId, text: "Hello" });
    await began;
    const input = agent.opened[opened];
    if (input?.toolServer === undefined) throw new Error("no tool server was given");
    return { taskId, input, token: input.toolServer.bearerToken, url: input.toolServer.url };
  };

  /** An MCP client of the endpoint with `token`. */
  const client = async (token: string) => {
    const mcp = new Client({ name: "test", version: "1" });
    const url = new URL(`http://127.0.0.1:${server.port}/mcp`);
    const headers = { Authorization: `Bearer ${token}` };
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    onTestFinished(() => mcp.close());
    const call = async (name: string, args: Frame) => {
      const result = await mcp.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { text, error: result.isError === true };
    };
    return { mcp, call };
  };

  const release = () => {
    released = true;
    for (const resolve of held.splice(0)) resolve();
  };

  /** The token of the session the task's first turn opened, once it runs. */
  const sessionOf = async (taskId: string) => {
    await vi.waitFor(() => expect(record.snapshot(taskId).turns[0]?.status).toBe("running"));
    return String(agent.opened.at(-1)?.toolServer?.bearerToken);
  };

  return {
    path,
    record,
    root,
    home,
    agent,
    server,
    worker,
    commit,
    working,
    client,
    release,
    closed,
    sessionOf,
  };
}

const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

const post = (port: number, headers: Record<string, string>) =>
  fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: LIST,
  });

const raw = (port: number, headers: string) =>
  rawRequest(
    port,
    `POST /mcp HTTP/1.1\r\n${headers}Content-Type: application/json\r\n` +
      "Accept: application/json, text/event-stream\r\n" +
      `Content-Length: ${LIST.length}\r\nConnection: close\r\n\r\n${LIST}`,
  );

describe("tools for agents", () => {
  it("answers only a live session's token, never a page, and keeps the token out of the record", async () => {
    const logged = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const e = await engine();
    const watcher = await owner(e.server.port);
    watcher.send({ t: "follow", stream: "shell" });
    const { taskId, input, token } = await e.working();
    watcher.send({ t: "follow", stream: "task", taskId });
    expect(input.secrets).toContain(token);
    expect(input.instructions).toContain("ask_question");

    expect((await post(e.server.port, {})).status).toBe(401);
    expect(
      (await post(e.server.port, { Authorization: "Bearer wrong-token-0123456789" })).status,
    ).toBe(401);
    const answered = await post(e.server.port, { Authorization: `Bearer ${token}` });
    expect(answered.status).toBe(200);
    expect(await answered.text()).toContain("ask_question");

    const host = `Host: 127.0.0.1:${e.server.port}\r\nAuthorization: Bearer ${token}\r\n`;
    expect(
      await raw(e.server.port, `${host}Origin: http://127.0.0.1:${e.server.port}\r\n`),
    ).toMatch(/^HTTP\/1\.1 403/);
    expect(
      await raw(
        e.server.port,
        `Host: evil.example:${e.server.port}\r\nAuthorization: Bearer ${token}\r\n`,
      ),
    ).toMatch(/^HTTP\/1\.1 403/);

    // The session closes with its task: its token is dead.
    e.commit("task.delete", { taskId });
    await e.worker.drain();
    expect((await post(e.server.port, { Authorization: `Bearer ${token}` })).status).toBe(401);

    await e.server.close();
    const stored = ["", "-wal"]
      .map((suffix) => `${e.path}${suffix}`)
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file).toString("latin1"))
      .join("");
    expect(stored).not.toContain(token);
    expect(JSON.stringify(e.record.eventsAfter(0))).not.toContain(token);
    expect(JSON.stringify(e.record.shell())).not.toContain(token);
    expect(watcher.texts.join("")).not.toContain(token);
    for (const spy of logged) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(token);
      spy.mockRestore();
    }
  });

  it("renames its own bot, with a line and an undo that holds only until the next rename", async () => {
    const e = await engine();
    const { taskId, token } = await e.working();
    const { call } = await e.client(token);
    const peer = await owner(e.server.port);
    const bot = (id: string) => e.record.shell().bots.find((each) => each.id === id);
    // The turn is held, so the bot's own file work is waited for, not the worker's.
    const settled = () => until(e.record, (event) => event.kind === "bot.settled");

    // Another bot named in the arguments is not who it acts on.
    expect(await call("rename_bot", { name: "Nova", botId: "bo" })).toEqual({
      text: "Your name is now Nova.",
      error: false,
    });
    expect(bot("ada")).toMatchObject({ name: "Nova", nameBy: "bot", previousName: "Ada" });
    expect(bot("bo")?.name).toBe("Bo");
    expect(e.record.snapshot(taskId).messages.at(-1)).toMatchObject({
      role: "system",
      text: "Ada renamed itself Nova.",
    });

    const renameId = bot("ada")?.renameId;
    let saved = settled();
    peer.send({
      t: "command",
      id: "undo-1",
      kind: "bot.rename.undo",
      payload: { botId: "ada", renameId },
    });
    expect(await peer.next()).toMatchObject({ t: "result", ok: true });
    await saved;
    expect(bot("ada")).toMatchObject({ name: "Ada", previousName: null });

    // Renamed by the bot, then by the person: the bot's rename can no longer be undone.
    await call("rename_bot", { name: "Nova" });
    const second = bot("ada")?.renameId;
    saved = settled();
    peer.send({
      t: "command",
      id: "rename-1",
      kind: "bot.rename",
      payload: { botId: "ada", name: "Ida" },
    });
    expect(await peer.next()).toMatchObject({ t: "result", ok: true });
    await saved;
    peer.send({
      t: "command",
      id: "undo-2",
      kind: "bot.rename.undo",
      payload: { botId: "ada", renameId: second },
    });
    expect(await peer.next()).toMatchObject({ t: "result", ok: false });
    expect(bot("ada")).toMatchObject({ name: "Ida", nameBy: "person", previousName: "Nova" });
  });

  it("returns the person's answer to a question, and a dropped call's answer comes as a message", async () => {
    const e = await engine();
    const { taskId, token } = await e.working();
    const asked = () =>
      until(e.record, (event) => event.kind === "request.changed" && event.taskId === taskId);
    const answer = (request: StoredEvent, optionId: string) =>
      e.commit("request.answer", {
        turnId: request.payload.turnId,
        requestId: request.payload.requestId,
        answer: { optionId },
      });

    const { call } = await e.client(token);
    let opened = asked();
    const reply = call("ask_question", { question: "Tea or coffee?", options: ["Tea", "Coffee"] });
    const first = await opened;
    expect(first.payload).toMatchObject({
      kind: "question",
      prompt: "Tea or coffee?",
      options: [
        { id: "option-1", label: "Tea" },
        { id: "option-2", label: "Coffee" },
      ],
    });
    expect(e.record.snapshot(taskId).task?.status).toBe("waiting");
    answer(first, "option-2");
    expect(await reply).toEqual({ text: "Coffee", error: false });

    // The agent stops waiting: the question stays open.
    const dropped = await e.client(token);
    opened = asked();
    void dropped
      .call("ask_question", { question: "Which day?", options: ["Monday"] })
      .catch(() => {});
    const second = await opened;
    const ended = e.closed.at(-1);
    await dropped.mcp.close();
    await ended;
    expect(e.record.snapshot(taskId).requests.at(-1)?.status).toBe("open");

    answer(second, "option-1");
    e.release();
    await e.worker.drain();
    const { messages, turns } = e.record.snapshot(taskId);
    expect(messages.map((message) => message.text)).toContain('Answer to "Which day?": Monday');
    expect(turns.map((turn) => turn.status)).toEqual(["finished", "finished"]);
  });

  it("starts tasks of its own bot, up to a limit a turn, and reads only its own", async () => {
    const e = await engine();
    const mine = await e.working("ada");
    const other = await e.working("bo");
    const { call } = await e.client(mine.token);

    const started = await call("start_task", { message: "Write the notes", botId: "bo" });
    const newId = /^Started task (.+)\.$/.exec(started.text)?.[1] ?? "";
    const { task, messages } = e.record.snapshot(newId);
    expect(task).toMatchObject({
      botId: "ada",
      title: "Write the notes",
      startedBy: { botId: "ada", taskId: mine.taskId },
    });
    expect(messages).toMatchObject([{ role: "person", text: "Write the notes" }]);

    for (let i = 1; i < MAX_TASKS_PER_TURN; i++) {
      expect((await call("start_task", { message: `Task ${i}` })).error).toBe(false);
    }
    expect(await call("start_task", { message: "One too many" })).toMatchObject({ error: true });

    const read = await call("read_task", { task_id: newId });
    expect(JSON.parse(read.text)).toMatchObject({
      id: newId,
      messages: [{ role: "person", text: "Write the notes" }],
    });
    expect((await call("read_task", { task_id: mine.taskId })).error).toBe(false);
    expect(await call("read_task", { task_id: other.taskId })).toEqual({
      text: "That is not a task of yours or one you started.",
      error: true,
    });
  });

  it("hands over a file of its own folder only, read back whole, and gone with its task", async () => {
    const e = await engine();
    const { taskId, token } = await e.working();
    const { call } = await e.client(token);
    const folder = join(e.root, "ada");
    const stored = () =>
      existsSync(join(e.home, "files")) ? readdirSync(join(e.home, "files")) : [];
    const outside = join(tempDir("outside-"), "secret.txt");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(folder, "link.txt"));
    linkSync(outside, join(folder, "hard.txt"));
    for (const path of ["../bo/SOUL.md", outside, "link.txt", "hard.txt", "missing.txt"]) {
      expect(await call("send_file", { path })).toMatchObject({ error: true });
    }
    expect(stored()).toEqual([]);

    const bytes = Buffer.alloc(TASK_FILE_CHUNK_BYTES + 1000, 7);
    bytes.set([0x25, 0x50, 0x44, 0x46]);
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "out", "report.pdf"), bytes);
    expect(
      await call("send_file", { path: "out/report.pdf", caption: "Here", taskId: "x" }),
    ).toEqual({
      text: `Sent report.pdf (application/pdf, ${bytes.length} bytes).`,
      error: false,
    });
    const message = e.record.snapshot(taskId).messages.at(-1);
    expect(message).toMatchObject({
      role: "bot",
      text: "Here",
      file: { name: "report.pdf", type: "application/pdf", size: bytes.length },
    });

    const peer = await owner(e.server.port);
    const chunks: Buffer[] = [];
    for (let offset = 0, done = false, n = 0; !done; n++) {
      const payload = { taskId, fileId: message?.file?.id, offset };
      peer.send({ t: "read", id: `read-${n}`, kind: "task.file", payload });
      const answer = (await peer.next()) as { value: { bytes: string; done: boolean } };
      const chunk = Buffer.from(answer.value.bytes, "base64");
      chunks.push(chunk);
      offset += chunk.length;
      done = answer.value.done;
    }
    expect(chunks).toHaveLength(2);
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);

    e.commit("task.delete", { taskId });
    expect(stored()).toEqual([]);
  });

  it("changes its own picture, drawn or from a file of its folder", async () => {
    const e = await engine();
    const { token } = await e.working();
    const { call } = await e.client(token);
    const picture = () => e.record.shell().bots.find((each) => each.id === "ada")?.picture;
    expect(await call("set_bot_picture", { creature: "fox", colour: "teal", botId: "bo" })).toEqual(
      {
        text: "Your picture is changed.",
        error: false,
      },
    );
    expect(picture()).toEqual({ creature: "fox", colour: "teal" });
    writeFileSync(
      join(e.root, "ada", "me.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
    );
    expect((await call("set_bot_picture", { file: "me.png" })).error).toBe(false);
    expect(picture()).toBe("picture.png");
    expect(e.record.shell().bots.find((each) => each.id === "bo")?.picture).toBeNull();
  });

  it("messages another bot, waits for its reply when asked, and stops a loop of bots", async () => {
    const e = await engine();
    const mine = await e.working("ada");
    const { call } = await e.client(mine.token);

    expect(await call("message_bot", { bot: "Ada", message: "Hi" })).toMatchObject({ error: true });
    const sent = await call("message_bot", { bot: "bo", message: "Can you help?" });
    const taskId = /^Started task (.+) of Bo\.$/.exec(sent.text)?.[1] ?? "";
    expect(e.record.snapshot(taskId)).toMatchObject({
      task: { botId: "bo", startedBy: { botId: "ada", taskId: mine.taskId, depth: 1 } },
      messages: [{ role: "person", text: "Can you help?", fromBot: "ada" }],
    });

    // A loop: each bot's task messages the other, until the chain is too long.
    let token = await e.sessionOf(taskId);
    for (let hop = 2; ; hop++) {
      const next = await (
        await e.client(token)
      ).call("message_bot", {
        bot: hop % 2 === 0 ? "Ada" : "Bo",
        message: `Hop ${hop}`,
      });
      if (hop > MAX_BOT_CHAIN) {
        expect(next.error).toBe(true);
        break;
      }
      expect(next.error).toBe(false);
      token = await e.sessionOf(/^Started task (\S+)/.exec(next.text)?.[1] ?? "");
    }

    const reply = call("message_bot", { bot: "Bo", message: "Say done", wait: true });
    await vi.waitFor(() => expect(e.agent.opened.length).toBeGreaterThan(MAX_BOT_CHAIN + 1));
    e.release();
    expect(await reply).toEqual({ text: "Done", error: false });
  });

  it("runs a turn whose session was given the endpoint while nothing listens there", async () => {
    const e = await engine({ listening: false });
    const { taskId, url } = await e.working();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    e.release();
    await e.worker.drain();
    expect(e.record.snapshot(taskId).task?.status).toBe("done");
  });
});
