// The engine as it starts holds every turn to the record through its own resolver's check: a
// resolver answering a setting the record doesn't hold starts nothing. The engine's resolver here
// keeps its `current` and, when told, answers one stale setting, as one that went wrong would. If
// the engine's start lost `current` on the way to the runner, the stale turn would run.
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type * as Work from "../src/bots/work.ts";
import { startEngine } from "../src/index.ts";
import { SETTINGS_CHANGED_LINE } from "../src/turns/runner.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const stale = vi.hoisted(() => ({ on: false }));

vi.mock("../src/bots/work.ts", async (actual) => {
  const real = await actual<typeof Work>();
  return {
    ...real,
    createBotResolver: (options: Parameters<typeof real.createBotResolver>[0]) => {
      const made = real.createBotResolver(options);
      const resolve = async (botId: string) => {
        const setup = await made(botId);
        return setup === undefined || !stale.on ? setup : { ...setup, model: "unchosen" };
      };
      return Object.assign(resolve, { current: made.current });
    },
  };
});

let commands = 0;
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `wiring-${++commands}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** An engine as it starts, a bot on its scripted Codex, and how one message's turn ends. */
async function engine() {
  const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi."] }]] });
  const opened: unknown[] = [];
  const adapter: AgentAdapter = {
    kind: "codex",
    capabilities: () => agent.capabilities(),
    openSession: (input) => (opened.push(input), agent.openSession(input)),
  };
  const started = await startEngine({
    home: join(tempDir("engine-wiring-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => started.close());
  const peer = await owner(started.port);
  peer.send({ t: "follow", stream: "shell" });
  const bot = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  const botId = (bot.made as string[])[0] as string;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  const taskId = (
    (await command(peer, "task.create", { botId, title: "Plan" })).made as string[]
  )[0];
  peer.send({ t: "follow", stream: "task", taskId });
  await until(peer, (frame) => frame.t === "task.snapshot");
  await command(peer, "message.send", { taskId, text: "Hello" });
  const frame = await until(
    peer,
    (each) =>
      each.t === "task.events" &&
      (each.events as Frame[]).some((event) => event.kind === "turn.ended"),
  );
  const ended = (frame.events as Frame[]).find((event) => event.kind === "turn.ended");
  return { ended: ended?.payload as Frame, opened };
}

describe("the engine as it starts, with its own resolver", () => {
  it("runs a turn on the settings the record holds", async () => {
    stale.on = false;
    const { ended, opened } = await engine();
    expect(ended).toMatchObject({ status: "finished" });
    expect(opened).toHaveLength(1);
  });

  it("starts nothing when the resolver answers a setting the record doesn't hold", async () => {
    stale.on = true;
    onTestFinished(() => {
      stale.on = false;
    });
    const { ended, opened } = await engine();
    expect(ended).toMatchObject({ status: "failed", failureMessage: SETTINGS_CHANGED_LINE });
    expect(opened).toEqual([]);
  });
});
