#!/usr/bin/env node
// A made-up stand-in for Antigravity's program, `agy`, for the checks that run a real child
// process. It is shaped as Antigravity's own documentation describes `agy acp`, `agy login
// --status` and `agy --version` (antigravity.google/docs: ide/extensions/acp, cli/reference): no
// model and no account is behind it, and no run of the real program shaped it.
//
// - `--version` prints its version alone on one line: FAKE_AGY_VERSION, else 1.6.4.
// - `login --status` prints a line and ends with 0 signed in, 1 signed out (FAKE_AGY_SIGNED_OUT=1).
// - `acp` speaks ACP; any other start fails at once.
// - Its handshake names it FAKE_AGY_NAME, else "Antigravity ACP Server", with no version.
// - Signed out, `initialize` lists its ways to sign in and every request after it is refused with
//   the protocol's auth-required code.
// - Its settings are options with no category, by their ids: `model`, `thought_level` and
//   `mode`, set with `session/set_config_option`. A session starts in the mode "auto".
// - A prompt whose last line says "shell" asks for permission first, with Allow and Deny, then
//   says what it did; one cancelled meanwhile ends with no answer. Any other prompt is answered
//   with the model and the mode it ran in.
// - With FAKE_AGY_LAUNCHER=1 it is an editor's launcher of the same name instead: `--version`
//   prints a version, a commit and a machine on three lines, and anything else ends at once, as
//   though it had opened a file.
// - With FAKE_AGY_LOG, each start adds its arguments to that file, one line each.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const env = process.env;
const args = process.argv.slice(2);
if (env.FAKE_AGY_LOG) appendFileSync(env.FAKE_AGY_LOG, `${args.join(" ")}\n`);

if (env.FAKE_AGY_LAUNCHER === "1") {
  if (args.length === 1 && args[0] === "--version")
    process.stdout.write("1.104.0\n6c4a5d2e8b9f0a1c3d5e7f9b2a4c6e8d0f1a3b5c\nx64\n");
  process.exit(0);
}

const signedOut = env.FAKE_AGY_SIGNED_OUT === "1";
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(`${env.FAKE_AGY_VERSION ?? "1.6.4"}\n`);
  process.exit(0);
}
if (args.length === 2 && args[0] === "login" && args[1] === "--status") {
  process.stdout.write(signedOut ? "Not signed in.\n" : "Signed in as someone@example.com.\n");
  process.exit(signedOut ? 1 : 0);
}
if (args.length !== 1 || args[0] !== "acp") process.exit(2);

const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
const say = (sessionId, text) =>
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

const settings = { model: "gemini-neon", thought_level: "high", mode: "auto" };
const select = (id, name, values) => ({
  id,
  name,
  type: "select",
  currentValue: settings[id],
  options: values.map((value) => ({ value, name: value })),
});
const configOptions = () => [
  select("model", "Model", ["gemini-neon", "gemini-helium"]),
  select("thought_level", "Thinking level", ["low", "medium", "high"]),
  select("mode", "Mode", ["default", "accept-edits", "auto", "plan"]),
];

/** The prompt waiting on an answer to its permission request, by that request's id. */
const waiting = new Map();
let nextAsk = 1;
let sessions = 0;

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined) {
    const prompt = waiting.get(id);
    if (prompt === undefined) return;
    waiting.delete(id);
    const chosen = result?.outcome?.optionId;
    say(prompt.sessionId, chosen === "allow" ? "I ran it." : "I did not run it.");
    send({ id: prompt.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (method === "session/cancel") {
    for (const [ask, prompt] of waiting) {
      if (prompt.sessionId !== params.sessionId) continue;
      waiting.delete(ask);
      send({ id: prompt.id, result: { stopReason: "cancelled" } });
    }
    return;
  }
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: env.FAKE_AGY_NAME ?? "Antigravity ACP Server" },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
          mcpCapabilities: { http: true },
          sessionCapabilities: { list: {}, resume: {}, fork: {}, close: {} },
        },
        authMethods: signedOut
          ? [
              { id: "oauth-personal", name: "Sign in with Google" },
              { id: "gemini-api-key", name: "Use a Gemini API key" },
            ]
          : [],
      },
    });
    return;
  }
  if (signedOut) {
    send({ id, error: { code: -32000, message: "Authentication required" } });
    return;
  }
  if (method === "session/new") {
    sessions += 1;
    send({ id, result: { sessionId: `agy-${sessions}`, configOptions: configOptions() } });
  } else if (method === "session/load" || method === "session/resume") {
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === "session/close") {
    send({ id, result: {} });
  } else if (method === "session/set_config_option") {
    if (Object.hasOwn(settings, params.configId)) settings[params.configId] = params.value;
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === "session/prompt") {
    const words = params.prompt.map((block) => block.text).join(" ");
    // The engine's own note, before the message, can say it too.
    if (!words.trimEnd().split("\n").at(-1).includes("shell")) {
      say(params.sessionId, `On ${settings.model}, in ${settings.mode}.`);
      send({ id, result: { stopReason: "end_turn" } });
      return;
    }
    const ask = `ask-${nextAsk++}`;
    waiting.set(ask, { id, sessionId: params.sessionId });
    send({
      id: ask,
      method: "session/request_permission",
      params: {
        sessionId: params.sessionId,
        toolCall: { toolCallId: "call-1", title: "npm run test", status: "pending" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
    });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
});
