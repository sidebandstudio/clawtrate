// A bot asked to work in another app, through the engine: what it is told, and what its program is
// started with. A scripted agent plays the bot, so what is shown is what the engine gives the agent
// and what the turn did, not a model's choice.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  programOnPath,
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_RULES, ownEnvironment, startEngine } from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

/** A made-up computer: a person's home with an OpenClaw home on the PATH, holding `openclaw`. */
function madeUpComputer() {
  const root = tempDir("engine-other-apps-");
  const home = join(root, "person");
  const openClawBin = join(home, ".openclaw", "bin");
  const tools = join(root, "tools");
  mkdirSync(openClawBin, { recursive: true });
  mkdirSync(tools, { recursive: true });
  // Never run: it would leave a file beside itself if it were.
  const openclaw = join(openClawBin, "openclaw");
  writeFileSync(openclaw, '#!/bin/sh\ntouch "$0.ran"\n');
  chmodSync(openclaw, 0o755);
  const env = ownEnvironment(
    {
      PATH: [tools, openClawBin].join(":"),
      HOME: home,
      OPENCLAW_GATEWAY_PORT: "18789",
      OPENCLAW_GATEWAY_TOKEN: "made-up",
      OPENCLAW_STATE_DIR: join(home, ".openclaw"),
    },
    "darwin",
    home,
  );
  return { env, openclaw, tools, home };
}

/** The scripted turn: it reads the document's comments from the file, then answers. */
const WORKS_ON_THE_FILE: ScriptStep[] = [
  {
    type: "work",
    id: "w1",
    kind: "command",
    title: "unzip -p report.docx word/comments.xml",
    status: "completed",
  },
  { type: "say", pieces: ["report.docx has two comments, both on the summary."] },
];

describe("a bot asked to work in another app", () => {
  it("is told to keep off OpenClaw and other apps, and its program is given no OpenClaw", async () => {
    const computer = madeUpComputer();
    const agent = new ScriptedAgent({ turns: [WORKS_ON_THE_FILE] });
    const opened: OpenSessionInput[] = [];
    const adapter: AgentAdapter = {
      kind: agent.kind,
      capabilities: () => agent.capabilities(),
      openSession: (input) => (opened.push(input), agent.openSession(input)),
    };
    const engine = await startEngine({
      home: join(computer.home, "engine"),
      ownerSecret: SECRET,
      agents: new Map([["codex", adapter]]),
      env: computer.env,
      clock: manualClock(),
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
      for (;;) {
        const frame = await peer.next();
        if (match(frame)) return frame;
      }
    };
    let ids = 0;
    const command = async (kind: string, payload: Frame): Promise<Frame> => {
      const id = `c-${++ids}`;
      peer.send({ t: "command", id, kind, payload });
      const result = await until((frame) => frame.t === "result" && frame.id === id);
      expect(result).toMatchObject({ ok: true });
      return result;
    };
    peer.send({ t: "follow", stream: "shell" });
    const { made } = await command("bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    const botId = (made as string[])[0] as string;
    await until(
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
    );
    const task = await command("task.create", { botId, title: "Comments" });
    const taskId = (task.made as string[])[0] as string;
    peer.send({ t: "follow", stream: "task", taskId });
    await until((frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    await command("message.send", { taskId, text: "Open the doc in Word and check the comments." });
    await until(
      (frame) =>
        frame.t === "task.events" &&
        frame.taskId === taskId &&
        (frame.events as Frame[]).some((event) => event.kind === "turn.ended"),
    );

    // What the bot is told.
    const [input] = opened;
    const instructions = input?.instructions ?? "";
    expect(instructions).toContain(ENGINE_RULES);
    for (const line of [
      "Never use OpenClaw's tools: the openclaw command, its nodes, its browser profiles or",
      "Don't drive other apps (Word, browsers, System Events) with AppleScript, osascript,",
      "Work on the files directly; if you can't, say what you need.",
      "Never ask the person to unlock their computer or hand it over to you.",
    ]) {
      expect(instructions).toContain(line);
    }

    // What its program is started with: the PATH's other folders, no OpenClaw home, no variable.
    const env = input?.env ?? {};
    expect(env.PATH?.split(":")).toEqual([computer.tools, join(computer.home, ".local/bin")]);
    expect(Object.keys(env).filter((name) => /openclaw/iu.test(name))).toEqual([]);
    expect(await programOnPath("openclaw", env)).toBeUndefined();
    expect(env.HOME).toBe(computer.home);

    // What the turn did: it worked on the file and answered; nothing ran OpenClaw or AppleScript.
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = (await until(
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    )) as { items: Frame[]; messages: Frame[] };
    expect(shown.items.map((item) => item.title)).toEqual([
      "unzip -p report.docx word/comments.xml",
    ]);
    expect(JSON.stringify(shown.items)).not.toMatch(/openclaw|osascript/iu);
    expect(shown.messages.at(-1)).toMatchObject({
      role: "bot",
      text: "report.docx has two comments, both on the summary.",
    });
    expect(existsSync(`${computer.openclaw}.ran`)).toBe(false);
  });
});
