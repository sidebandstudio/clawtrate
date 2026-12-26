#!/usr/bin/env node
// A made-up stand-in for `codex app-server`, for the background update check (check.ts) and its
// tests: it answers the handshake, opens a conversation, and answers every message with the same
// words. It runs no model, reaches no network and reads no file.
import { createInterface } from "node:readline";

if (process.argv[2] !== "app-server") process.exit(0);
const say = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
let made = 0;

createInterface({ input: process.stdin }).on("line", (line) => {
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = frame;
  // A notification, or an answer to it: nothing to say.
  if (id === undefined || method === undefined) return;
  const reply = (result) => say({ id, result });
  switch (method) {
    case "initialize":
      return reply({
        userAgent: "stand-in/0",
        codexHome: "",
        platformFamily: "unix",
        platformOs: "macos",
      });
    case "account/read":
      return reply({ account: { type: "apiKey" }, requiresOpenaiAuth: false });
    case "model/list":
      return reply({ data: [], nextCursor: null });
    case "thread/start":
    case "thread/resume":
      return reply({
        thread: { id: params?.threadId ?? `stand-in-${process.pid}-${++made}`, turns: [] },
        model: "stand-in",
        reasoningEffort: null,
        serviceTier: null,
      });
    case "turn/start": {
      const threadId = params.threadId;
      const turn = { id: `turn-${process.pid}-${++made}`, items: [], error: null };
      reply({ turn: { ...turn, status: "inProgress" } });
      say({
        method: "turn/started",
        params: { threadId, turn: { ...turn, status: "inProgress" } },
      });
      const item = {
        type: "agentMessage",
        id: `item-${made}`,
        text: "The stand-in agent answered.",
        phase: "final_answer",
      };
      say({ method: "item/completed", params: { threadId, turnId: turn.id, item } });
      return say({
        method: "turn/completed",
        params: { threadId, turn: { ...turn, status: "completed" } },
      });
    }
    default:
      return reply({});
  }
});
