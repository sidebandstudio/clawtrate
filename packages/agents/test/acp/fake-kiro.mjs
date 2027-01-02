#!/usr/bin/env node
// A made-up stand-in for Kiro's program, for the tests that run a real child process. It is
// shaped as a real run of `kiro-cli acp` on its V3 engine and of `kiro-cli whoami` showed them,
// and, signed out, as Kiro's own documentation describes it (kiro.dev/docs/cli/acp): no model and
// no account is behind it.
//
// - `whoami` prints "Logged in with Builder ID" and an address; signed out it fails.
// - `acp --agent-engine=v3` speaks ACP; any other start fails at once.
// - Signed out (FAKE_KIRO_SIGNED_OUT=1), `initialize` lists one way to sign in and every request
//   after it is refused with the protocol's auth-required code.
// - Its handshake names no version.
// - Its model is a setting with the id and category "model", set with
//   `session/set_config_option`. A new session's answer leaves it out, and an update gives it a
//   few milliseconds later, as when its model list has not loaded yet.
// - With FAKE_KIRO_EFFORTS=1 it also offers a thinking level, a setting of category
//   "thought_level" with three levels and the middle one in force, set the same way; a prompt is
//   then answered with the level it ran at too.
// - `session/delete` deletes a conversation.
// - A prompt whose last line says "shell" asks for permission first with its four options, then
//   says what it did; one cancelled meanwhile ends with no answer. Any other prompt is answered with
//   the model it ran on.
import { createInterface } from "node:readline";

const signedOut = process.env.FAKE_KIRO_SIGNED_OUT === "1";
const thinks = process.env.FAKE_KIRO_EFFORTS === "1";
const [command, ...rest] = process.argv.slice(2);

if (command === "whoami") {
  if (signedOut) {
    process.stderr.write("Not logged in\n");
    process.exit(1);
  }
  process.stdout.write("Logged in with Builder ID\nEmail: someone@example.com\n");
  process.exit(0);
}
if (command !== "acp" || rest.length !== 1 || rest[0] !== "--agent-engine=v3") process.exit(2);

const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
const say = (sessionId, text) =>
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

let model = "auto";
let effort = "medium";
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [
      { value: "auto", name: "Auto" },
      { value: "claude-sonnet", name: "Claude Sonnet" },
    ],
  },
  ...(thinks
    ? [
        {
          id: "thinking",
          name: "Thinking",
          category: "thought_level",
          type: "select",
          currentValue: effort,
          options: [
            { value: "low", name: "Low" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
          ],
        },
      ]
    : []),
];

/** The prompt waiting on an answer to its permission request, by that request's id. */
const waiting = new Map();
let nextAsk = 1;

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined) {
    const prompt = waiting.get(id);
    if (prompt === undefined) return;
    waiting.delete(id);
    const chosen = result?.outcome?.optionId;
    say(prompt.sessionId, chosen === "accept" ? "I ran it." : "I did not run it.");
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
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, embeddedContext: true },
          mcpCapabilities: { http: true, sse: true },
          sessionCapabilities: { list: {}, close: {}, delete: {} },
        },
        authMethods: signedOut
          ? [
              {
                id: "kiro-login",
                name: "Log in",
                description: "Run kiro-cli login, then reconnect",
              },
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
    const sessionId = `kiro in ${process.cwd()}`;
    send({ id, result: { sessionId, configOptions: [] } });
    // A few milliseconds later, as Kiro's own update came.
    setTimeout(
      () =>
        send({
          method: "session/update",
          params: {
            sessionId,
            update: { sessionUpdate: "config_option_update", configOptions: configOptions() },
          },
        }),
      5,
    );
  } else if (method === "session/delete") {
    send({ id, result: {} });
  } else if (method === "session/load") {
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === "session/set_config_option") {
    if (params.configId === "model") model = params.value;
    if (thinks && params.configId === "thinking") effort = params.value;
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === "session/prompt") {
    const words = params.prompt.map((block) => block.text).join(" ");
    // The engine's own note, before the message, can say it too.
    if (!words.trimEnd().split("\n").at(-1).includes("shell")) {
      say(params.sessionId, thinks ? `On ${model}, thinking ${effort}.` : `On ${model}.`);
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
          { optionId: "accept", name: "Allow", kind: "allow_once" },
          { optionId: "always-accept", name: "Always allow", kind: "allow_always" },
          { optionId: "reject", name: "Deny", kind: "reject_once" },
          { optionId: "always-reject", name: "Always deny", kind: "reject_always" },
        ],
        _meta: {
          kiro: {
            consent: {
              capability: "shell",
              resource: "npm run test",
              persistableConsent: true,
            },
          },
        },
      },
    });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
});
