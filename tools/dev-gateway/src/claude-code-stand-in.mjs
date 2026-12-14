#!/usr/bin/env node
// A scripted stand-in for Claude Code (#1657), for a development gateway whose bot runs on the
// `claude-cli` runtime. Never anyone's real program: it reads no file, holds no sign-in and reaches
// no network. Copied as `claude` into a folder inside the temporary folder and named by
// `DEV_GATEWAY_STAND_INS`, it is the `claude` the gateway runs, and the one a check can be pointed at.
//
// It answers as the published program does, as far as a gateway and the host's check need:
// - `--version`, and `auth status --json` as signed in to a Claude plan;
// - a warm `--print --input-format stream-json --output-format stream-json` session: a success to
//   each control request (`initialize` first), `system`/`init` with its session id, then each user
//   message answered with one assistant message and a `result`;
// - a one-shot `--print` (`-p`), as the gateway asks a side question: its prompt read from its
//   input, answered once as `--output-format` says (stream-json, json, or text);
// - anything else refused.
// A message with `[slow]` in it is answered only after `SLOW_MS`, so a Stop can come first; the
// session ends when its input does.
//
// What it was asked goes to `claude-stand-in.log` beside it, one line each: how it was started
// (flags and the model, no other value), each message's kind, and a user message's first words.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const VERSION = "2.1.120 (Claude Code)";
const SLOW_MS = 120_000;
const HERE = dirname(realpathSync(process.argv[1]));
// Inside a package folder, as `openclaw.setup.activate` needs it (#934), the log goes beside that
// folder: the gateway hashes the package before and after a turn, and a log inside would change it.
const LOG = join(
  existsSync(join(HERE, "package.json")) ? dirname(HERE) : HERE,
  "claude-stand-in.log",
);
const say = (line) => appendFileSync(LOG, `${new Date().toISOString()} ${process.pid} ${line}\n`);
const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const args = process.argv.slice(2);
const valueOf = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
say(
  `start ${JSON.stringify(args.filter((each) => each.startsWith("-")))} model=${valueOf("--model") ?? "-"}`,
);

if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
if (args.join(" ") === "auth status --json") {
  out({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" });
  process.exit(0);
}
const streaming = valueOf("--input-format") === "stream-json";
const oneShot = !streaming && (args.includes("-p") || args.includes("--print"));
if (!streaming && !oneShot) {
  say("refused: not a print session");
  process.stderr.write("This stand-in answers only --version, auth status and --print.\n");
  process.exit(2);
}

const sessionId = valueOf("--session-id") ?? valueOf("--resume") ?? randomUUID();
const model = valueOf("--model") ?? "claude-sonnet-5-5";
let initialized = false;
let turns = 0;
const waiting = new Set();

/** The text of a user message's content: a string, or its text blocks. */
const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block) => (block && block.type === "text" ? String(block.text) : "")).join("")
      : "";

const usage = { input_tokens: 1, output_tokens: 1 };
const resultOf = (reply) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result: reply,
  session_id: sessionId,
  num_turns: 1,
  duration_ms: 1,
  stop_reason: "end_turn",
  usage,
});
const replyTo = (text) =>
  `Stand-in reply ${turns}: ${text.replace(/\s+/g, " ").trim().slice(0, 60)}`;

function answer(text) {
  turns += 1;
  const reply = replyTo(text);
  out({
    type: "assistant",
    message: {
      id: `msg_stand_in_${turns}`,
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: reply }],
      stop_reason: "end_turn",
      usage,
    },
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: randomUUID(),
  });
  out(resultOf(reply));
  say(`answered turn ${turns}`);
}

function accept(message) {
  if (message.type === "control_request") {
    say(`control_request ${message.request?.subtype ?? "-"}`);
    out({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response: {} },
    });
    if (message.request?.subtype === "initialize" && !initialized) {
      initialized = true;
      out({ type: "system", subtype: "init", session_id: sessionId, model, tools: [] });
    }
    return;
  }
  if (message.type !== "user") {
    say(`ignored ${message.type ?? "-"}`);
    return;
  }
  const text = textOf(message.message?.content);
  say(`user ${JSON.stringify(text.slice(0, 80))}`);
  if (!text.includes("[slow]")) return answer(text);
  const timer = setTimeout(() => {
    waiting.delete(timer);
    answer(text);
  }, SLOW_MS);
  waiting.add(timer);
}

let buffer = "";
process.stdin.setEncoding("utf8");
if (oneShot) {
  // The whole input is the prompt; it is answered once it ends.
  process.stdin.on("data", (chunk) => (buffer += chunk));
  process.stdin.on("end", () => {
    const format = valueOf("--output-format") ?? "text";
    say(`one-shot ${format} ${JSON.stringify(buffer.slice(0, 80))}`);
    if (format === "stream-json") {
      out({ type: "system", subtype: "init", session_id: sessionId, model, tools: [] });
      answer(buffer);
    } else {
      turns += 1;
      const reply = replyTo(buffer);
      if (format === "json") out(resultOf(reply));
      else process.stdout.write(`${reply}\n`);
      say(`answered one-shot ${format}`);
    }
    process.exit(0);
  });
} else {
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      try {
        accept(JSON.parse(line));
      } catch (error) {
        say(`unreadable line: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
  process.stdin.on("end", () => {
    say(`input ended after ${turns} turns, ${waiting.size} unanswered`);
    for (const timer of waiting) clearTimeout(timer);
    process.exit(0);
  });
}
