#!/usr/bin/env node
// A made-up stand-in for pi's program, for the tests that run a real child process. It is shaped as
// pi's own documentation and source describe its RPC mode, its version, its list of models and its
// check of a sign-in (pi.dev/docs: rpc, rpc-commands, json, cli): no real pi was run to make it,
// and no model or account is behind it.
//
// - `--version` prints FAKE_PI_VERSION, or 1.5.1.
// - The providers signed in are FAKE_PI_PROVIDERS, split at commas: "fake" when it is not set, none
//   when it is empty. The models are fake/quick (no thinking) and fake/deep, and other/model-1.
//   Each model in FAKE_PI_REFUSE_MODELS, split at commas, is listed but can't be set.
//   FAKE_PI_MANY=<n> lists n more models that think first, many/m-1 to many/m-<n>, of the provider
//   "many". FAKE_PI_DEFAULT names the model it starts on, in place of the first it can run.
// - `auth check --provider <p> --json` says whether <p> is signed in. Without `--no-refresh` it
//   fails, as a check that could renew a sign-in.
// - `--list-models` lists the models it can run, or says there are none.
// - `--mode rpc` speaks pi's RPC on its standard input and output: one JSON object a line, read
//   split on line feeds only. Without `--no-approve` it won't start. With no provider signed in and
//   no `--model` it ends before it reads anything, as pi does.
// - `--session-id <id>` opens the conversation of that id, kept as a file under
//   PI_CODING_AGENT_DIR, or begins a new one under it. With no such folder it keeps nothing.
// - Each `--extension <path>` is loaded as pi loads one, its default export given a made-up `pi`:
//   its `registerMcpServer` keeps the server, `getMcpServers` gives every server kept, and its
//   `on("session_start")` handlers run once it has started, each error said as an `extension_error`.
//   FAKE_PI_NO_MCP=1 leaves `registerMcpServer` out. FAKE_PI_OWN_EXTENSION is the path of an
//   extension of the person's own, loaded first unless `--no-extensions`. A server kept connects
//   only while pi's own MCP extension loads: always, but with `--no-extensions` only when it is
//   named (`--extension builtin:mcp`).
// - Unless `--no-context-files`, it reads the first of pi's context files in the folder it runs in
//   (`AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`), and no other, as pi does.
// - What a prompt runs is in `run` below, by its words. A prompt that starts with "/" runs no
//   model: it is one of the commands of an extension, and is said to be handled.
// - FAKE_PI_LOG, when set, is a file each run adds lines to: how it was started, each record it
//   read, and what it noticed of its variables.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const log = (entry) => {
  const file = process.env.FAKE_PI_LOG;
  if (file) appendFileSync(file, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
};
log({ started: argv });

const signedIn = (process.env.FAKE_PI_PROVIDERS ?? "fake").split(",").filter(Boolean);
const unset = (process.env.FAKE_PI_REFUSE_MODELS ?? "").split(",").filter(Boolean);
const usage = (input, output, total) => ({
  input,
  output,
  cacheRead: 2,
  cacheWrite: 1,
  totalTokens: input + output + 3,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
});
const ZERO = usage(0, 0, 0);
/** Every model pi knows of, signed in or not. */
const CATALOG = [
  { provider: "fake", id: "quick", name: "Quick", reasoning: false, levels: ["off"] },
  {
    provider: "fake",
    id: "deep",
    name: "Deep",
    reasoning: true,
    levels: ["off", "minimal", "low", "medium", "high"],
  },
  { provider: "other", id: "model-1", name: "Model One", reasoning: true, levels: ["off", "high"] },
];
CATALOG.unshift(
  ...Array.from({ length: Number(process.env.FAKE_PI_MANY ?? 0) }, (_, at) => ({
    provider: "many",
    id: `m-${at + 1}`,
    name: `M ${at + 1}`,
    reasoning: true,
    levels: ["off", "low"],
  })),
);
const shown = ({ levels: _levels, ...model }) => ({
  ...model,
  api: "fake",
  baseUrl: "http://fake.invalid",
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200000,
  maxTokens: 32000,
});
const available = () => CATALOG.filter((model) => signedIn.includes(model.provider));

const option = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
/** Every value given after `name`, in order. */
const options = (name) => argv.flatMap((arg, at) => (arg === name ? [argv[at + 1]] : []));

if (argv[0] === "--version") {
  process.stdout.write(`${process.env.FAKE_PI_VERSION ?? "1.5.1"}\n`);
  process.exit(0);
}

if (argv[0] === "auth" && argv[1] === "check") {
  if (!argv.includes("--no-refresh") || !argv.includes("--json")) process.exit(2);
  const provider = option("--provider");
  if (!CATALOG.some((model) => model.provider === provider)) {
    process.stdout.write(
      `${JSON.stringify({ status: "invalid", reason: "provider_not_found" })}\n`,
    );
    process.exit(2);
  }
  const ready = signedIn.includes(provider);
  const said = ready
    ? { provider, status: "ready", source: "stored" }
    : { provider, status: "not_ready", reason: "credentials_not_configured" };
  process.stdout.write(`${JSON.stringify(said)}\n`);
  process.exit(ready ? 0 : 1);
}

if (argv.includes("--list-models")) {
  const models = available();
  if (models.length === 0) {
    process.stdout.write(
      "No models available. Use /login to log into a provider via OAuth or API key. See:\n",
    );
  } else {
    process.stdout.write("provider  model  context  max-out  thinking  images\n");
    for (const model of models)
      process.stdout.write(
        `${model.provider}  ${model.id}  200K  32K  ${model.reasoning ? "yes" : "no"}  yes\n`,
      );
  }
  process.exit(0);
}

if (option("--mode") !== "rpc" || !argv.includes("--no-approve")) process.exit(2);

// --- The RPC mode -------------------------------------------------------------------------------

const out = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const respond = (id, command, data) =>
  out({ id, type: "response", command, success: true, ...(data === undefined ? {} : { data }) });
const refuse = (id, command, error) =>
  out({ id, type: "response", command, success: false, error });

const modelArg = option("--model");
if (modelArg === undefined && available().length === 0) {
  process.stderr.write(
    "No models available. Use /login to log into a provider via OAuth or API key.\n",
  );
  process.exit(1);
}
const byName = (named) => CATALOG.find((model) => `${model.provider}/${model.id}` === named);
let model =
  modelArg === undefined
    ? process.env.FAKE_PI_DEFAULT === undefined
      ? available()[0]
      : byName(process.env.FAKE_PI_DEFAULT)
    : byName(modelArg);
if (model === undefined) {
  process.stderr.write(
    `Model "${modelArg}" not found. Use --list-models to see available models.\n`,
  );
  process.exit(1);
}
const clamp = (level) => {
  if (model.levels.includes(level)) return level;
  const order = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const below = order.slice(0, order.indexOf(level) + 1).reverse();
  return below.find((each) => model.levels.includes(each)) ?? model.levels[0];
};
/** The level pi's settings name, which a model it is switched to starts on. */
const SETTINGS_LEVEL = "medium";
let thinkingLevel = clamp(option("--thinking") ?? SETTINGS_LEVEL);

// The conversation: its id, and its messages, kept as a file once it has one.
const home = process.env.PI_CODING_AGENT_DIR;
const asked = argv.includes("--no-session") ? undefined : option("--session-id");
const sessionId = asked ?? `fake-${process.pid}`;
const sessionFile = home && asked ? join(home, "fake-sessions", `${asked}.json`) : undefined;
let messages = [];
if (sessionFile !== undefined && existsSync(sessionFile)) {
  messages = JSON.parse(readFileSync(sessionFile, "utf8")).messages;
} else if (asked !== undefined) {
  process.stderr.write(
    `Warning: No project session found with id '${asked}'; creating a new session with that id.\n`,
  );
}
const save = () => {
  if (sessionFile === undefined || messages.length === 0) return;
  mkdirSync(join(home, "fake-sessions"), { recursive: true });
  writeFileSync(sessionFile, JSON.stringify({ messages }));
};

// The instructions it was given, and the extension that gives it the engine's tools.
const instructionsFile = option("--append-system-prompt");
const instructions =
  instructionsFile !== undefined && existsSync(instructionsFile)
    ? readFileSync(instructionsFile, "utf8")
    : instructionsFile;
// The one context file of its folder pi reads itself: the first there, unless told to read none.
const contextFile = argv.includes("--no-context-files")
  ? null
  : (["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"].find((name) => existsSync(name)) ?? null);
const servers = new Map();
const onStart = [];
const noExtensions = argv.includes("--no-extensions");
const given = options("--extension");
const builtins = noExtensions
  ? given.filter((path) => path.startsWith("builtin:")).map((path) => path.slice(8))
  : ["llama.cpp", "codemode", "tool-search", "mcp"];
const own = process.env.FAKE_PI_OWN_EXTENSION;
const extensions = [
  ...(own !== undefined && !noExtensions ? [own] : []),
  ...given.filter((path) => !path.startsWith("builtin:")),
];
for (const path of extensions) {
  const onStartOf = (handler) => onStart.push({ path, handler: (event) => handler(event, { pi }) });
  const pi = {
    on: (event, handler) => event === "session_start" && onStartOf(handler),
    getMcpServers: () => [...servers].map(([name, config]) => ({ name, config })),
    ...(process.env.FAKE_PI_NO_MCP === "1"
      ? {}
      : { registerMcpServer: (name, config) => void servers.set(name, config) }),
  };
  try {
    const source = readFileSync(path, "utf8");
    const loaded = await import(
      `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
    );
    loaded.default(pi);
  } catch (error) {
    process.stderr.write(`Failed to load extension "${path}": ${error.message}\n`);
    process.exit(1);
  }
}
/** The tool servers pi connects: none without its own MCP extension. */
const connected = builtins.includes("mcp") ? servers : new Map();
log({
  noticed: {
    instructions,
    contextFile,
    builtins,
    servers: Object.fromEntries(servers),
    urlLeft: process.env.CLAWTRATE_TOOL_SERVER_URL !== undefined,
    tokenLeft: process.env.CLAWTRATE_TOOL_SERVER_TOKEN !== undefined,
  },
});
for (const { path, handler } of onStart) {
  try {
    await handler({ type: "session_start" });
  } catch (error) {
    out({
      type: "extension_error",
      extensionPath: path,
      event: "session_start",
      error: error.message,
    });
  }
}

// --- A run --------------------------------------------------------------------------------------

/** The run under way: aborted or not, the words queued into it, and what wakes it. */
let running;
let steering = [];
const queueUpdate = () => out({ type: "queue_update", steering: [...steering], followUp: [] });
/** Answers waiting for the run to settle: aborts. */
let settled = [];
/** Requests of an extension's dialog waiting for an answer, by id. */
const dialogs = new Map();

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const reply = (content, used, stopReason = "stop", errorMessage) => ({
  role: "assistant",
  content,
  api: "fake",
  provider: model.provider,
  model: model.id,
  usage: used,
  stopReason,
  ...(errorMessage === undefined ? {} : { errorMessage }),
  timestamp: Date.now(),
});

/**
 * Streams `words` as one reply, in pieces, and ends it for `stopReason`; an abort meanwhile ends it
 * as aborted.
 */
async function say(words, used = usage(10, 5, 0.25), stopReason = "stop") {
  out({ type: "message_start", message: reply([], ZERO, "pending") });
  out({
    type: "message_update",
    usage: ZERO,
    assistantMessageEvent: { type: "text_start", contentIndex: 0 },
  });
  const pieces = words.match(/.{1,6}/gsu) ?? [];
  let said = "";
  for (const piece of pieces) {
    await tick();
    if (running.aborted) break;
    said += piece;
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: piece },
    });
  }
  if (running.aborted) {
    const message = reply([{ type: "text", text: said }], used, "aborted", "Request was aborted");
    out({ type: "message_end", message });
    return message;
  }
  out({
    type: "message_update",
    usage: used,
    assistantMessageEvent: { type: "text_end", contentIndex: 0, content: words },
  });
  const message = reply([{ type: "text", text: words }], used, stopReason);
  out({ type: "message_end", message });
  messages.push(message);
  return message;
}

/** Waits until the run is aborted, or words are queued into it. */
function waitForWords() {
  return new Promise((resolve) => {
    running.wake = resolve;
    if (running.aborted || steering.length > 0) resolve();
  });
}

/** Takes the next words queued into the run, as pi does at a turn's end. */
function takeSteering() {
  const [text] = steering;
  if (text === undefined) return undefined;
  steering = steering.slice(1);
  queueUpdate();
  const message = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
  out({ type: "message_start", message });
  out({ type: "message_end", message });
  messages.push(message);
  return text;
}

async function tool(toolCallId, toolName, args, result, isError = false) {
  out({ type: "tool_execution_start", toolCallId, toolName, args });
  await tick();
  out({
    type: "tool_execution_update",
    toolCallId,
    toolName,
    args,
    partialResult: { content: [] },
  });
  out({
    type: "tool_execution_end",
    toolCallId,
    toolName,
    result: { content: [{ type: "text", text: result }], details: {} },
    isError,
    durationMs: 3,
  });
}

/** What the prompt's words run. */
async function run(text, images) {
  const user = {
    role: "user",
    content: [{ type: "text", text }, ...images],
    timestamp: Date.now(),
  };
  out({ type: "agent_start" });
  out({ type: "turn_start" });
  out({ type: "message_start", message: user });
  out({ type: "message_end", message: user });
  messages.push(user);
  // Words left in its queue from before go in first, as pi's loop takes them as a run starts.
  const early = [];
  for (let words = takeSteering(); words !== undefined; words = takeSteering()) early.push(words);
  let last;
  if (text.includes("go on and on")) {
    // Cut off at the model's output limit, and nothing more.
    last = await say("This answer goes on and on until", usage(10, 32000, 1), "length");
  } else if (text.includes("cut, then go on")) {
    // Cut off in a tool call, which pi fails and then goes on after.
    const call = { type: "toolCall", id: "call-3", name: "write", arguments: {} };
    const cut = reply([{ type: "text", text: "Writing it" }, call], usage(10, 32000, 1), "length");
    out({ type: "message_start", message: reply([], ZERO, "pending") });
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Writing it" },
    });
    out({ type: "message_end", message: cut });
    messages.push(cut);
    await tool("call-3", "write", {}, "The call was cut off at the output limit", true);
    out({ type: "turn_end", message: cut, toolResults: [] });
    out({ type: "turn_start" });
    last = await say("Finished after all.");
  } else if (text.includes("end on words")) {
    // Ends as soon as words are queued, before it takes them: they stay in its queue.
    await waitForWords();
    last = await say("Done.");
  } else if (text.includes("end before words")) {
    // Words sent into it are queued only once it has settled.
    running.endsBeforeWords = true;
    await waitForWords();
    last = await say("Done.");
  } else if (text.includes("use a tool")) {
    out({ type: "message_start", message: reply([], ZERO, "pending") });
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Look at " },
    });
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: {
        type: "thinking_end",
        contentIndex: 0,
        content: "Look at the files.",
      },
    });
    const call = { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } };
    const asking = reply(
      [{ type: "thinking", thinking: "Look at the files." }, call],
      usage(100, 20, 0.5),
      "toolUse",
    );
    out({ type: "message_end", message: asking });
    messages.push(asking);
    await tool("call-1", "bash", { command: "ls" }, "a.txt");
    await tool("call-2", "edit", { path: "notes.md" }, "No such text", true);
    out({ type: "turn_end", message: asking, toolResults: [] });
    out({ type: "turn_start" });
    last = await say("Done.", usage(50, 10, 0.25));
  } else if (text.includes("call the engine's tool")) {
    const server = connected.get("clawtrate");
    let answer;
    try {
      if (server === undefined) throw new Error("no such tool server");
      const response = await fetch(server.url, {
        method: "POST",
        headers: { ...server.headers, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "ping" },
        }),
      });
      answer = await response.text();
    } catch (error) {
      answer = `failed: ${error.message}`;
    }
    await tool("call-9", "mcp__clawtrate__ping", {}, answer);
    last = await say(`The engine said ${answer}.`);
  } else if (text.includes("wait")) {
    // Says it began, then waits for words or a stop; words queued are taken and answered.
    out({ type: "message_start", message: reply([], ZERO, "pending") });
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    });
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Working" },
    });
    await waitForWords();
    if (running.aborted) {
      last = reply(
        [{ type: "text", text: "Working" }],
        usage(5, 1, 0),
        "aborted",
        "Request was aborted",
      );
      out({ type: "message_end", message: last });
    } else {
      const working = reply([{ type: "text", text: "Working" }], usage(5, 1, 0));
      out({ type: "message_end", message: working });
      messages.push(working);
      out({ type: "turn_end", message: working, toolResults: [] });
      const heard = [];
      for (let words = takeSteering(); words !== undefined; words = takeSteering())
        heard.push(words);
      out({ type: "turn_start" });
      last = await say(`Heard: ${heard.join(" | ")}`);
    }
  } else if (text.includes("never stop")) {
    // Ignores an abort: a run that never settles.
    await new Promise(() => {});
  } else if (text.includes("exit now")) {
    out({ type: "message_start", message: reply([], ZERO, "pending") });
    out({
      type: "message_update",
      usage: ZERO,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Leaving" },
    });
    await tick();
    process.exit(3);
  } else if (text.includes("fail")) {
    last = reply([], usage(3, 0, 0), "error", "The model is overloaded");
    out({ type: "message_start", message: last });
    out({ type: "message_end", message: last });
  } else if (text.includes("retry")) {
    const failed = reply([], ZERO, "error", "429 rate limited");
    out({ type: "message_start", message: failed });
    out({ type: "message_end", message: failed });
    out({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 5,
      errorMessage: "429 rate limited",
    });
    await tick();
    out({ type: "auto_retry_end", success: true, attempt: 2 });
    last = await say("Second time lucky.");
  } else if (text.includes("compact")) {
    out({ type: "compaction_start", reason: "threshold" });
    await tick();
    out({
      type: "compaction_end",
      reason: "threshold",
      result: {
        summary: "So far.",
        firstKeptEntryId: "e1",
        tokensBefore: 9000,
        usage: usage(1000, 100, 0.5),
      },
      aborted: false,
      willRetry: false,
    });
    last = await say("Shorter now.");
  } else if (text.includes("at once")) {
    // A reply given whole as it ends, none of it streamed.
    out({ type: "message_start", message: reply([], ZERO, "pending") });
    last = reply(
      [
        { type: "thinking", thinking: "No need to stream." },
        { type: "text", text: "All at once." },
      ],
      usage(10, 5, 0.25),
    );
    out({ type: "message_end", message: last });
    messages.push(last);
  } else if (text.includes("ask me")) {
    const id = "dialog-1";
    const answered = new Promise((resolve) => dialogs.set(id, resolve));
    out({
      type: "extension_ui_request",
      id,
      method: "confirm",
      title: "Go ahead?",
      message: "It can't be undone.",
    });
    out({
      type: "extension_ui_request",
      id: "note-1",
      method: "notify",
      message: "Just so you know",
      notifyType: "info",
    });
    const answer = await answered;
    last = await say(answer.cancelled === true ? "Dismissed." : "Answered.");
  } else if (text.includes("show the key")) {
    const token = servers.get("clawtrate")?.headers?.Authorization ?? "none";
    last = await say(`The key is ${token}.`);
  } else if (text.includes("what did I say")) {
    const first = messages.find((message) => message.role === "user");
    const words = first.content.find((part) => part.type === "text").text;
    last = await say(`First: ${words}`);
  } else if (text.includes("which model")) {
    last = await say(`On ${model.provider}/${model.id}, thinking ${thinkingLevel}.`);
  } else if (text.includes("instructions")) {
    last = await say(`Told: ${instructions ?? "nothing"}`);
  } else if (images.length > 0) {
    last = await say(
      `I see ${images.length} picture${images.length === 1 ? "" : "s"} (${images[0].mimeType}).`,
    );
  } else {
    last = await say(
      early.length > 0 ? `Hello there. Also heard: ${early.join(" | ")}` : "Hello there.",
    );
  }
  out({ type: "turn_end", message: last, toolResults: [] });
  out({ type: "agent_end", messages: [], willRetry: false });
  const aborted = running.aborted;
  running = undefined;
  save();
  out({ type: "agent_settled", aborted });
  for (const done of settled.splice(0)) done();
}

// --- The commands -------------------------------------------------------------------------------

function handle(command) {
  const { id, type } = command;
  log({ read: command });
  switch (type) {
    case "extension_ui_response": {
      const waiting = dialogs.get(command.id);
      dialogs.delete(command.id);
      return waiting?.(command);
    }
    case "get_state":
      return respond(id, type, {
        model: shown(model),
        thinkingLevel,
        isStreaming: running !== undefined,
        isCompacting: false,
        steeringMode: "one-at-a-time",
        followUpMode: "one-at-a-time",
        sessionId,
        autoCompactionEnabled: true,
        messageCount: messages.length,
        pendingMessageCount: steering.length,
      });
    case "get_available_models":
      return respond(id, type, { models: available().map(shown) });
    case "get_available_thinking_levels":
      return respond(id, type, { levels: model.levels });
    case "set_model": {
      const found = available().find(
        (each) => each.provider === command.provider && each.id === command.modelId,
      );
      if (found === undefined)
        return refuse(id, type, `Model not found: ${command.provider}/${command.modelId}`);
      if (unset.includes(`${found.provider}/${found.id}`))
        return refuse(id, type, `No API key for ${found.provider}/${found.id}`);
      model = found;
      thinkingLevel = clamp(SETTINGS_LEVEL);
      return respond(id, type, shown(found));
    }
    case "set_thinking_level":
      thinkingLevel = clamp(command.level);
      return respond(id, type);
    case "clear_queue": {
      const cleared = { steering, followUp: [] };
      steering = [];
      queueUpdate();
      return respond(id, type, cleared);
    }
    case "abort":
      if (running === undefined) return respond(id, type);
      running.aborted = true;
      running.wake?.();
      settled.push(() => respond(id, type));
      return;
    case "steer": {
      // Queued whether or not a run is under way: it never begins one.
      const text = String(command.message);
      if (text.startsWith("/")) return respond(id, type, { disposition: "handled" });
      const queue = () => {
        steering.push(text);
        queueUpdate();
        respond(id, type, { disposition: "queued" });
      };
      if (running?.endsBeforeWords) {
        settled.push(queue);
        return running.wake?.();
      }
      queue();
      return running?.wake?.();
    }
    case "prompt": {
      const text = String(command.message);
      const images = command.images ?? [];
      if (text.startsWith("/")) return respond(id, type, { disposition: "handled" });
      if (running !== undefined) {
        if (command.streamingBehavior !== "steer" && command.streamingBehavior !== "followUp")
          return refuse(
            id,
            type,
            "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
          );
        steering.push(text);
        queueUpdate();
        respond(id, type, { disposition: "queued" });
        return running.wake?.();
      }
      if (!signedIn.includes(model.provider))
        return refuse(
          id,
          type,
          `No API key found for ${model.provider}.\n\nUse /login to log into a provider via OAuth or API key.`,
        );
      running = { aborted: false };
      respond(id, type, { disposition: "started" });
      return void run(text, images);
    }
    default:
      return refuse(id, type, `Unknown command: ${type}`);
  }
}

// Split on line feeds alone: a record can hold U+2028 and U+2029 in its strings.
let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  pending += chunk;
  for (let at = pending.indexOf("\n"); at !== -1; at = pending.indexOf("\n")) {
    const line = pending.slice(0, at).replace(/\r$/u, "");
    pending = pending.slice(at + 1);
    if (line.trim() === "") continue;
    let command;
    try {
      command = JSON.parse(line);
    } catch (error) {
      out({
        type: "response",
        command: "parse",
        success: false,
        error: `Failed to parse command: ${error.message}`,
      });
      continue;
    }
    handle(command);
  }
});
// Its input closed: it ends, as pi does.
process.stdin.on("end", () => {
  save();
  process.exit(0);
});
