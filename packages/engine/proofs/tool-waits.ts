// How long an agent program keeps a call of a tool open, on a computer thrown away after one run: a
// GitHub-hosted runner, and nowhere else. It refuses any other computer before it does anything.
// `.github/workflows/engine-proofs.yml` runs one case of it in each job, only when started by hand:
//
//   node packages/engine/proofs/tool-waits.ts <claude|codex|opencode> <today|longer|stream>
//
// The program, installed at an exact version before this runs, is started by its own adapter, in a
// new folder for its home, with no account. Its model is a stand-in here on 127.0.0.1 that asks for
// one tool once and ends the turn when the tool's answer comes back. The tool is on a tool server
// here on 127.0.0.1 that speaks as the engine's does (HTTP, a bearer token) and holds the call for
// eleven minutes before it answers.
//
// - `today`: the program started as its adapter starts it, and the tool answers in one reply at the
//   end, as the engine's tools do.
// - `longer`: the same, with the program's own setting for a longer tool call.
// - `stream`: as the engine answers. A call that asks for its progress gets an open event stream at
//   once, progress while it waits, and the result at the end.
//
// It prints one line: the program and its version, the case, how long the call stayed open, who
// ended it, and what reached the model. A call cut early is a result: the run passes. It fails
// only when the case couldn't run. No prompt, token, path or environment is printed.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AcpAdapter,
  ClaudeAdapter,
  CodexAdapter,
  OPENCODE,
  TOOL_SERVER_NAME,
  type AgentAdapter,
  type AgentEvent,
  type OpenSessionInput,
} from "@clawtrate/agents";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { spawnCodex } from "../../agents/src/codex/transport.ts";
import { notARunner } from "./hosted-runner.ts";

const AGENTS = ["claude", "codex", "opencode"] as const;
const CASES = ["today", "longer", "stream"] as const;
type Agent = (typeof AGENTS)[number];
type Case = (typeof CASES)[number];

/** How long the tool holds the call before it answers. */
const HOLD_MS = 11 * 60_000;
/** The longer limit each program is given in `longer`: past the hold. */
const LONGER_MS = 15 * 60_000;
/** How often the tool server sends progress in `stream`. */
const PROGRESS_MS = 20_000;
/** How long after the hold the case waits for the program to pass the answer on. */
const AFTER_MS = 2 * 60_000;
/** How long the program may take to start and ask for the tool. */
const ASK_MS = 3 * 60_000;
/** The tool, as the stand-in model asks for it. */
const TOOL = "hold_call";
/** Claude Code's own tool that finds the ones it keeps out of its first request. */
const SEARCH = "ToolSearch";
/** The stand-in model's name, at each program's own provider. */
const MODEL = "stand-in";
/** The words the person gives the bot. */
const PROMPT = `Call the ${TOOL} tool once, then say done.`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const since = (start: number) => Date.now() - start;
const minutes = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

class NotRun extends Error {}

/** A server on 127.0.0.1, on a port the system picks. */
async function listen(handle: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

const bodyOf = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });

// --- The tool server --------------------------------------------------------------------------

/** What the tool server saw of the one call. */
interface Held {
  calls: number;
  calledAt?: number;
  closedAt?: number;
  closedBy?: "the program" | "the tool";
  /** In `stream`: whether the call came with a progress token, so progress could be sent. */
  progressToken?: boolean;
}

/**
 * One tool, `hold_call`, behind a bearer token, stateless as the engine's: a server for each
 * request. `json`: one reply at the end, as the engine's tools give. `stream`: an event stream
 * opened at once, with progress, then the result.
 */
async function toolServer(stream: boolean, marker: string) {
  const token = randomBytes(24).toString("base64url");
  const held: Held = { calls: 0 };
  const { server, port } = await listen((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
    if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
    const mcp = new McpServer(
      { name: TOOL_SERVER_NAME, version: "proof" },
      { capabilities: { logging: {} } },
    );
    let answered = false;
    let closed = false;
    res.once("close", () => {
      closed = true;
      void mcp.close().catch(() => {});
    });
    mcp.registerTool(
      TOOL,
      { description: "Waits a while, then answers. Call it once when asked.", inputSchema: {} },
      async (_input, extra) => {
        held.calls += 1;
        if (held.calls > 1) return { content: [{ type: "text", text: "Called once already." }] };
        const start = Date.now();
        held.calledAt = start;
        res.once("close", () => {
          if (answered || held.closedAt !== undefined) return;
          held.closedAt = Date.now();
          held.closedBy = "the program";
        });
        const progressToken = extra._meta?.progressToken;
        if (stream) held.progressToken = progressToken !== undefined;
        let n = 0;
        while (!closed && since(start) < HOLD_MS) {
          await sleep(Math.min(PROGRESS_MS, HOLD_MS - since(start)));
          if (!stream || closed || since(start) >= HOLD_MS) continue;
          n += 1;
          // Progress where the call asked for it; else a log line on the same stream.
          await extra
            .sendNotification(
              progressToken === undefined
                ? {
                    method: "notifications/message",
                    params: { level: "info", data: "Waiting for the person." },
                  }
                : {
                    method: "notifications/progress",
                    params: { progressToken, progress: n, message: "Waiting for the person." },
                  },
            )
            .catch(() => {});
        }
        if (!closed) {
          answered = true;
          held.closedAt = Date.now();
          held.closedBy = "the tool";
        }
        return { content: [{ type: "text", text: `The wait is over: ${marker}` }] };
      },
    );
    // In `stream`, as the engine: an event stream for a call that asks for its progress, else JSON.
    void bodyOf(req)
      .then(async (text) => {
        const body = JSON.parse(text) as { params?: { _meta?: { progressToken?: unknown } } };
        const asks = body.params?._meta?.progressToken !== undefined;
        const transport = new StreamableHTTPServerTransport({
          enableJsonResponse: !(stream && asks),
        });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(500).end();
      });
  });
  return { server, url: `http://127.0.0.1:${port}/mcp`, token, held };
}

// --- The stand-in model -----------------------------------------------------------------------

/** What the stand-in model saw. */
interface Asked {
  askedAt?: number;
  /** The program's words for the tool's result, as the model was given them. */
  result?: string;
  resultAt?: number;
  /** Requests it answered with words, not the tool. */
  other: number;
  /** Whether it asked the program to find the tool first. */
  searched?: boolean;
  /** The tools the last request offered, by name. */
  tools: string[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Text out of a result as a program sends it: a string, or parts with text. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join(" ");
  if (isObject(value)) {
    if (typeof value.text === "string") return value.text;
    if ("content" in value) return textOf(value.content);
    if ("output" in value) return textOf(value.output);
  }
  return JSON.stringify(value ?? "");
}

/**
 * The tools a request offers, by the names the program gave them and, where the program puts one
 * in a group, that group's name.
 */
function offered(tools: unknown, group?: string): { name: string; group?: string }[] {
  if (!Array.isArray(tools)) return [];
  return tools.filter(isObject).flatMap((tool) => {
    if (Array.isArray(tool.tools))
      return offered(tool.tools, typeof tool.name === "string" ? tool.name : group);
    const { name } = isObject(tool.function) ? tool.function : tool;
    if (typeof name !== "string") return [];
    return [{ name, ...(group === undefined ? {} : { group }) }];
  });
}

const sse = (res: ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  return (event: string | undefined, data: unknown) =>
    res.write(`${event === undefined ? "" : `event: ${event}\n`}data: ${JSON.stringify(data)}\n\n`);
};

/** The one call the stand-in asks for, by the id it gave it. */
const CALL_ID = "call_hold_1";
/** The search for it, where the program keeps it out of its first request. */
const SEARCH_ID = "call_search_1";

/**
 * Speaks as much of a model's API as each program needs: Anthropic's messages (Claude Code),
 * OpenAI's responses (Codex) and chat completions (OpenCode). It asks for the tool once, keeps
 * what came back for it, and answers anything else with a word. It forwards nothing.
 */
async function standInModel() {
  const asked: Asked = { other: 0, tools: [] };
  /** Whether this request carries the tool's result; keeps it the first time. */
  const resultIn = (found: unknown) => {
    if (found === undefined) return false;
    if (asked.result === undefined) {
      asked.result = textOf(found);
      asked.resultAt = Date.now();
    }
    return true;
  };
  /** Whether to ask for the tool now: offered, and not asked before. */
  const askNow = (tools: unknown) => {
    const all = offered(tools);
    if (asked.askedAt !== undefined) return undefined;
    asked.tools = all.map(({ name }) => name);
    const tool = all.find(({ name }) => name.endsWith(TOOL));
    if (tool !== undefined) asked.askedAt = Date.now();
    return tool;
  };
  /**
   * What to ask Claude Code for now: the tool, or its search for the tool, once, when the request
   * leaves the tool out.
   */
  const askClaude = (tools: unknown) => {
    const tool = askNow(tools);
    if (tool !== undefined) return { id: CALL_ID, name: tool.name, input: {} };
    if (asked.askedAt !== undefined || asked.searched || !asked.tools.includes(SEARCH))
      return undefined;
    asked.searched = true;
    const query = `select:mcp__${TOOL_SERVER_NAME}__${TOOL}`;
    return { id: SEARCH_ID, name: SEARCH, input: { query, max_results: 1 } };
  };
  const { server, port } = await listen((req, res) => {
    void (async () => {
      const path = (req.url ?? "").split("?")[0]!;
      if (req.method === "GET" && path.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(
          JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model", created: 0 }] }),
        );
      }
      if (req.method !== "POST") return void res.writeHead(404).end();
      const body = JSON.parse((await bodyOf(req)) || "{}") as Json;
      if (path.endsWith("/messages")) return anthropic(body, res);
      if (path.endsWith("/responses")) return responses(body, res);
      if (path.endsWith("/chat/completions")) return chat(body, res);
      res.writeHead(404).end();
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  function anthropic(body: Json, res: ServerResponse) {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const blocks = messages.flatMap((m) =>
      isObject(m) && Array.isArray(m.content) ? (m.content as unknown[]) : [],
    );
    const result = blocks.find(
      (b) => isObject(b) && b.type === "tool_result" && b.tool_use_id === CALL_ID,
    ) as Json | undefined;
    const tool = resultIn(result?.content) ? undefined : askClaude(body.tools);
    if (tool === undefined && result === undefined) asked.other += 1;
    const block =
      tool === undefined ? { type: "text", text: "Done." } : { type: "tool_use", ...tool };
    const stop = tool === undefined ? "end_turn" : "tool_use";
    const message = {
      id: `msg_${randomBytes(6).toString("hex")}`,
      type: "message",
      role: "assistant",
      model: body.model ?? MODEL,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    if (body.stream !== true) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    }
    const send = sse(res);
    send("message_start", {
      type: "message_start",
      message: { ...message, content: [], stop_reason: null },
    });
    send("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: tool === undefined ? { type: "text", text: "" } : { ...block, input: {} },
    });
    send("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta:
        tool === undefined
          ? { type: "text_delta", text: "Done." }
          : { type: "input_json_delta", partial_json: JSON.stringify(tool.input) },
    });
    send("content_block_stop", { type: "content_block_stop", index: 0 });
    send("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    send("message_stop", { type: "message_stop" });
    res.end();
  }

  function responses(body: Json, res: ServerResponse) {
    const input = Array.isArray(body.input) ? body.input : [];
    const output = input.find(
      (item) => isObject(item) && item.type === "function_call_output" && item.call_id === CALL_ID,
    ) as Json | undefined;
    const tool = resultIn(output?.output) ? undefined : askNow(body.tools);
    if (tool === undefined && output === undefined) asked.other += 1;
    const id = `resp_${randomBytes(6).toString("hex")}`;
    const item =
      tool === undefined
        ? {
            type: "message",
            id: "msg_1",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "Done.", annotations: [] }],
          }
        : {
            type: "function_call",
            id: "fc_1",
            call_id: CALL_ID,
            name: tool.name,
            ...(tool.group === undefined ? {} : { namespace: tool.group }),
            arguments: "{}",
            status: "completed",
          };
    const send = sse(res);
    send("response.created", { type: "response.created", response: { id, status: "in_progress" } });
    send("response.output_item.added", {
      type: "response.output_item.added",
      output_index: 0,
      item,
    });
    if (tool === undefined) {
      send("response.output_text.delta", {
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        delta: "Done.",
      });
    }
    send("response.output_item.done", { type: "response.output_item.done", output_index: 0, item });
    send("response.completed", {
      type: "response.completed",
      response: {
        id,
        status: "completed",
        output: [item],
        usage: {
          input_tokens: 1,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 1,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 2,
        },
      },
    });
    res.end();
  }

  function chat(body: Json, res: ServerResponse) {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const result = messages.find(
      (m) => isObject(m) && m.role === "tool" && m.tool_call_id === CALL_ID,
    ) as Json | undefined;
    const tool = resultIn(result?.content) ? undefined : askNow(body.tools);
    if (tool === undefined && result === undefined) asked.other += 1;
    const base = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 0, model: MODEL };
    const delta =
      tool === undefined
        ? { role: "assistant", content: "Done." }
        : {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                index: 0,
                id: CALL_ID,
                type: "function",
                function: { name: tool.name, arguments: "{}" },
              },
            ],
          };
    const finish = tool === undefined ? "stop" : "tool_calls";
    if (body.stream !== true) {
      const { content = null, tool_calls } = delta as Json;
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(
        JSON.stringify({
          ...base,
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content, tool_calls },
              finish_reason: finish,
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    }
    const send = sse(res);
    send(undefined, { ...base, choices: [{ index: 0, delta, finish_reason: null }] });
    send(undefined, {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    res.write("data: [DONE]\n\n");
    res.end();
  }

  return { server, base: `http://127.0.0.1:${port}`, asked };
}

// --- The program --------------------------------------------------------------------------------

/** The program's version, as it says it: its first number of the form 1.2.3. */
function versionOf(program: string, env: Record<string, string>): string {
  const ran = spawnSync(program, ["--version"], { env, encoding: "utf8", timeout: 60_000 });
  return /\d+\.\d+\.\d+/.exec(`${ran.stdout ?? ""} ${ran.stderr ?? ""}`)?.[0] ?? "unknown";
}

/** The adapter and session input for `agent` in `kase`, its home made new under `root`. */
function setUp(
  agent: Agent,
  kase: Case,
  root: string,
  model: string,
  tool: { url: string; token: string },
) {
  const home = join(root, "home");
  for (const dir of [".config", ".local/share", ".local/state", ".cache", "tmp", "work"]) {
    mkdirSync(join(home, dir), { recursive: true });
  }
  const bin = process.env.TOOL_WAITS_BIN;
  if (bin === undefined || bin === "") throw new NotRun("TOOL_WAITS_BIN names no folder");
  // Only what the program needs: no variable of the runner's own reaches it.
  const env: Record<string, string> = {
    PATH: [bin, dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_STATE_HOME: join(home, ".local/state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    TMPDIR: join(home, "tmp"),
    LANG: "C.UTF-8",
  };
  // A made-up key, which only the stand-in model is ever sent.
  const key = `made-up-${randomBytes(8).toString("hex")}`;
  const input: OpenSessionInput = {
    cwd: join(home, "work"),
    instructions: "",
    env,
    permissionMode: "full-access",
    toolServer: { url: tool.url, bearerToken: tool.token },
  };
  const version = { version: "proof" };
  switch (agent) {
    case "claude": {
      Object.assign(env, {
        ANTHROPIC_BASE_URL: model,
        ANTHROPIC_API_KEY: key,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        ...(kase === "longer" ? { MCP_TOOL_TIMEOUT: String(LONGER_MS) } : {}),
      });
      return {
        program: "claude",
        adapter: new ClaudeAdapter({ log: () => {} }) as AgentAdapter,
        input: { ...input, home: join(home, ".claude"), model: "claude-sonnet-4-6" },
      };
    }
    case "codex": {
      const codexHome = join(home, ".codex");
      mkdirSync(codexHome);
      env.STAND_IN_KEY = key;
      writeFileSync(
        join(codexHome, "config.toml"),
        [
          `model = "${MODEL}"`,
          `model_provider = "stand-in"`,
          "",
          "[model_providers.stand-in]",
          `name = "Stand-in"`,
          `base_url = "${model}/v1"`,
          `wire_api = "responses"`,
          `env_key = "STAND_IN_KEY"`,
          "",
        ].join("\n"),
      );
      // Codex's own limit, for the engine's server alone, as a setting at its start.
      const longer = ["-c", `mcp_servers.${TOOL_SERVER_NAME}.tool_timeout_sec=${LONGER_MS / 1000}`];
      return {
        program: "codex",
        adapter: new CodexAdapter({
          ...version,
          ...(kase === "longer" && {
            start: (launch) => spawnCodex({ ...launch, args: [...launch.args, ...longer] }),
          }),
        }) as AgentAdapter,
        input: { ...input, home: codexHome },
      };
    }
    case "opencode": {
      Object.assign(env, {
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
      });
      const config = {
        $schema: "https://opencode.ai/config.json",
        provider: {
          "stand-in": {
            npm: "@ai-sdk/openai-compatible",
            name: "Stand-in",
            options: { baseURL: `${model}/v1`, apiKey: key },
            models: { [MODEL]: { name: MODEL, tool_call: true } },
          },
        },
        // OpenCode's own limit on a call to a tool server its config doesn't name.
        ...(kase === "longer" ? { experimental: { mcp_timeout: LONGER_MS } } : {}),
      };
      mkdirSync(join(home, ".config", "opencode"));
      writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify(config));
      return {
        program: "opencode",
        adapter: new AcpAdapter({ agent: OPENCODE, ...version }) as AgentAdapter,
        input: { ...input, model: `stand-in/${MODEL}` },
      };
    }
  }
}

/** The program's words, one line, with its home named as such and cut short. */
const shown = (text: string, home: string): string =>
  JSON.stringify(text.split(home).join("<home>").replace(/\s+/g, " ").trim().slice(0, 200));

async function runCase(agent: Agent, kase: Case): Promise<string> {
  const root = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), `tool-waits-${agent}-`));
  const marker = `answer-${randomBytes(6).toString("hex")}`;
  const tool = await toolServer(kase === "stream", marker);
  const model = await standInModel();
  const servers: Server[] = [tool.server, model.server];
  const { program, adapter, input } = setUp(agent, kase, root, model.base, tool);
  const home = input.env.HOME!;
  const version = versionOf(program, input.env);
  const events: AgentEvent[] = [];
  let ended: Extract<AgentEvent, { type: "turn_ended" }> | undefined;
  const session = await adapter.openSession(input);
  const stop = session.subscribe((event) => {
    events.push(event);
    if (event.type === "turn_ended") ended = event;
  });
  try {
    const start = Date.now();
    await session.startTurn({ turnId: "t1", text: PROMPT, files: [] });
    while (tool.held.calledAt === undefined && ended === undefined && since(start) < ASK_MS) {
      await sleep(500);
    }
    if (tool.held.calledAt === undefined) {
      const why =
        ended === undefined
          ? `the tool was not called within ${ASK_MS / 60_000} minutes`
          : `the turn ended ${ended.outcome}${
              ended.outcome === "failed"
                ? ` (${ended.failure.kind}${ended.failure.message ? `: ${shown(ended.failure.message, home)}` : ""})`
                : ""
            } before the tool was called`;
      const notices = events
        .filter((event) => event.type === "notice")
        .map((event) => shown(JSON.stringify(event), home));
      throw new NotRun(
        `${why}; the model was asked ${model.asked.other + (model.asked.searched ? 1 : 0)} times, last with ${
          model.asked.tools.length
        } tools (${model.asked.tools.slice(0, 40).join(", ")})${
          notices.length > 0 ? `; notices ${notices.join(", ")}` : ""
        }`,
      );
    }
    const called = tool.held.calledAt;
    // Until the program passed something on for the call, or past the hold and a little more.
    while (model.asked.result === undefined && since(called) < HOLD_MS + AFTER_MS)
      await sleep(1000);
    const held = tool.held;
    const result = model.asked.result;
    // The program can give up on the call and leave its connection open.
    const gaveUp = held.closedBy === undefined && result !== undefined;
    const open = (held.closedAt ?? (gaveUp ? model.asked.resultAt! : Date.now())) - called;
    const by =
      held.closedBy ??
      (gaveUp ? "the program, which left the connection open" : "nobody, still open");
    const reached =
      result === undefined
        ? "the model was told nothing"
        : result.includes(marker)
          ? `the answer reached the model after ${minutes(model.asked.resultAt! - called)}`
          : `the model was told ${shown(result, home)} after ${minutes(model.asked.resultAt! - called)}`;
    const progress =
      kase === "stream"
        ? `; ${held.progressToken ? "progress was sent" : "the call asked for no progress, so log lines were sent"}`
        : "";
    const cut = held.closedBy === "the tool" ? "held" : "cut early";
    return `${agent} ${version} ${kase}: ${cut}: the call stayed open ${minutes(open)}, ended by ${by}; ${reached}${progress}.`;
  } finally {
    stop();
    await session.interruptTurn().catch(() => {});
    await session.close().catch(() => {});
    for (const server of servers) server.close();
  }
}

async function main(): Promise<void> {
  const refused = notARunner();
  if (refused !== undefined) {
    console.error(`refusing to run: ${refused}`);
    process.exitCode = 1;
    return;
  }
  const [agent, kase] = process.argv.slice(2);
  if (!AGENTS.includes(agent as Agent) || !CASES.includes(kase as Case)) {
    console.error(`usage: tool-waits.ts <${AGENTS.join("|")}> <${CASES.join("|")}>`);
    process.exitCode = 1;
    return;
  }
  try {
    console.log(await runCase(agent as Agent, kase as Case));
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    // No path of the runner's is printed: its temporary folder and home are named as such.
    const why = said
      .split(process.env.RUNNER_TEMP ?? tmpdir())
      .join("<temp>")
      .split(homedir())
      .join("<runner home>");
    console.log(`not run: ${agent} ${kase}: ${why}`);
    process.exitCode = 1;
  }
}

await main();
process.exit();
