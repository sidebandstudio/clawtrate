// Run by restart-resume.test.ts as a process of its own, which the test ends with SIGKILL by its
// handle: starts the engine on the home it is given, with a scripted agent, and stops dead at `cut`,
// saying "cut" there:
// - `taken`: its turn's start taken from the queue, before the turn begins;
// - `opening`: the turn begun, its session opening, its input not yet given;
// - `giving`: its input being given to the agent (the attempt is `sending`), before any answer;
// - `answering`: its input taken and the agent in the middle of its answer;
// - `afresh`: its second turn's conversation too long, the new one it goes on in opening.
import { writeSync } from "node:fs";
import type { AgentAdapter } from "../../agents/src/adapter.ts";
import { ScriptedAgent } from "../../agents/src/scripted.ts";
import { startEngine } from "../src/start.ts";

const [home = "", cut = ""] = process.argv.slice(2);
const stop = (): never => {
  writeSync(1, "cut\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error("Not reached.");
};
const agent = new ScriptedAgent({
  turns: [
    cut === "answering"
      ? [
          { type: "say", pieces: ["Halfway"], unfinished: true },
          { type: "pause", ms: 0 },
        ]
      : [{ type: "say", pieces: ["From the child"] }],
    [{ type: "end", outcome: "failed", failure: { kind: "other", tooLong: true } }],
  ],
  capabilities: { canSteer: true },
  // `answering`'s pause never ends: the run is under way until the engine is killed.
  clock: {
    sleep: () => {
      setTimeout(() => writeSync(1, "cut\n"), 100);
      return new Promise(() => {});
    },
  },
});
const adapter: AgentAdapter = {
  kind: agent.kind,
  capabilities: () => (cut === "taken" ? stop() : agent.capabilities()),
  async openSession(input) {
    if (cut === "opening" || (cut === "afresh" && agent.opened.length > 0)) stop();
    const session = await agent.openSession(input);
    return {
      subscribe: (listener) => session.subscribe(listener),
      startTurn: (turn) => (cut === "giving" ? stop() : session.startTurn(turn)),
      steerTurn: (steer) => session.steerTurn(steer),
      interruptTurn: () => session.interruptTurn(),
      respond: (answer) => session.respond(answer),
      close: () => session.close(),
    };
  },
};
await startEngine({
  home,
  ownerSecret: "child-secret-7d2e-41a9-b6c3-0f8e5a",
  agents: new Map([["codex", adapter]]),
  env: {},
});
// Runs on, its event loop free, until a cut stops it dead or the test kills it.
setInterval(() => {}, 60_000);
