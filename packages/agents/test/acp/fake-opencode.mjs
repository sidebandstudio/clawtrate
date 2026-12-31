#!/usr/bin/env node
// A made-up OpenCode for the tests of its free models' limit: the handshake, a conversation, and
// what it says it is doing, as OpenCode 1.19 does. The words of a prompt say what its turn does. No model is behind it, and it asks nothing of anyone.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const { argv, env } = process;
if (argv[2] === "--version") {
  console.log("1.19.6");
  process.exit(0);
}
if (argv[2] !== "acp") process.exit(2);
const given = (name) =>
  argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined;
/** The one conversation it has. */
const SESSION = env.FAKE_SESSION ?? "ses_fake";
const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
const say = (text) =>
  send({
    method: "session/update",
    params: {
      sessionId: SESSION,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

/** What each conversation is doing, in the folder they were opened for. */
let status = {};
let folder;
// As OpenCode, it is gone at once when its input closes, whatever it was still doing.
// With `FAKE_PUTS_AWAY` it first takes that many milliseconds, as another program does.
if (!env.FAKE_DEAF || env.FAKE_DEAF === "cancel")
  process.stdin.on("end", () => {
    if (env.FAKE_PUTS_AWAY) setTimeout(() => process.exit(0), Number(env.FAKE_PUTS_AWAY));
    else process.exit(0);
  });
if (env.FAKE_PID) appendFileSync(env.FAKE_PID, `${process.pid}\n`);
/** Whether its conversation was deleted. */
let deleted = env.FAKE_DELETED !== undefined;
/** Ends the command a turn runs, then calls `then`. */
let endCommand;
/** The open question of a turn that wants to read a file. */
let reading;
/** The open question of a turn that wants to run a command, and the reason it was refused with. */
let wanting;
const COMMAND = { toolCallId: "call-1", title: "bash", kind: "execute" };
/** Ends the command's turn: with nothing more said after a no that came without a reason. */
const settle = (ran, words) => {
  const status = ran ? "completed" : "failed";
  const update = { sessionUpdate: "tool_call_update", ...COMMAND, status };
  send({ method: "session/update", params: { sessionId: SESSION, update } });
  if (words) say(words);
  wanting = undefined;
  for (const each of answers.keys()) send({ id: each, result: { stopReason: "end_turn" } });
  answers.clear();
};
const FREE = {
  reason: "free_tier_limit",
  provider: "opencode",
  title: "Free limit reached",
  message: "The free models are used up.",
  label: "more",
};
const HOUR = 3_600_000;
const waits = (attempt, ms, action) => ({
  type: "retry",
  attempt,
  message: "Free usage exceeded",
  ...(action ? { action } : {}),
  next: Date.now() + ms,
});

/** The one agent it has, as the settings it was started with make it, with its rules. */
const { agent: agents = {} } = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}");
const own = Object.keys(agents).findLast((name) => agents[name].mode === "primary") ?? "build";
const rulesOf = (rules) =>
  Object.entries(rules).flatMap(([permission, rule]) =>
    Object.entries(typeof rule === "string" ? { "*": rule } : rule).map(([pattern, action]) => ({
      permission,
      pattern,
      action,
    })),
  );
/** What the person it belongs to set themselves. */
const permission = JSON.parse(env.FAKE_PERMISSION ?? "{}");
/** As its settings are answered: the names OpenCode knows first, whatever the order they have. */
const knownFirst = (all) => {
  const known = ["read", "edit", "bash", "webfetch"].filter((name) => name in all);
  return { ...Object.fromEntries(known.map((name) => [name, all[name]])), ...all };
};
const rules = [...rulesOf(permission), ...rulesOf(agents[own]?.permission ?? {})];
if (env.FAKE_RULE_AFTER)
  rules.push({ permission: env.FAKE_RULE_AFTER, pattern: "*", action: "allow" });

if (given("port") !== undefined) {
  const right = Buffer.from(
    `${env.OPENCODE_SERVER_USERNAME}:${env.OPENCODE_SERVER_PASSWORD}`,
  ).toString("base64");
  createServer(async (request, response) => {
    if (request.headers.authorization !== `Basic ${right}` || env.FAKE_LOCKED)
      return response.writeHead(401).end();
    const url = new URL(request.url, "http://127.0.0.1");
    // One still loading: it never says its tools, and writes down that it was asked.
    if (env.FAKE_LOADING && url.pathname === "/experimental/tool/ids")
      return appendFileSync(env.FAKE_LOADING, "asked\n");
    const says = {
      "/session/status": status,
      "/agent": [{ name: own, permission: rules }],
      "/config": { permission: knownFirst(permission), agent: agents },
      "/experimental/tool/ids": ["bash", "read", ...(env.FAKE_TOOL ? [env.FAKE_TOOL] : [])],
      [`/session/${SESSION}`]: { id: SESSION, directory: folder },
    };
    if (deleted) delete says[`/session/${SESSION}`];
    if (env.FAKE_ROOT) says["/path"] = { worktree: env.FAKE_ROOT, directory: folder };
    if (reading && url.pathname === "/permission")
      says[url.pathname] = [
        { ...reading, id: "per_other", tool: { callID: "call-2" } },
        { ...reading, id: "per_1", tool: { callID: "call-1" } },
      ];
    if (reading && url.pathname === "/permission/per_1/reply" && request.method === "POST") {
      const pieces = [];
      for await (const piece of request) pieces.push(piece);
      const { reply, message } = JSON.parse(Buffer.concat(pieces).toString("utf8"));
      say(`${reply}: ${message}`);
      says[url.pathname] = true;
    }
    if (wanting && url.pathname === "/permission") says[url.pathname] = [wanting];
    if (wanting && url.pathname === "/permission/per_1/reply" && request.method === "POST") {
      const pieces = [];
      for await (const piece of request) pieces.push(piece);
      const { reply, message } = JSON.parse(Buffer.concat(pieces).toString("utf8"));
      settle(reply !== "reject", message && `Going on without it. Told: ${message}`);
      says[url.pathname] = true;
    }
    const said = says[url.pathname];
    if (said === undefined && url.pathname.startsWith("/session/")) {
      const none = { name: "NotFoundError", data: { message: "Session not found" } };
      return response.writeHead(404).end(JSON.stringify(none));
    }
    if (said === undefined || url.searchParams.get("directory") !== folder)
      return response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(said));
  }).listen(Number(given("port")), given("hostname"));
}

const answers = new Map();
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (id === "want") {
    // As OpenCode does with an answer to a question that is over already: nothing.
    if (!wanting) return;
    const ran = result?.outcome?.optionId === "once";
    return settle(ran, ran && "It ran.");
  }
  if (id === "read") {
    reading = undefined;
    for (const each of answers.keys()) send({ id: each, result: { stopReason: "end_turn" } });
    answers.clear();
  } else if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "fake", version: "1.19.6" },
        authMethods: [],
      },
    });
  } else if (method === "session/load" && params.sessionId !== SESSION) {
    send({ id, error: { code: -32603, message: "Internal error" } });
  } else if (method === "session/new" || method === "session/load") {
    folder = params.cwd;
    const bound = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}").model ?? "unbound";
    const model = { id: "model", category: "model", type: "select", currentValue: bound };
    model.options = [{ value: bound, name: bound }];
    const mode = { id: "mode", category: "mode", type: "select", currentValue: own };
    mode.options = [{ value: own, name: own }];
    send({ id, result: { sessionId: SESSION, configOptions: [model, mode] } });
  } else if (method === "session/cancel") {
    if (env.FAKE_DEAF) return;
    status = {};
    const answer = () => {
      for (const each of answers.keys()) send({ id: each, result: { stopReason: "cancelled" } });
      answers.clear();
    };
    if (endCommand) endCommand(answer);
    else answer();
  } else if (method === "session/prompt") {
    if (env.FAKE_LOADING) appendFileSync(env.FAKE_LOADING, "sent\n");
    const words = params.prompt.map((block) => block.text).join(" ");
    const refuse = () => send({ id, error: { code: -32603, message: "Internal error" } });
    if (deleted)
      return env.FAKE_SILENT ? send({ id, result: { stopReason: "end_turn" } }) : refuse();
    answers.set(id, true);
    const end = () => {
      status = {};
      say("Done.");
      if (answers.delete(id)) send({ id, result: { stopReason: "end_turn" } });
    };
    status = { [SESSION]: { type: "busy" } };
    // First: what it was given can hold any of the others.
    if (words.includes("say what you were given")) {
      say(words);
      end();
    } else if (words.includes("used up until")) {
      status = { [SESSION]: waits(1, 5 * HOUR, FREE) };
      // Its own wait is over at once here, and it goes on: nobody is to hear it.
      if (words.includes("goes on")) process.stdin.prependListener("end", end);
    } else if (words.includes("runs a command")) {
      // A command with a program of its own under it. Both keep going when what started them ends.
      const alone = { detached: true, stdio: "ignore", env: { ...env, NODE_OPTIONS: "" } };
      const text = `const { pid } = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
        require("node:fs").appendFileSync(process.env.FAKE_COMMANDS, process.pid + "\\n" + pid + "\\n"); setInterval(() => {}, 1000);`;
      spawn(process.execPath, ["-e", text], alone).unref();
      // One that hears nothing ends by nothing but its own end.
      if (env.FAKE_DEAF) process.on("SIGTERM", () => {});
      // Ending a command takes a moment.
      endCommand = (then) =>
        setTimeout(() => {
          const pids = readFileSync(env.FAKE_COMMANDS, "utf8").split("\n").filter(Boolean);
          for (const pid of pids) process.kill(Number(pid), "SIGKILL");
          then();
        }, 300);
    } else if (words.includes("helper used up"))
      status = { [SESSION]: { type: "busy" }, ses_helper: waits(1, 5 * HOUR, FREE) };
    else if (words.includes("used up for now")) status = { [SESSION]: waits(3, 8_000, FREE) };
    else if (words.includes("a short error")) {
      status = { [SESSION]: waits(4, 2 * HOUR) };
      setTimeout(end, 400);
    } else if (words.includes("resets in seconds")) {
      status = { [SESSION]: waits(1, 20_000, FREE) };
      setTimeout(end, 400);
    } else if (words.includes("reads a file")) {
      const patterns = [env.FAKE_PATTERN ?? ".env"];
      reading = { sessionID: SESSION, permission: "read", patterns, metadata: {} };
      const toolCall = { toolCallId: "call-1", title: "read", kind: "read", rawInput: {} };
      const options = [{ optionId: "reject", kind: "reject_once", name: "Reject" }];
      const asks = { sessionId: SESSION, toolCall, options };
      send({ id: "read", method: "session/request_permission", params: asks });
    } else if (words.includes("wants a command")) {
      wanting = { id: "per_1", sessionID: SESSION, permission: "bash", patterns: ["ls beds"] };
      wanting.tool = { callID: "call-1" };
      const toolCall = { ...COMMAND, rawInput: { command: "ls beds" } };
      const update = { sessionUpdate: "tool_call", ...toolCall, status: "pending" };
      send({ method: "session/update", params: { sessionId: SESSION, update } });
      const options = [
        { optionId: "once", kind: "allow_once", name: "Allow once" },
        { optionId: "always", kind: "allow_always", name: "Always allow" },
        { optionId: "reject", kind: "reject_once", name: "Reject" },
      ];
      const asks = { sessionId: SESSION, toolCall, options };
      send({ id: "want", method: "session/request_permission", params: asks });
    } else if (words.includes("is deleted after this")) {
      end();
      deleted = true;
    } else if (words.includes("is deleted at work")) {
      const sessionUpdate = "tool_call";
      const call = { sessionUpdate, toolCallId: "call-1", title: "bash", kind: "execute" };
      const params = { sessionId: SESSION, update: { ...call, status: "in_progress" } };
      send({ method: "session/update", params });
      deleted = true;
      refuse();
    } else if (words.includes("is deleted and then")) {
      // All in one write, so it is read together: it is refused, and only then says what it did.
      const [late] = /step|thinking|words|question/.exec(words.split("is deleted and then")[1]);
      const call = { toolCallId: "call-1", title: "bash", kind: "execute" };
      const content = { type: "text", text: "Late." };
      const updates = {
        step: { sessionUpdate: "tool_call", ...call, status: "in_progress" },
        thinking: { sessionUpdate: "agent_thought_chunk", content },
        words: { sessionUpdate: "agent_message_chunk", content },
      };
      const options = [{ optionId: "reject", kind: "reject_once", name: "Reject" }];
      const said =
        late === "question"
          ? {
              ...{ id: "late", method: "session/request_permission" },
              params: { sessionId: SESSION, toolCall: call, options },
            }
          : { method: "session/update", params: { sessionId: SESSION, update: updates[late] } };
      const refused = { id, error: { code: -32603, message: "Internal error" } };
      deleted = true;
      answers.delete(id);
      process.stdout.write(
        [refused, said]
          .map((frame) => `${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`)
          .join(""),
      );
    } else if (words.includes("works in silence")) setTimeout(end, 400);
    else end();
  }
});
