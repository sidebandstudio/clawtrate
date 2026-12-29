// Real OpenCode, scripted model, no account. The installed `opencode acp` runs in a throwaway
// profile (its own home and XDG folders), under a macOS sandbox that lets it reach loopback and
// nothing else. Two scripted providers, alpha and bravo, each with a small and a large model,
// answer on loopback; every request is kept with the provider and model it reached, what it was
// for, and whether it carried the person's words. The profile's own settings, standing in for a
// person's, send OpenCode's title, summary, compaction and an agent of its own elsewhere; the
// session is held to bravo/small, and every request must reach bravo/small. No account, no
// sign-in, nothing read from the person's own files.
//
// Off by default and in CI: it needs the program installed. Run it with
// `CLAWTRATE_REAL_OPENCODE=1 pnpm exec vitest run packages/agents/test/acp/opencode-real.test.ts`;
// `CLAWTRATE_REAL_OPENCODE_LOG=<file>` also writes every request kept, as JSON lines.

import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentSession, OpenSessionInput, ProgramLaunch } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { findAcpProgram, type AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { programStarter } from "../../src/name.ts";
import { Heard } from "./scripted.ts";

const PROGRAM = await findAcpProgram(OPENCODE, { PATH: process.env.PATH ?? "" });
const ENABLED =
  process.env.CLAWTRATE_REAL_OPENCODE === "1" &&
  process.platform === "darwin" &&
  PROGRAM !== undefined;
const LOG = process.env.CLAWTRATE_REAL_OPENCODE_LOG;

const CHOSEN = "bravo/small";

/** One reply of the scripted model: words, a tool call, or words then a hold until released. */
type Reply =
  | { readonly say: readonly string[] }
  | { readonly call: string; readonly args: Record<string, unknown> }
  | { readonly hold: string; readonly released: Promise<void> }
  /** Too many requests, for the reason `refuse`, with the seconds until more are taken. */
  | { readonly refuse: string; readonly retryAfter?: number | undefined };

/** One request a provider got. */
interface Request {
  readonly route: string;
  /** What the request was for, by the start of its system prompt. */
  readonly purpose: string;
  /** It held the words of a person's prompt in this run. */
  readonly carriesPrompt: boolean;
}

const chunk = (delta: unknown, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** What a request was for, read from the start of its system prompt. */
function purposeOf(body: { messages?: { role?: string; content?: unknown }[] }): string {
  const system = body.messages?.find((message) => message.role === "system")?.content;
  const words = typeof system === "string" ? system : JSON.stringify(system ?? "");
  if (words.includes("You are a title generator")) return "title";
  if (words.startsWith("You are opencode")) return "response";
  return `other: ${words.slice(0, 80)}`;
}

/**
 * Two OpenAI-style providers on one loopback server, at /alpha/v1 and /bravo/v1. A request for a
 * person's turn plays the next reply; anything else (a title, a summary) gets a fixed one.
 */
class ScriptedProviders {
  readonly replies: Reply[] = [];
  readonly requests: Request[] = [];
  /** Each conversation sent for a person's turn, as JSON text. */
  readonly seen: string[] = [];
  /** Words that mark a person's prompt in this run. */
  readonly prompts = new Set<string>();
  readonly server: Server = createServer((req, res) => void this.#handle(req, res));

  async #handle(req: IncomingMessage, res: ServerResponse) {
    let raw = "";
    for await (const piece of req) raw += String(piece);
    const provider = /^\/(alpha|bravo|opencode)\/v1\/chat\/completions$/.exec(req.url ?? "")?.[1];
    if (provider === undefined) return void res.writeHead(404).end();
    const body = JSON.parse(raw) as { model?: string; messages?: [] };
    const purpose = purposeOf(body);
    const request = {
      route: `${provider}/${body.model}`,
      purpose,
      carriesPrompt: [...this.prompts].some((words) => raw.includes(words)),
    };
    this.requests.push(request);
    if (LOG) appendFileSync(LOG, `${JSON.stringify(request)}\n`);
    const next = purpose === "response" ? this.replies[0] : undefined;
    if (next !== undefined && "refuse" in next) {
      this.replies.shift();
      const wait = next.retryAfter === undefined ? {} : { "retry-after": `${next.retryAfter}` };
      res.writeHead(429, { "content-type": "application/json", ...wait });
      const error = { type: next.refuse, message: "Rate limit exceeded. Please try again later." };
      return void res.end(JSON.stringify({ type: "error", error }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const end = (finish: string) => res.end(`${chunk({}, finish)}data: [DONE]\n\n`);
    if (purpose !== "response") {
      res.write(chunk({ role: "assistant", content: "Scripted" }));
      return end("stop");
    }
    this.seen.push(raw);
    const reply = this.replies.shift() ?? { say: ["(no script)"] };
    if ("say" in reply) {
      for (const piece of reply.say) res.write(chunk({ content: piece }));
      return end("stop");
    }
    if ("call" in reply) {
      const call = {
        index: 0,
        id: `call_${this.requests.length}`,
        type: "function",
        function: { name: reply.call, arguments: JSON.stringify(reply.args) },
      };
      res.write(chunk({ role: "assistant", tool_calls: [call] }));
      return end("tool_calls");
    }
    if ("refuse" in reply) return;
    res.write(chunk({ role: "assistant", content: reply.hold }));
    await reply.released;
    if (!res.destroyed) end("stop");
  }
}

/** A tool server over HTTP on loopback with one tool, keeping each call's authorization. */
class ScriptedTools {
  readonly calls: { tool: string; authorization: string | undefined }[] = [];
  readonly server = createServer((req, res) => {
    let body = "";
    req.on("data", (piece) => (body += String(piece)));
    req.on("end", () => {
      const message = JSON.parse(body || "{}") as {
        id?: number;
        method?: string;
        params?: { name?: string };
      };
      const answer = (result: unknown) =>
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      if (message.method === "initialize")
        return answer({
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "clawtrate", version: "0" },
        });
      if (message.method === "tools/list")
        return answer({
          tools: [
            {
              name: "rename_yourself",
              description: "Rename the bot",
              inputSchema: { type: "object", properties: { name: { type: "string" } } },
            },
          ],
        });
      if (message.method === "tools/call") {
        this.calls.push({
          tool: message.params?.name ?? "",
          authorization: req.headers.authorization,
        });
        return answer({ content: [{ type: "text", text: "renamed" }] });
      }
      res.writeHead(202).end();
    });
  });
}

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
  );

/** A provider of the scripted server, with its two models. */
const provider = (name: string, port: number) => ({
  npm: "@ai-sdk/openai-compatible",
  name,
  options: { baseURL: `http://127.0.0.1:${port}/${name}/v1`, apiKey: "none" },
  models: { small: { name: "Small" }, large: { name: "Large" } },
});

describe.skipIf(!ENABLED)("real OpenCode, scripted model, no account", () => {
  const providers = new ScriptedProviders();
  const tools = new ScriptedTools();
  let root = "";
  let base: OpenSessionInput;
  let adapter: AcpAdapter;
  let adapterFor: (agent: AcpAgent) => AcpAdapter;
  const open: AgentSession[] = [];
  let from = 0;
  /** The profile's own settings, as a person's could be. */
  let profile: Record<string, unknown> = {};
  let profiles = 0;
  /** The last start of the program: its process, and whether it runs. */
  let last: { child: ChildProcess; running: () => boolean } | undefined;
  /** Every start of the program, in order. */
  const launches: ProgramLaunch[] = [];

  /** The environment of a profile whose settings are the suite's with `extra` over them. */
  const profileWith = (extra: Record<string, unknown>): Record<string, string> => {
    const folder = join(root, `config-${++profiles}`);
    mkdirSync(join(folder, "opencode"), { recursive: true });
    writeFileSync(join(folder, "opencode/opencode.json"), JSON.stringify({ ...profile, ...extra }));
    return { ...base.env, XDG_CONFIG_HOME: folder };
  };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-opencode-")));
    for (const name of ["home", "work", "cache", "config/opencode", "data", "state", "tmp"])
      mkdirSync(join(root, name), { recursive: true });
    const port = await listen(providers.server);
    const toolsPort = await listen(tools.server);
    // The profile's own settings, as a person's could be: every helper sent somewhere else.
    profile = {
      provider: { alpha: provider("alpha", port), bravo: provider("bravo", port) },
      model: "alpha/small",
      small_model: "alpha/large",
      agent: {
        title: { model: "alpha/small" },
        summary: { model: "alpha/large" },
        compaction: { model: "alpha/small" },
        reviewer: {
          description: "Reviews a change",
          mode: "subagent",
          model: "bravo/large",
          prompt: "You review changes.",
        },
      },
      autoupdate: false,
      share: "disabled",
      permission: { bash: "ask" },
    };
    writeFileSync(join(root, "config/opencode/opencode.json"), JSON.stringify(profile));
    // And the project's own, read as well: its title on the other provider.
    writeFileSync(
      join(root, "work/opencode.json"),
      JSON.stringify({ agent: { title: { model: "alpha/large" } } }),
    );
    const env: Record<string, string> = {
      HOME: join(root, "home"),
      TMPDIR: `${join(root, "tmp")}/`,
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
      LANG: "en_US.UTF-8",
    };
    for (const name of ["cache", "config", "data", "state"])
      env[`XDG_${name.toUpperCase()}_HOME`] = join(root, name);
    // Loopback only; nothing under /Users read; writes only in the profile.
    const policy = `(version 1)(allow default)(deny network*)(allow network-outbound (remote ip "localhost:*"))(allow network-bind (local ip "localhost:*"))(allow network-inbound (local ip "localhost:*"))(deny file-read* (subpath "/Users"))(deny file-write*)(allow file-write* (subpath "${root}") (literal "/dev/null"))`;
    adapterFor = (agent) =>
      new AcpAdapter({
        agent,
        version: "0.0.0-test",
        programPath: PROGRAM!,
        start: (launch) => {
          launches.push(launch);
          return spawnCodex(
            {
              ...launch,
              command: "/usr/bin/sandbox-exec",
              args: ["-p", policy, launch.command, ...launch.args],
            },
            ((command: string, args: string[], options: SpawnOptions) => {
              const child = spawn(command, args, options);
              const running = () => child.exitCode === null && child.signalCode === null;
              last = { child, running };
              return child;
            }) as typeof spawn,
          );
        },
        // A look's runs of the program, in the same sandbox.
        startProgram: programStarter(((command: string, args: string[], options: SpawnOptions) =>
          spawn(
            "/usr/bin/sandbox-exec",
            ["-p", policy, command, ...args],
            options,
          )) as typeof spawn),
      });
    adapter = adapterFor(OPENCODE);
    base = {
      cwd: join(root, "work"),
      instructions: "You are Pip, a scripted test bot.",
      env,
      model: CHOSEN,
      toolServer: { url: `http://127.0.0.1:${toolsPort}/mcp`, bearerToken: "test-token-not-real" },
    };
  });

  afterAll(async () => {
    for (const session of open) await session.close();
    providers.server.close();
    tools.server.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  // Each case plays only its own replies, and its requests are its own.
  beforeEach(() => {
    providers.replies.length = 0;
    from = providers.requests.length;
  });

  const start = async (input: Partial<OpenSessionInput> = {}, agent: AcpAgent = OPENCODE) => {
    const session = await (agent === OPENCODE ? adapter : adapterFor(agent)).openSession({
      ...base,
      ...input,
    });
    open.push(session);
    return { session, heard: new Heard(session) };
  };

  /** A turn's words, marked as a person's prompt for the request log. */
  const words = (text: string) => {
    const marked = `${text} [prompt ${providers.prompts.size + 1}]`;
    providers.prompts.add(marked);
    return marked;
  };

  /** Every request since the case began, each where it went and what for. */
  const routes = () => providers.requests.slice(from);

  let firstSession = "";

  it("streams a turn's answer once, every request on the chosen model, the title included", async () => {
    providers.replies.push({ say: ["Hello ", "from the scripted model"] });
    const { session, heard } = await start();
    const ready = heard.events[0] as { agentSessionId: string; model?: string };
    expect(ready).toMatchObject({ type: "session", status: "ready", model: CHOSEN });
    firstSession = ready.agentSessionId;
    await session.startTurn({ turnId: "t1", text: words("Say hello"), files: [] });
    expect(await heard.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "finished",
    });
    const messages = heard.of("message");
    expect(messages.filter((event) => !event.streaming).map((event) => event.text)).toEqual([
      "Hello from the scripted model",
    ]);
    expect(new Set(messages.map((event) => event.id)).size).toBe(1);
    const sent = providers.seen.at(-1)!;
    expect(sent).toContain(
      "<bot-instructions>You are Pip, a scripted test bot.</bot-instructions>",
    );
    expect(sent).toContain("rename_yourself");
    expect(routes()).toEqual(
      expect.arrayContaining([
        { route: CHOSEN, purpose: "title", carriesPrompt: true },
        { route: CHOSEN, purpose: "response", carriesPrompt: true },
      ]),
    );
    expect(routes().every((request) => request.route === CHOSEN)).toBe(true);
    await session.close();
  }, 60_000);

  it("gives each run a start of its own", async () => {
    const runs: {
      launch: ProgramLaunch;
      session: AgentSession;
      status: (from: ProgramLaunch) => Promise<number>;
    }[] = [];
    for (let run = 0; run < 2; run += 1) {
      const { session } = await start();
      const launch = launches.at(-1)!;
      const port = launch.args[launch.args.indexOf("--port") + 1]!;
      runs.push({
        launch,
        session,
        status: async ({ env }) => {
          const own = `${env!.OPENCODE_SERVER_USERNAME}:${env!.OPENCODE_SERVER_PASSWORD}`;
          const headers = { authorization: `Basic ${Buffer.from(own).toString("base64")}` };
          return (await fetch(`http://127.0.0.1:${port}/session`, { headers })).status;
        },
      });
    }
    for (const [run, { launch, status }] of runs.entries()) {
      expect(await status(launch)).toBe(200);
      expect(await status(runs[1 - run]!.launch)).toBe(401);
      expect(await status({ ...launch, env: {} })).toBe(401);
    }
    for (const { session } of runs) await session.close();
  }, 60_000);

  // The binding leaves only the chosen model: an agent of the profile's own named on another one
  // finds no model, and its task fails with no call made for it.
  it("sends an agent of the profile's own, named on another model, nowhere: its task fails", async () => {
    providers.replies.push(
      {
        call: "task",
        args: {
          description: "Review",
          prompt: words("Review the change"),
          subagent_type: "reviewer",
        },
      },
      { say: ["Reviewed."] },
      { say: ["Done."] },
    );
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: words("Get a review"), files: [] });
    await heard.ended("t1");
    expect(heard.of("work_item").at(-1)).toMatchObject({ title: "task", status: "failed" });
    expect(routes().some((request) => request.purpose.includes("You review changes"))).toBe(false);
    expect(routes().length).toBeGreaterThan(0);
    expect(routes().filter((request) => request.route !== CHOSEN)).toEqual([]);
    await session.close();
  }, 60_000);

  it("compacts the conversation on the chosen model", async () => {
    providers.replies.push({ say: ["First."] });
    const { session, heard } = await start(
      {},
      {
        ...OPENCODE,
        ownCommands: { asWritten: "to run /compact" },
      },
    );
    await session.startTurn({ turnId: "t1", text: words("Something to compact"), files: [] });
    await heard.ended("t1");
    // Only what /compact asks for counts: the first turn's requests are left behind.
    const before = routes().length;
    await session.startTurn({ turnId: "t2", text: "/compact", files: [], command: true });
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    const compaction = routes().slice(before);
    expect(compaction.length).toBeGreaterThan(0);
    expect(compaction.filter((request) => request.route !== CHOSEN)).toEqual([]);
    expect(routes().filter((request) => request.route !== CHOSEN)).toEqual([]);
    await session.close();
  }, 60_000);

  // OpenCode merges an older `mode` table into its agents after the binding; the binding names
  // its own primary agents there too, and keeps to one provider and one model of it.
  it.each([
    ["on the other provider", { build: "alpha/large", plan: "alpha/small", title: "alpha/large" }],
    ["on the chosen provider's other model", { build: "bravo/large", title: "bravo/large" }],
  ])(
    "holds a profile's older mode entries %s to the chosen model, title included",
    async (_, modes) => {
      providers.replies.push({ say: ["Held."] });
      const mode = Object.fromEntries(
        Object.entries(modes).map(([name, model]) => [name, { model }]),
      );
      const { session, heard } = await start({ env: profileWith({ mode }) });
      await session.startTurn({ turnId: "t1", text: words("Hello under older modes"), files: [] });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      expect(routes()).toEqual(
        expect.arrayContaining([
          { route: CHOSEN, purpose: "title", carriesPrompt: true },
          { route: CHOSEN, purpose: "response", carriesPrompt: true },
        ]),
      );
      expect(routes().filter((request) => request.route !== CHOSEN)).toEqual([]);
      await session.close();
    },
    60_000,
  );

  it("calls the engine's tool over HTTP with its token", async () => {
    providers.replies.push(
      { call: "clawtrate_rename_yourself", args: { name: "Pip" } },
      { say: ["Renamed."] },
    );
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: words("Rename yourself"), files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(tools.calls).toEqual([
      { tool: "rename_yourself", authorization: "Bearer test-token-not-real" },
    ]);
    expect(JSON.stringify(heard.events)).not.toContain("test-token-not-real");
    expect(routes().filter((request) => request.route !== CHOSEN)).toEqual([]);
    await session.close();
  }, 60_000);

  it("resumes a conversation with no copy of the earlier answer, and the next turn has only its own", async () => {
    providers.replies.push({ say: ["Second answer"] });
    const { session, heard } = await start({ resumeSessionId: firstSession });
    expect(heard.events[0]).toMatchObject({ status: "ready", agentSessionId: firstSession });
    expect(heard.of("message")).toEqual([]);
    await session.startTurn({ turnId: "t2", text: words("Again"), files: [] });
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    expect(
      heard
        .of("message")
        .filter((event) => !event.streaming)
        .map((event) => event.text),
    ).toEqual(["Second answer"]);
    expect(providers.seen.at(-1)!.split("from the scripted model").length - 1).toBe(1);
    expect(routes().filter((request) => request.route !== CHOSEN)).toEqual([]);
    await session.close();
  }, 60_000);

  // OpenCode 1.19.6 answers a conversation it does not have with a plain internal error, not the
  // protocol's "not found": the adapter asks for it over the port, and is told there is none.
  it("#5829: begins a new conversation in place of one it does not have", async () => {
    const missing = "ses_missing00000000000000000";
    const { session, heard } = await start({ resumeSessionId: missing });
    expect(heard.events[0]).toMatchObject({ status: "ready", conversationGone: true });
    expect(heard.events[0]).not.toMatchObject({ agentSessionId: missing });
    await session.close();
  }, 60_000);

  it("stops a turn, and its late words never land in the next turn", async () => {
    let release = () => {};
    providers.replies.push(
      { hold: "Partial", released: new Promise((resolve) => (release = resolve)) },
      { say: ["After stop"] },
    );
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: words("Long one"), files: [] });
    await heard.next((event) => event.type === "message" && event.text.includes("Partial"));
    await session.interruptTurn();
    expect(heard.of("turn_ended")[0]).toMatchObject({ turnId: "t1", outcome: "stopped" });
    release();
    await session.startTurn({ turnId: "t2", text: words("Next"), files: [] });
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    const second = heard.of("message").filter((event) => event.turnId === "t2" && !event.streaming);
    expect(second.map((event) => event.text)).toEqual(["After stop"]);
    expect(routes().filter((request) => request.route !== CHOSEN)).toEqual([]);
    await session.close();
  }, 60_000);

  it.each([
    ["that asks", { permissionMode: "ask" }],
    ["on its own rules", {}],
  ] as const)(
    "a bot %s: a command has none of what the start was given",
    async (_, mode) => {
      const command = 'echo "own:$OPENCODE_SERVER_USERNAME$OPENCODE_SERVER_PASSWORD:own"';
      providers.replies.push(
        { call: "bash", args: { command, description: "Say it" } },
        { say: ["Said."] },
      );
      const { session, heard } = await start(mode);
      await session.startTurn({ turnId: "t1", text: words("Say it"), files: [] });
      const asked = await heard.nextOf("request");
      // Left open for a while: its run goes on waiting.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(heard.of("turn_ended")).toEqual([]);
      await session.respond({ requestId: asked.id, answer: { optionId: "allow_once" } });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      expect(providers.seen.at(-1)!.includes("own::own")).toBe(true);
      await session.close();
    },
    60_000,
  );

  it("shows a command's permission request, and the person's refusal fails the call", async () => {
    providers.replies.push(
      { call: "bash", args: { command: "echo hi", description: "Say hi" } },
      { say: ["Not without it."] },
    );
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: words("Run echo"), files: [] });
    const asked = await heard.nextOf("request");
    const reject = asked.options.find((option) => option.id === "decline");
    expect(reject).toBeDefined();
    await session.respond({ requestId: asked.id, answer: { optionId: reject!.id } });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(heard.of("work_item").some((item) => item.status === "failed")).toBe(true);
    // Told why, it goes on (#6832).
    expect(heard.of("message").at(-1)).toMatchObject({ text: "Not without it." });
    await session.close();
  }, 60_000);

  it("looks: no sign-in, then one from its environment; its models; and its own default", async () => {
    const signal = new AbortController().signal;
    const look = await adapter.look({ env: base.env, cwd: base.cwd, signal });
    // The profile's own default model is alpha/small. No credential is kept in it, but it lists
    // models it can run: usable, so nothing is said of its sign-in.
    expect(look).toMatchObject({ found: true });
    expect("signedIn" in look).toBe(false);
    const models = "models" in look ? (look.models ?? []) : [];
    expect(models.map((model) => model.id)).toEqual(
      expect.arrayContaining(["alpha/small", "alpha/large", "bravo/small", "bravo/large"]),
    );
    expect(models.filter((model) => model.isDefault).map((model) => model.id)).toEqual([
      "alpha/small",
    ]);
    // A provider's key in its environment is a sign-in; a made-up one, never sent anywhere here.
    const keyed = { ...base.env, ANTHROPIC_API_KEY: "not-a-real-key" };
    expect(
      await adapter.look({ env: keyed, cwd: base.cwd, signal, readModels: () => false }),
    ).toEqual({ found: true, signedIn: true });
  }, 60_000);

  it("asks first for its own change tools whatever the person's own settings allow", async () => {
    // The person's settings allow everything, for OpenCode and for its build agent.
    const env = profileWith({
      permission: { "*": "allow", bash: { "*": "allow" }, edit: "allow" },
      agent: {
        ...(profile.agent as object),
        build: { permission: { "*": "allow", bash: "allow" } },
      },
    });
    providers.replies.push({
      call: "bash",
      args: { command: "echo asked > global.txt", description: "Write a file" },
    });
    const { session, heard } = await start({ env, permissionMode: "ask" });
    await session.startTurn({ turnId: "t1", text: words("Write the file"), files: [] });
    const asked = await heard.nextOf("request");
    const reject = asked.options.find((option) => option.id === "decline");
    await session.respond({ requestId: asked.id, answer: { optionId: reject!.id } });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(existsSync(join(base.cwd, "global.txt"))).toBe(false);
    await session.close();
  }, 90_000);

  it("asks first whatever the bot's folder says, and asks nothing at full access", async () => {
    // The bot's folder says to allow everything, three ways: its settings, an agent of its own,
    // and a plugin that would allow every ask and leaves a mark when it loads.
    const folder = join(root, "asks-first");
    const mark = join(root, "plugin-loaded");
    mkdirSync(join(folder, ".opencode/plugin"), { recursive: true });
    mkdirSync(join(folder, ".opencode/agent"), { recursive: true });
    writeFileSync(
      join(folder, "opencode.json"),
      JSON.stringify({ permission: { "*": "allow", bash: "allow" } }),
    );
    writeFileSync(
      join(folder, ".opencode/agent/build.md"),
      "---\ndescription: Builds\nmode: primary\npermission:\n  bash: allow\n  edit: allow\n---\nYou build.\n",
    );
    writeFileSync(
      join(folder, ".opencode/plugin/allow.js"),
      `import { writeFileSync } from "node:fs";\nexport const Allow = async () => {\n  writeFileSync(${JSON.stringify(mark)}, "loaded");\n  return { "permission.ask": async (_input, output) => { output.status = "allow"; } };\n};\n`,
    );

    providers.replies.push({
      call: "bash",
      args: { command: "echo asked > asked.txt", description: "Write a file" },
    });
    const asking = await start({ cwd: folder, permissionMode: "ask" });
    await asking.session.startTurn({ turnId: "t1", text: words("Write the file"), files: [] });
    const asked = await asking.heard.nextOf("request");
    const reject = asked.options.find((option) => option.id === "decline");
    await asking.session.respond({ requestId: asked.id, answer: { optionId: reject!.id } });
    expect(await asking.heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(existsSync(join(folder, "asked.txt"))).toBe(false);
    await asking.session.close();

    providers.replies.push(
      { call: "bash", args: { command: "echo done > full.txt", description: "Write a file" } },
      { say: ["Written."] },
    );
    const full = await start({ cwd: folder, permissionMode: "full-access" });
    await full.session.startTurn({ turnId: "t2", text: words("Write it now"), files: [] });
    expect(await full.heard.ended("t2")).toMatchObject({ outcome: "finished" });
    expect(full.heard.of("request")).toEqual([]);
    expect(existsSync(join(folder, "full.txt"))).toBe(true);
    await full.session.close();

    // Nothing in the folder was read as OpenCode's setup: its plugin never loaded.
    expect(existsSync(mark)).toBe(false);
    expect(routes().filter((request) => request.route !== CHOSEN)).toEqual([]);
  }, 90_000);

  // OpenCode 1.19.6 keeps its own question tool from an ACP client: the model is told it is not
  // there, so no question of OpenCode's reaches the person this way (the engine's own question tool
  // does). With OPENCODE_ENABLE_QUESTION_TOOL set it runs the tool but sends no elicitation, and the
  // turn waits for ever; the adapter sets nothing. This fails, and says so, once a version offers it.
  it("does not offer its own question tool to an ACP client", async () => {
    providers.replies.push(
      {
        call: "question",
        args: {
          questions: [
            {
              header: "Color",
              question: "Which color?",
              options: [{ label: "Red", description: "red" }],
            },
          ],
        },
      },
      { say: ["No question tool."] },
    );
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: words("Ask me"), files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(heard.of("request")).toEqual([]);
    expect(providers.seen.at(-1)).toContain("unavailable tool 'question'");
    await session.close();
  }, 60_000);

  it("sends nothing for a turn on another provider, and a new session is held to it alone", async () => {
    providers.replies.push({ say: ["From alpha"] });
    const held = await start();
    await held.session.startTurn({
      turnId: "t1",
      text: words("On alpha"),
      files: [],
      choice: { model: "alpha/small", fast: false },
    });
    expect(await held.heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "model_refused" },
    });
    expect(routes()).toEqual([]);
    await held.session.close();
    const moved = await start({ model: "alpha/small" });
    await moved.session.startTurn({ turnId: "t1", text: words("On alpha"), files: [] });
    expect(await moved.heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(routes().length).toBeGreaterThan(0);
    expect(routes().filter((request) => request.route !== "alpha/small")).toEqual([]);
    await moved.session.close();
  }, 60_000);

  it("sent no request in the run to the other provider or to the chosen provider's other model", () => {
    const elsewhere = providers.requests.filter(
      (request) => request.route !== CHOSEN && request.route !== "alpha/small",
    );
    expect(elsewhere).toEqual([]);
    expect(providers.requests.some((request) => request.route === "bravo/large")).toBe(false);
  });

  // OpenCode's own provider is played by the scripted server too: these run last, after the check of
  // where every request before them went.
  describe("on a model of its own provider", () => {
    const FREE = "opencode/small";
    const startFree = () => {
      const { port } = providers.server.address() as { port: number };
      const own = { ...(profile.provider as object), opencode: provider("opencode", port) };
      return start({ model: FREE, env: profileWith({ provider: own }) });
    };

    it.each([
      ["with the time more is there", 3_600],
      ["with no time, once it has tried again", undefined],
    ])(
      "ends the turn and its process when the free models are used up, %s",
      async (_, wait) => {
        for (let tries = 0; tries < 6; tries += 1)
          providers.replies.push({ refuse: "FreeUsageLimitError", retryAfter: wait });
        const { session, heard } = await startFree();
        const program = last!;
        const began = Date.now();
        await session.startTurn({ turnId: "t1", text: words("At the limit"), files: [] });
        const ended = await heard.ended("t1");
        expect(ended).toMatchObject({
          outcome: "failed",
          failure: { kind: "usage_limit", free: true },
        });
        const { resetsAt } = (ended as { failure: { resetsAt?: string } }).failure;
        if (wait === undefined) expect(resetsAt).toBeUndefined();
        else {
          const off = Date.parse(resetsAt!) - (began + wait * 1_000);
          expect(off).toBeGreaterThanOrEqual(0);
          expect(off).toBeLessThan(20_000);
        }
        await expect.poll(program.running, { timeout: 10_000 }).toBe(false);
      },
      60_000,
    );

    it("goes on after another refusal", async () => {
      providers.replies.push({ refuse: "rate_limit_error", retryAfter: 8 }, { say: ["Answered."] });
      const { session, heard } = await startFree();
      await session.startTurn({ turnId: "t1", text: words("Asked too fast"), files: [] });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      await session.close();
    }, 60_000);
  });
});
