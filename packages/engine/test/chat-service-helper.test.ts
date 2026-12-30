// A helper of the bot's in real work from a person's own private chat (#4187), from the message to
// the end of the run: a whole engine and the adapter for Claude Code, over a stand-in of the
// program. The stand-in calls the hook and the callback as the SDK's types say the program does, for
// the bot and for a helper by its `agent_id`. No program, model or account.
import { randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudeAdapter, type ClaudeAdapterOptions } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { nothingAbove } from "../../../test/own-folders.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { chatEngine, chatService, soon } from "./chat-service-stand-in.ts";

type Run = NonNullable<ClaudeAdapterOptions["run"]>;
type Options = Parameters<Run>[0]["options"];

const PAGE = { url: "https://example.com/menu", prompt: "What is on it?" };
const HELP = {
  description: "Look it up",
  prompt: "Find the menu.",
  subagent_type: "general-purpose",
  run_in_background: true,
};

/** The stand-in: each message it is sent runs `work`, and ends when that does. */
function program(work: (p: Session) => Promise<void>) {
  // A session from a chat elsewhere is kept to its bot's folder: its search ends at no home.
  nothingAbove();
  const folder = tempDir("claude-");
  const claudePath = join(folder, "claude");
  writeFileSync(claudePath, "#!/bin/sh\nexit 1\n");
  chmodSync(claudePath, 0o755);
  const sessions: Session[] = [];
  const run: Run = ({ options, prompt }) => {
    const session = new Session(options);
    sessions.push(session);
    void (async () => {
      for await (const { uuid } of prompt) {
        session.say({ type: "command_lifecycle", state: "started", command_uuid: uuid });
        session.uuid = String(uuid);
        // It has the tools it was started with, as it says before anything else of a turn.
        const has = { tools: options.tools, mcp_servers: [], slash_commands: [], skills: [] };
        session.say({ type: "system", subtype: "init", ...has });
        // The SDK goes on taking messages while the program works.
        void work(session);
      }
    })();
    return session.query as never;
  };
  const adapter = new ClaudeAdapter({
    run,
    claudePath,
    managedToolServersPath: join(folder, "none.json"),
    startProgram: () => ({
      ended: Promise.resolve({ code: 0, stdout: "2.1.337 (Claude Code)\n" }),
      stop() {},
    }),
  });
  return { adapter, sessions };
}

class Session {
  readonly #options: Options;
  readonly #said: object[] = [];
  #wake = (): void => {};
  #over = false;
  uuid = "";
  /** The tasks it was asked to end, by id. */
  readonly stopped: string[] = [];

  constructor(options: Options) {
    this.#options = options;
  }

  say(frame: object): void {
    this.#said.push({ uuid: randomUUID(), session_id: "s1", ...frame });
    this.#wake();
  }

  readonly query = {
    [Symbol.asyncIterator]: () => this.#frames(),
    interrupt: async () => void this.end(true),
    stopTask: async (id: string) => {
      this.stopped.push(id);
      this.say({
        type: "system",
        subtype: "task_notification",
        task_id: id,
        status: "stopped",
        output_file: "",
        summary: "",
      });
    },
    setModel: async () => {},
    applyFlagSettings: async () => {},
    supportedModels: async () => [],
    close: () => {
      this.#over = true;
      this.#wake();
    },
  };

  async *#frames() {
    for (;;) {
      while (this.#said.length > 0) yield this.#said.shift();
      if (this.#over) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }

  /** The message is answered, or its turn is cut short. */
  end(stopped = false): void {
    this.say({
      type: "result",
      ...(stopped
        ? { subtype: "error_during_execution", is_error: true, errors: [] }
        : { subtype: "success", is_error: false, result: "" }),
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      total_cost_usd: 0,
      usage: {},
      modelUsage: {},
      permission_denials: [],
      user_message_uuids: [this.uuid],
    });
  }

  /** The bot's own words. */
  text(text: string): void {
    const message = { id: `msg_${randomUUID()}`, model: "m", content: [{ type: "text", text }] };
    this.say({ type: "assistant", message, parent_tool_use_id: null });
  }

  /** One call, the bot's own or a helper's; whether it was let through. */
  async use(name: string, input: Record<string, unknown>, helper?: string): Promise<boolean> {
    const id = `toolu_${randomUUID()}`;
    const by = { parent_tool_use_id: helper === undefined ? null : `toolu_${helper}` };
    const call = { type: "tool_use", id, name, input };
    const message = { id: `msg_${randomUUID()}`, model: "m", content: [call] };
    this.say({ type: "assistant", message, ...by });
    const ok = await this.#allowed(id, name, input, helper);
    const content = [{ type: "tool_result", tool_use_id: id, content: "", is_error: !ok }];
    this.say({ type: "user", message: { role: "user", content }, ...by });
    return ok;
  }

  async #allowed(
    id: string,
    name: string,
    input: Record<string, unknown>,
    helper: string | undefined,
  ): Promise<boolean> {
    const { signal } = new AbortController();
    const { canUseTool, cwd, hooks } = this.#options;
    const [first] = hooks!.PreToolUse!;
    const said = await first!.hooks[0]!(
      {
        hook_event_name: "PreToolUse",
        session_id: "s1",
        transcript_path: "/nowhere",
        cwd: cwd!,
        permission_mode: "default",
        tool_name: name,
        tool_input: input,
        tool_use_id: id,
        ...(helper !== undefined && { agent_id: helper, agent_type: "general-purpose" }),
      },
      id,
      { signal },
    );
    const { permissionDecision: decision } = (
      said as { hookSpecificOutput?: { permissionDecision?: string } }
    ).hookSpecificOutput ?? { permissionDecision: undefined };
    if (decision !== "ask") return decision !== "deny";
    const answer = await canUseTool!(name, input, {
      signal,
      toolUseID: id,
      requestId: id,
      ...(helper !== undefined && { agentID: helper }),
    });
    return answer?.behavior === "allow";
  }

  /** Starts a helper in the background, for the bot or for another helper. */
  async helper(id: string, parent?: string): Promise<boolean> {
    if (!(await this.use("Agent", HELP, parent))) return false;
    this.say({
      type: "system",
      subtype: "task_started",
      task_id: id,
      tool_use_id: `toolu_${id}`,
      description: HELP.description,
      subagent_type: HELP.subagent_type,
      is_backgrounded: true,
      task_type: "local_agent",
      spawn_depth: parent === undefined ? 1 : 2,
      ...(parent !== undefined && { parent_task_id: parent }),
    });
    return true;
  }
}

/** The person's own private conversation at work, on the stand-in. */
async function atWork(work: (p: Session) => Promise<void>) {
  const service = await chatService();
  const { adapter, sessions } = program(work);
  const engine = await chatEngine(service, { program: adapter });
  const linkId = await engine.link();
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
  const task = async () => {
    const [one] = engine.tasks();
    return (await engine.snapshot(one!.id)) as unknown as {
      requests: { id: string; turnId: string; status: string; prompt: string; action?: object }[];
      turns: { id: string; status: string }[];
    };
  };
  /** The one open card, once it is up. */
  const card = () =>
    soon(async () => {
      expect(engine.tasks()).toHaveLength(1);
      const open = (await task()).requests.filter(({ status }) => status === "open");
      expect(open).toHaveLength(1);
      return open[0]!;
    });
  const answer = async (optionId: string) => {
    const { id: requestId, turnId } = await card();
    const payload = { turnId, requestId, answer: { optionId } };
    expect(await engine.ask("command", "request.answer", payload)).toMatchObject({ ok: true });
  };
  service.deliver(linkId, { threadId: "100.1", text: "What is on the menu?" });
  return { answer, card, engine, linkId, service, sessions, task };
}

it("#4187: a helper and one it starts put up a card for each thing they do and none to start, from the message to the answer", async () => {
  const went: Record<string, boolean> = {};
  const f = await atWork(async (p) => {
    went.start = await p.helper("a1");
    went.nested = await p.helper("a2", "a1");
    went.page = await p.use("WebFetch", PAGE, "a2");
    went.command = await p.use("Bash", { command: "rm menu.txt" }, "a1");
    p.text("Soup.");
    p.end();
  });
  // The first card is the page: neither start asked. It is the bot's, and shows the call.
  const page = await f.card();
  expect(page).toMatchObject({
    prompt: `WebFetch: ${PAGE.url}`,
    action: { kind: "tool", tool: "WebFetch" },
  });
  expect((await f.task()).requests).toHaveLength(1);
  expect(f.engine.tasks()).toMatchObject([{ botId: "maple" }]);
  await f.answer("allow_once");
  await soon(async () => expect((await f.card()).id).not.toBe(page.id));
  expect(await f.card()).toMatchObject({
    prompt: "rm menu.txt",
    action: { kind: "command", command: "rm menu.txt" },
  });
  await f.answer("decline");
  await soon(() => expect(f.service.texts()).toEqual(["Soup."]));
  expect(went).toEqual({ start: true, nested: true, page: true, command: false });
  expect((await f.task()).requests).toHaveLength(2);
  expect(JSON.stringify(await f.task())).toContain("You allowed 1 web page.");
  // Nothing of the run is left at work.
  await soon(() => expect(f.sessions[0]!.stopped.toSorted()).toEqual(["a1", "a2"]));
});

it.each(["the switch is turned off", "Stop is pressed in Clawtrate", "Stop is pressed there"])(
  "#4187: a helper of a helper ends when %s: its card closes, and nothing it tries after is taken",
  async (how) => {
    const late = Promise.withResolvers<void>();
    const went: boolean[] = [];
    const f = await atWork(async (p) => {
      await p.helper("a1");
      await p.helper("a2", "a1");
      went.push(await p.use("WebFetch", PAGE, "a2"));
      await late.promise;
      for (const by of ["a1", "a2"]) {
        went.push(await p.use("WebFetch", PAGE, by));
        went.push(await p.use("Bash", { command: "rm menu.txt" }, by));
        went.push(await p.use("Read", { file_path: "menu.txt" }, by));
        went.push(await p.helper(`${by}-more`, by));
      }
    });
    const { turnId } = await f.card();
    if (how.startsWith("the switch")) await f.engine.call("use", { linkId: f.linkId, on: false });
    else if (how.endsWith("there"))
      f.service.deliver(f.linkId, { kind: "stop", threadId: "100.1" } as never);
    else await f.engine.ask("command", "turn.stop", { turnId });
    await soon(async () => expect((await f.task()).turns).toMatchObject([{ status: "stopped" }]));
    expect((await f.task()).requests.map(({ status }) => status)).toEqual(["closed"]);
    expect(f.sessions[0]!.stopped.toSorted()).toEqual(["a1", "a2"]);
    late.resolve();
    await soon(() => expect(went).toHaveLength(9));
    expect(went).not.toContain(true);
    expect((await f.task()).requests).toHaveLength(1);
    expect(f.service.texts()).toEqual([]);
  },
);
