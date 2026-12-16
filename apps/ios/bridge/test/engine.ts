// The engine ClawtrateKit's bridge tests run against (`BridgeCoreTests.swift`): Clawtrate's own
// engine, started as `serve` starts it, in a home of its own in a temporary folder. Its bots' agent
// is scripted, so no agent program ever runs. It prints one JSON line once it is ready, then reads
// a line at a time: `link` prints a new pairing link, `restart` starts the engine again on the same
// home and port. It removes its home when its input ends.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  ScriptedAgent,
  type AgentEvent,
  type AgentSession,
  type OpenSessionInput,
} from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import {
  createEngineClient,
  createEngineSession,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { startEngine } from "@clawtrate/engine";
import { pairLink } from "../../../../packages/engine/src/serve.ts";

export const BOT = "Juniper";
/** The reply to any message, streamed a word at a time. */
export const REPLY_WORDS = 60;
const WORD_MS = 15;
/** A message with these words gets a reply that never ends until it is stopped. */
const HOLD = "Keep going";

const reply = (count: number) =>
  Array.from({ length: count }, (_, index) => `word${index + 1}`).join(" ");

const pauses: (() => void)[] = [];
const clock = {
  sleep: (ms: number) =>
    new Promise<void>((resolve) => {
      pauses.push(resolve);
      setTimeout(resolve, ms).unref();
    }),
};

/** Every turn holds on a pause while its reply streams; the reply's last word ends it. */
class StreamingAgent extends ScriptedAgent {
  constructor() {
    super({ clock, turns: Array.from({ length: 50 }, () => [{ type: "pause", ms: 600_000 }]) });
  }
  override async openSession(input?: OpenSessionInput): Promise<AgentSession> {
    const session = await super.openSession(input);
    const listeners = new Set<(event: AgentEvent) => void>();
    const subscribe = session.subscribe.bind(session);
    session.subscribe = (listener) => {
      listeners.add(listener);
      const stop = subscribe(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    };
    const tell = (event: AgentEvent) => {
      for (const listener of listeners) listener(event);
    };
    const start = session.startTurn.bind(session);
    session.startTurn = async (turn) => {
      const before = pauses.length;
      await start(turn);
      // The turn's pause, which starts once the turn has: its end ends the turn.
      const wake = () => pauses[before]?.();
      const id = `${turn.turnId}:reply`;
      const hold = turn.text.includes(HOLD);
      let said = 0;
      const timer = setInterval(() => {
        said += 1;
        const done = !hold && said === REPLY_WORDS;
        tell({
          type: "message",
          turnId: turn.turnId,
          id,
          text: reply(Math.min(said, REPLY_WORDS)),
          streaming: !done,
        });
        if (done || (hold && said === 3)) clearInterval(timer);
        if (done) wake();
      }, WORD_MS);
      const stop = session.subscribe((event) => {
        if (event.type !== "turn_ended" || event.turnId !== turn.turnId) return;
        clearInterval(timer);
        stop();
      });
    };
    return session;
  }
}

const home = mkdtempSync(join(tmpdir(), "clawtrate-bridge-engine-"));
const ownerSecret = randomBytes(32).toString("base64url");
const agents = new Map([["codex", new StreamingAgent()]]);
const computer = { host: "Test Mac", os: "macOS 26.0", arch: "arm64" };
const start = (port?: number) =>
  startEngine({
    home,
    ownerSecret,
    agents,
    env: {},
    computer,
    ...(port === undefined ? {} : { port }),
  });

let engine = await start();
const port = engine.port;
const url = `ws://127.0.0.1:${port}/ws`;
const owner = createEngineClient({
  credential: ownerSecret,
  open: (address) => new WebSocket(address) as unknown as EngineSocket,
});
const session = createEngineSession(owner);

const until = (done: (state: ClawtrateState) => boolean) =>
  new Promise<void>((resolve) => {
    if (done(owner.state)) return resolve();
    const stop = owner.store.subscribe(() => {
      if (!done(owner.state)) return;
      stop();
      resolve();
    });
  });

const link = async () => {
  await until((state) => state.connection.status === "connected");
  const host = `127.0.0.1:${port}`;
  const { code } = (await owner.call("device.code.create", { host })) as { code: string };
  return pairLink(host, code);
};

const say = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`);

await owner.connect({ url });
await until((state) => state.discovery.status === "ready");
const { gatewayId, target } = owner.state.connection;
const { botId } = await session.apply({
  type: "createBot",
  name: BOT,
  avatar: null,
  account: null,
  provider: "codex",
  model: "",
  effort: null,
  job: `${BOT} plans the week.`,
  stamp: { gatewayId, target },
});
say({ url, port, botId, link: await link(), reply: reply(REPLY_WORDS) });

const finish = async () => {
  session.dispose();
  owner.stop();
  await engine.close();
  rmSync(home, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", () => void finish());

for await (const line of createInterface({ input: process.stdin })) {
  if (line === "link") say({ link: await link() });
  else if (line === "restart") {
    await engine.close();
    engine = await start(port);
    say({ restarted: true });
  }
}
await finish();
