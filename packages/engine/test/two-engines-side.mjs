// One side of two-engines.connected.ts, run from the sources in <root>: this checkout's, or a
// release's as older-clients-prepare.sh read them. Its only agent is the scripted one, played by
// the words it is sent. It writes what it was asked and how each run ended to <journal>, a JSON
// line each.
//   node two-engines-side.mjs <root> <journal> home <folder> <owner secret> <address>   an engine that answers to <address>; prints its port and id
//   node two-engines-side.mjs <root> <journal> work [arguments]               `clawtrate-engine work [arguments]`
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, journal, side, ...rest] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(join(root, path)).href);
const { ScriptedAgent } = await load("packages/agents/src/index.ts");
const wrote = (line) => appendFileSync(journal, `${JSON.stringify(line)}\n`);

/** What it does for each message it can be sent. */
const SCRIPTS = {
  "Say hello.": [{ type: "say", pieces: ["Hello from the agent."] }],
  "Write the note.": [
    {
      type: "ask",
      id: "write",
      kind: "approval",
      prompt: "Write the note?",
      options: [
        { id: "allow", label: "Allow" },
        { id: "deny", label: "Deny" },
      ],
    },
    { type: "say", pieces: ["The note is written."] },
  ],
  "Work until you're stopped.": [
    { type: "say", pieces: ["I've started."] },
    { type: "pause", ms: 1 },
  ],
  "Send the report.": [
    { type: "tool", id: "send", tool: "send_file", input: { path: "report.pdf" }, tell: true },
  ],
};
/** What it sends, made once in the bot's folder: more than three of the parts a file goes in. */
const REPORT_BYTES = 3 * 1024 * 1024 + 5;
/** A pause that only a stop ends. */
const clock = { sleep: () => new Promise(() => {}) };
const capabilities = {
  canSteer: true,
  permissionModes: ["read-only", "ask", "auto-edit", "full-access"],
};
const agent = {
  kind: "scripted",
  capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
  look: async () => ({ found: true, signedIn: true }),
  async openSession(input) {
    const turns = [];
    const session = await new ScriptedAgent({ turns, capabilities, clock }).openSession(input);
    let words;
    session.subscribe((event) => {
      if (event.type === "turn_ended") wrote({ did: "ended", words, outcome: event.outcome });
    });
    return {
      subscribe: (listener) => session.subscribe(listener),
      startTurn(turn) {
        words = turn.text;
        if (words === "Send the report.") {
          const report = join(input.cwd, "report.pdf");
          if (!existsSync(report)) writeFileSync(report, randomBytes(REPORT_BYTES));
        }
        const toldToSend = input.instructions.includes("send_file");
        wrote({ did: "started", words, folder: input.cwd, toldToSend });
        turns.push(SCRIPTS[words] ?? [{ type: "say", pieces: [`No script for: ${words}`] }]);
        return session.startTurn(turn);
      },
      steerTurn: (steer) => session.steerTurn(steer),
      interruptTurn() {
        wrote({ did: "stopped", words });
        return session.interruptTurn();
      },
      respond(answer) {
        wrote({ did: "answered", words, answer: answer.answer });
        return session.respond(answer);
      },
      close: () => session.close(),
    };
  },
};
const agents = new Map([["codex", agent]]);
const env = { PATH: process.env.PATH ?? "" };
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => stop.abort());

if (side === "home") {
  const { startEngine } = await load("packages/engine/src/start.ts");
  const [home, ownerSecret, address] = rest;
  const engine = await startEngine({
    ...{ home, ownerSecret, agents, env, remoteTurns: true },
    allowedHosts: [address],
  });
  console.log(JSON.stringify({ port: engine.port, engineId: engine.engineId }));
  stop.signal.addEventListener("abort", () => void engine.close().then(() => process.exit(0)));
} else {
  const { runWorkCommand } = await load("packages/engine/src/work.ts");
  try {
    await runWorkCommand({
      ...{ argv: rest, personHome: homedir(), agents, env, signal: stop.signal },
      ...{ stdin: process.stdin, stdout: process.stdout },
    });
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
