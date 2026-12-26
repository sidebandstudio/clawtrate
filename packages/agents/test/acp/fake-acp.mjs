#!/usr/bin/env node
// A made-up ACP agent for the tests that run a real child process: it answers the handshake and a
// new conversation, streams a fixed answer to a prompt, and dies mid-turn when asked to "die".
// Its session id says the folder it was started in. No model is behind it.
import { createInterface } from "node:readline";

if (process.argv[2] === "--version") {
  console.log("1.19.6");
  process.exit(0);
}
if (process.argv[2] !== "acp") process.exit(2);
const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
const say = (sessionId, text) =>
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "fake", version: "1.19.6" },
        authMethods: [],
      },
    });
  } else if (method === "session/new") {
    // Its one model, as a setting, and whether the binding of every model call reached it.
    const bound = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}").model ?? "unbound";
    const model = { id: "model", category: "model", type: "select", currentValue: bound };
    model.options = [{ value: bound, name: bound }];
    send({ id, result: { sessionId: `fake in ${process.cwd()}`, configOptions: [model] } });
  } else if (method === "session/prompt") {
    const words = params.prompt.map((block) => block.text).join(" ");
    say(params.sessionId, "Hello ");
    if (words.includes("die")) process.exit(3);
    say(params.sessionId, "there");
    send({ id, result: { stopReason: "end_turn" } });
  }
});
