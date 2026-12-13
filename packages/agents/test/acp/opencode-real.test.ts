// Real OpenCode, scripted model, no account. The installed `opencode acp` runs in a throwaway
// profile (its own home and XDG folders, its settings written here naming a model server on
// loopback), under a macOS sandbox that lets it reach loopback and nothing else. The model is a
// script in this file. No account, no sign-in, nothing read from the person's own files.
//
// Off by default and in CI: it needs the program installed. Run it with
// `CLAWTRATE_REAL_OPENCODE=1 pnpm exec vitest run packages/agents/test/acp/opencode-real.test.ts`.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentSession, OpenSessionInput } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { findAcpProgram } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { Heard } from "./scripted.ts";

const PROGRAM = await findAcpProgram(OPENCODE, { PATH: process.env.PATH ?? "" });
const ENABLED =
  process.env.CLAWTRATE_REAL_OPENCODE === "1" &&
  process.platform === "darwin" &&
  PROGRAM !== undefined;

/** One reply of the scripted model: words, a tool call, or words then a hold until released. */
type Reply =
  | { readonly say: readonly string[] }
  | { readonly call: string; readonly args: Record<string, unknown> }
  | { readonly hold: string; readonly released: Promise<void> };

const chunk = (delta: unknown, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "small", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** An OpenAI-style model server on loopback that plays `replies` in order; a title gets "Title". */
class ScriptedModel {
  readonly replies: Reply[] = [];
  /** Each conversation the agent sent, as JSON text. */
  readonly seen: string[] = [];
  readonly server: Server;
  constructor() {
    this.server = createServer((req, res) => void this.#handle(req, res));
  }
  async #handle(req: IncomingMessage, res: ServerResponse) {
    let body = "";
    for await (const piece of req) body += String(piece);
    if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const end = (finish: string) => res.end(`${chunk({}, finish)}data: [DONE]\n\n`);
    if (body.includes("You are a title generator")) {
      res.write(chunk({ role: "assistant", content: "Title" }));
      return end("stop");
    }
    this.seen.push(body);
    const reply = this.replies.shift() ?? { say: ["(no script)"] };
    if ("say" in reply) {
      for (const piece of reply.say) res.write(chunk({ content: piece }));
      return end("stop");
    }
    if ("call" in reply) {
      const call = {
        index: 0,
        id: `call_${this.seen.length}`,
        type: "function",
        function: { name: reply.call, arguments: JSON.stringify(reply.args) },
      };
      res.write(chunk({ role: "assistant", tool_calls: [call] }));
      return end("tool_calls");
    }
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

describe.skipIf(!ENABLED)("real OpenCode, scripted model, no account", () => {
  const model = new ScriptedModel();
  const tools = new ScriptedTools();
  let root = "";
  let base: OpenSessionInput;
  let adapter: AcpAdapter;
  const open: AgentSession[] = [];

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-opencode-")));
    for (const name of ["home", "work", "cache", "config/opencode", "data", "state", "tmp"])
      mkdirSync(join(root, name), { recursive: true });
    const modelPort = await listen(model.server);
    const toolsPort = await listen(tools.server);
    writeFileSync(
      join(root, "config/opencode/opencode.json"),
      JSON.stringify({
        provider: {
          scripted: {
            npm: "@ai-sdk/openai-compatible",
            name: "Scripted",
            options: { baseURL: `http://127.0.0.1:${modelPort}/v1`, apiKey: "none" },
            models: { small: { name: "Small" } },
          },
        },
        model: "scripted/small",
        small_model: "scripted/small",
        autoupdate: false,
        share: "disabled",
        // The profile's own setting, so a command asks: the person's settings are never read.
        permission: { bash: "ask" },
      }),
    );
    const env: Record<string, string> = {
      HOME: join(root, "home"),
      TMPDIR: `${join(root, "tmp")}/`,
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      LANG: "en_US.UTF-8",
    };
    for (const name of ["cache", "config", "data", "state"])
      env[`XDG_${name.toUpperCase()}_HOME`] = join(root, name);
    // Loopback only; nothing under /Users read; writes only in the profile.
    const policy = `(version 1)(allow default)(deny network*)(allow network-outbound (remote ip "localhost:*"))(allow network-bind (local ip "localhost:*"))(allow network-inbound (local ip "localhost:*"))(deny file-read* (subpath "/Users"))(deny file-write*)(allow file-write* (subpath "${root}") (literal "/dev/null"))`;
    adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "0.0.0-test",
      programPath: PROGRAM!,
      start: (launch) =>
        spawnCodex(
          {
            ...launch,
            command: "/usr/bin/sandbox-exec",
            args: ["-p", policy, launch.command, ...launch.args],
          },
          spawn,
        ),
    });
    base = {
      cwd: join(root, "work"),
      instructions: "You are Pip, a scripted test bot.",
      env,
      toolServer: { url: `http://127.0.0.1:${toolsPort}/mcp`, bearerToken: "test-token-not-real" },
    };
  });

  afterAll(async () => {
    for (const session of open) await session.close();
    model.server.close();
    tools.server.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  // Each case plays only its own replies, whatever an earlier one left unasked.
  beforeEach(() => {
    model.replies.length = 0;
  });

  const start = async (input: Partial<OpenSessionInput> = {}) => {
    const session = await adapter.openSession({ ...base, ...input });
    open.push(session);
    return { session, heard: new Heard(session) };
  };

  let firstSession = "";

  it("streams a turn's answer once, with the instructions ahead of the prompt and the engine's tools offered", async () => {
    model.replies.push({ say: ["Hello ", "from the scripted model"] });
    const { session, heard } = await start();
    const ready = heard.events[0] as { agentSessionId: string; model?: string };
    expect(ready).toMatchObject({ type: "session", status: "ready", model: "scripted/small" });
    firstSession = ready.agentSessionId;
    await session.startTurn({ turnId: "t1", text: "Say hello", files: [] });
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
    const sent = model.seen.at(-1)!;
    expect(sent).toContain(
      "<bot-instructions>You are Pip, a scripted test bot.</bot-instructions>",
    );
    expect(sent).toContain("rename_yourself");
    await session.close();
  }, 60_000);

  it("calls the engine's tool over HTTP with its token", async () => {
    model.replies.push(
      { call: "clawtrate_rename_yourself", args: { name: "Pip" } },
      { say: ["Renamed."] },
    );
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: "Rename yourself", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(tools.calls).toEqual([
      { tool: "rename_yourself", authorization: "Bearer test-token-not-real" },
    ]);
    expect(JSON.stringify(heard.events)).not.toContain("test-token-not-real");
    await session.close();
  }, 60_000);

  it("resumes a conversation with no copy of the earlier answer, and the next turn has only its own", async () => {
    model.replies.push({ say: ["Second answer"] });
    const { session, heard } = await start({ resumeSessionId: firstSession });
    expect(heard.events[0]).toMatchObject({ status: "ready", agentSessionId: firstSession });
    expect(heard.of("message")).toEqual([]);
    await session.startTurn({ turnId: "t2", text: "Again", files: [] });
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    expect(
      heard
        .of("message")
        .filter((event) => !event.streaming)
        .map((event) => event.text),
    ).toEqual(["Second answer"]);
    // The model was given the whole conversation, the first answer in it once.
    expect(model.seen.at(-1)!.split("from the scripted model").length - 1).toBe(1);
    await session.close();
  }, 60_000);

  // OpenCode 1.19.6 answers a conversation it does not have with a plain internal error, not the
  // protocol's "not found": the adapter cannot tell it is gone, so the open fails and says why.
  it("fails to open a conversation it does not have, in its own words", async () => {
    await expect(start({ resumeSessionId: "ses_missing00000000000000000" })).rejects.toThrow(
      "Internal error",
    );
  }, 60_000);

  it("stops a turn, and its late words never land in the next turn", async () => {
    let release = () => {};
    model.replies.push(
      { hold: "Partial", released: new Promise((resolve) => (release = resolve)) },
      { say: ["After stop"] },
    );
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: "Long one", files: [] });
    await heard.next((event) => event.type === "message" && event.text.includes("Partial"));
    await session.interruptTurn();
    expect(heard.of("turn_ended")[0]).toMatchObject({ turnId: "t1", outcome: "stopped" });
    release();
    await session.startTurn({ turnId: "t2", text: "Next", files: [] });
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    const second = heard.of("message").filter((event) => event.turnId === "t2" && !event.streaming);
    expect(second.map((event) => event.text)).toEqual(["After stop"]);
    await session.close();
  }, 60_000);

  it("shows a command's permission request, and the person's refusal fails the call", async () => {
    model.replies.push({ call: "bash", args: { command: "echo hi", description: "Say hi" } });
    const { session, heard } = await start();
    await session.startTurn({ turnId: "t1", text: "Run echo", files: [] });
    const asked = await heard.nextOf("request");
    const reject = asked.options.find((option) => /reject|deny/i.test(option.id + option.label));
    expect(reject).toBeDefined();
    await session.respond({ requestId: asked.id, answer: { optionId: reject!.id } });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(heard.of("work_item").some((item) => item.status === "failed")).toBe(true);
    await session.close();
  }, 60_000);

  // OpenCode 1.19.6 keeps its own question tool from an ACP client: the model is told it is not
  // there, so no question of OpenCode's reaches the person this way (the engine's own question tool
  // does). With OPENCODE_ENABLE_QUESTION_TOOL set it runs the tool but sends no elicitation, and the
  // turn waits for ever; the adapter sets nothing. This fails, and says so, once a version offers it.
  it("does not offer its own question tool to an ACP client", async () => {
    model.replies.push(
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
    await session.startTurn({ turnId: "t1", text: "Ask me", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(heard.of("request")).toEqual([]);
    expect(model.seen.at(-1)).toContain("unavailable tool 'question'");
    await session.close();
  }, 60_000);
});
