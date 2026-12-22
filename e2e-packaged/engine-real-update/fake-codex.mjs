#!/usr/bin/env node
// A made-up stand-in for `codex app-server`, for the engine's real update check (check.ts) on a
// disposable Mac: it answers the handshake and the account and model looks with fixed replies, and
// never answers a new conversation, so a turn the engine gives it stays running until the engine
// stops. It runs no model and reaches no network.
import { createInterface } from "node:readline";

if (process.argv[2] !== "app-server") process.exit(0);
const reply = (id, result) => process.stdout.write(`${JSON.stringify({ id, result })}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method } = frame;
  // A notification, or an answer to the engine: nothing to say.
  if (id === undefined || method === undefined) return;
  if (method === "initialize") {
    reply(id, {
      userAgent: "stand-in/0",
      codexHome: "",
      platformFamily: "unix",
      platformOs: "macos",
    });
  } else if (method === "account/read") {
    reply(id, { account: { type: "apiKey" }, requiresOpenaiAuth: false });
  } else if (method === "model/list") {
    reply(id, { data: [], nextCursor: null });
  } else if (method === "thread/start" || method === "thread/resume") {
    // Never answered: the conversation is still opening when the engine stops.
  } else {
    reply(id, {});
  }
});
