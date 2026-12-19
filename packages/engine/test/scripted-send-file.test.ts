// The scripted agent's `tool` step against a whole engine: its call reaches the engine's tool
// server with the session's token, `send_file` hands the bot's file over, and the task holds the
// call and the file, whose bytes read back as they were in the bot's folder.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type OpenSessionInput, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** The first bytes of a PNG, and a few more. */
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

async function read(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `r-${++ids}`;
  peer.send({ t: "read", id, kind, payload });
  return until(peer, (frame) => frame.t === "answer" && frame.id === id);
}

/** The task as the engine holds it once its one turn has ended. */
async function ended(peer: Peer, taskId: string): Promise<Frame> {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    if ((shown.turns as Frame[]).some((turn) => turn.status === "finished")) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const made = (result: Frame) => (result.made as string[])[0] as string;

describe("a scripted agent's tool step on the engine", () => {
  it("hands over a file from the bot's folder through send_file, shown as the call and the file", async () => {
    const home = join(tempDir("engine-scripted-tool-"), "home");
    const turns: ScriptStep[][] = [
      [
        {
          type: "tool",
          id: "call-1",
          tool: "send_file",
          input: { path: "out/chart.png", caption: "The chart" },
        },
        { type: "tool", id: "call-2", tool: "send_file", input: { path: "out/missing.png" } },
        { type: "say", pieces: ["Here it is."] },
      ],
    ];
    const agent = new ScriptedAgent({ turns });
    const opened: OpenSessionInput[] = [];
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([
        [
          "codex",
          {
            kind: agent.kind,
            capabilities: () => agent.capabilities(),
            openSession: (input) => (opened.push(input), agent.openSession(input)),
          },
        ],
      ]),
      env: {},
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    const botId = made(
      await command(peer, "bot.create", { name: "Ada", job: "Draws.", agent: "codex" }),
    );
    await until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
    );
    peer.send({ t: "unfollow", stream: "shell" });
    // The bot's agent made the picture in its own folder.
    mkdirSync(join(home, "bots", botId, "out"), { recursive: true });
    writeFileSync(join(home, "bots", botId, "out", "chart.png"), PICTURE);
    const taskId = made(await command(peer, "task.create", { botId, title: "Chart" }));
    await command(peer, "message.send", { taskId, text: "Draw the chart" });
    const shown = await ended(peer, taskId);

    // The session was given the engine's tool server, and its token stays out of the record.
    const server = opened[0]?.toolServer;
    expect(server?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(JSON.stringify(shown)).not.toContain(server!.bearerToken);
    // Each call, as a tool call of the engine's server: the refused one with the tool's words.
    const items = (shown.items as Frame[]).map(({ title, status, detail }) => ({
      title,
      status,
      detail,
    }));
    expect(items).toEqual([
      { title: "clawtrate: send_file", status: "completed", detail: null },
      {
        title: "clawtrate: send_file",
        status: "failed",
        detail: "No such file.",
      },
    ]);
    // The file, as a bot message of its own with its caption, before the bot's words.
    const messages = shown.messages as Frame[];
    expect(messages.map((each) => [each.role, each.text])).toEqual([
      ["person", "Draw the chart"],
      ["bot", "The chart"],
      ["bot", "Here it is."],
    ]);
    const file = messages[1]!.file as Frame;
    expect(file).toMatchObject({ name: "chart.png", type: "image/png", size: PICTURE.length });
    const bytes = await read(peer, "task.file", { taskId, fileId: file.id, offset: 0 });
    expect(bytes).toMatchObject({ ok: true, value: { done: true, type: "image/png" } });
    expect((bytes.value as Frame).bytes).toBe(PICTURE.toString("base64"));
  });

  it("records the files a turn names as one document under one id, and nothing on the others", async () => {
    const home = join(tempDir("engine-scripted-document-"), "home");
    const send = (id: string, path: string, document?: string): ScriptStep => ({
      type: "tool",
      id,
      tool: "send_file",
      input: { path, ...(document === undefined ? {} : { document }) },
    });
    const turns: ScriptStep[][] = [
      [
        send("call-1", "out/report.pdf", "Trail report"),
        send("call-2", "out/report.docx", " Trail\nreport "),
        // The same ending and a like name, with no document: a file of its own.
        send("call-3", "out/report-notes.docx"),
        send("call-4", "out/rota.docx", "Crew rota"),
        { type: "say", pieces: ["Here they are."] },
      ],
      [send("call-5", "out/report.pdf", "Trail report"), { type: "say", pieces: ["Again."] }],
    ];
    const agent = new ScriptedAgent({ turns });
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([
        [
          "codex",
          {
            kind: agent.kind,
            capabilities: () => agent.capabilities(),
            openSession: (input) => agent.openSession(input),
          },
        ],
      ]),
      env: {},
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    const botId = made(
      await command(peer, "bot.create", { name: "Ada", job: "Writes.", agent: "codex" }),
    );
    await until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
    );
    peer.send({ t: "unfollow", stream: "shell" });
    const out = join(home, "bots", botId, "out");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "report.pdf"), "%PDF-1.4 report");
    writeFileSync(join(out, "report.docx"), "PK report");
    writeFileSync(join(out, "report-notes.docx"), "PK notes");
    writeFileSync(join(out, "rota.docx"), "PK rota");
    const taskId = made(await command(peer, "task.create", { botId, title: "Report" }));
    await command(peer, "message.send", { taskId, text: "Write the report" });
    const first = await ended(peer, taskId);
    const files = (first.messages as Frame[])
      .filter((each) => each.file)
      .map((each) => each.file as Frame);
    expect(files.map((file) => file.name)).toEqual([
      "report.pdf",
      "report.docx",
      "report-notes.docx",
      "rota.docx",
    ]);
    const [pdf, docx, notes, rota] = files.map((file) => file.document as Frame | undefined);
    expect(pdf).toEqual({ id: expect.any(String), name: "Trail report" });
    // The same name, as one line, in the same turn: the same document.
    expect(docx).toEqual(pdf);
    expect(notes).toBeUndefined();
    // A document named on one file alone is recorded so; a client shows that file as itself.
    expect(rota).toEqual({ id: expect.any(String), name: "Crew rota" });
    expect(rota!.id).not.toBe(pdf!.id);

    // Sent again in a later turn, the same name is another delivery of it.
    await command(peer, "message.send", { taskId, text: "Send it again" });
    let shown = first;
    while ((shown.turns as Frame[]).filter((turn) => turn.status === "finished").length < 2) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      shown = await ended(peer, taskId);
    }
    const again = (shown.messages as Frame[]).filter((each) => each.file).at(-1)!.file as Frame;
    expect(again.document).toEqual({ id: expect.any(String), name: "Trail report" });
    expect((again.document as Frame).id).not.toBe(pdf!.id);
  });
});
