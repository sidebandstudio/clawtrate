// A session that answers from what it is given alone (`answersOnly`): what Claude Code is started
// with, on which version, and what is given of its answer. A stand-in for the SDK's query says the
// frames each test names; no program is used. What the real one gives such a session is in
// `limited-real.test.ts`.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  HookInput,
  Options,
  SDKControlInitializeResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  CantAnswerOnlyError,
  ClaudeAdapter,
  type AgentEvent,
  type OpenSessionInput,
  type TurnFile,
} from "../../src/index.ts";
import { AsyncQueue } from "../../src/claude/queue.ts";
import type { RunQuery } from "../../src/claude/launch.ts";
import { HEADERS } from "../pictures.ts";
import { claude, saysVersion } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));
afterAll(() => claude.remove());

const NOWHERE = "/nowhere/managed-mcp.json";
const NOTHING = { tools: [], mcp_servers: [], skills: [], plugins: [], permissionMode: "dontAsk" };
const init = (more: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "init",
  session_id: "s1",
  slash_commands: ["compact"],
  ...NOTHING,
  ...more,
});
const says = (text: string) => ({
  type: "assistant",
  session_id: "s1",
  parent_tool_use_id: null,
  message: { id: "m1", model: "claude-sonnet-5-6", content: [{ type: "text", text }] },
});
const answer = says("Four.");
const result = (more: Record<string, unknown> = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id: "s1",
  result: "Four.",
  ...more,
});

/** What Claude Code lists as its own whatever it is asked. */
const OWN = {
  skills: ["doctor"],
  plugins: [{ name: "flag", path: "builtin", source: "flag@builtin" }],
};
const STARTED = {
  commands: [{ name: "doctor", description: "", argumentHint: "", builtin: true }],
  account: { email: "ada.b+c@example.com" },
};

/** An adapter whose program says `version`, and gives `frames` for each prompt. */
function standIn(
  frames: readonly object[],
  version = "2.1.337",
  managed = NOWHERE,
  started: () => Promise<object> = async () => STARTED,
) {
  const opened: Options[] = [];
  const asked: SDKUserMessage["message"]["content"][] = [];
  const closed: number[] = [];
  const run: RunQuery = ({ prompt, options }) => {
    const index = opened.push(options);
    const out = new AsyncQueue<SDKMessage>();
    void (async () => {
      for await (const { message, uuid } of prompt) {
        asked.push(message.content);
        for (const frame of frames) {
          const answers = "is_error" in frame && { user_message_uuids: [uuid] };
          out.push({ ...frame, ...answers } as unknown as SDKMessage);
        }
      }
    })();
    return {
      [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      initializationResult: started as () => Promise<SDKControlInitializeResponse>,
      close: () => {
        closed.push(index);
        out.end();
      },
    };
  };
  const adapter = new ClaudeAdapter({
    run,
    startProgram: saysVersion(() => version),
    managedToolServersPath: managed,
  });
  return { adapter, asked, opened, closed };
}

const INPUT: OpenSessionInput = {
  cwd: "/tmp/empty",
  instructions: "You are Ada.",
  env: { PATH: claude.dir },
  model: "claude-sonnet-5-6",
  answersOnly: true,
};

/** One turn of a limited session on `frames`, and all the session said. */
async function turnOf(
  frames: readonly object[],
  {
    text = "What is two and two?",
    files = [] as readonly TurnFile[],
    input = INPUT,
    program = standIn(frames),
  } = {},
) {
  const session = await program.adapter.openSession(input);
  onTestFinished(() => session.close());
  const events: AgentEvent[] = [];
  const ended = new Promise<AgentEvent>((resolve) =>
    session.subscribe((event) => {
      events.push(event);
      if (event.type === "turn_ended") resolve(event);
    }),
  );
  await session.startTurn({ turnId: "t1", text, files });
  return { ...program, events, ended: await ended };
}

describe("a session that answers from what it is given alone", () => {
  it("#4187: starts Claude Code with no tools, servers, skills, settings or memory, and only the instructions given", async () => {
    const { opened } = await turnOf([init(), answer, result()]);
    const { env, hooks, canUseTool, stderr: _stderr, ...options } = opened[0]!;
    expect(options).toEqual({
      pathToClaudeCodeExecutable: claude.path,
      cwd: "/tmp/empty",
      systemPrompt: "You are Ada.",
      model: "claude-sonnet-5-6",
      settingSources: [],
      settings: {
        fastMode: false,
        disableAllHooks: true,
        disableBundledSkills: true,
        autoMemoryEnabled: false,
      },
      tools: [],
      skills: [],
      mcpServers: {},
      strictMcpConfig: true,
      permissionMode: "dontAsk",
      maxTurns: 1,
      verbatimPrompts: true,
      title: "Clawtrate",
      persistSession: false,
    });
    expect(env).toEqual({
      PATH: claude.dir,
      CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
      CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
      CLAUDE_CODE_DISABLE_POLICY_SKILLS: "1",
      CLAUDE_CODE_DISABLE_CRON: "1",
      CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
      CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    });

    // A tool it tried all the same is refused by both of Claude Code's ways of asking.
    const signal = new AbortController().signal;
    const tried = { hook_event_name: "PreToolUse", tool_name: "Read" } as HookInput;
    expect(await hooks!.PreToolUse![0]!.hooks[0]!(tried, "tool-1", { signal })).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    const asked = { signal, toolUseID: "tool-1", requestId: "r1" };
    expect(await canUseTool!("Read", {}, asked)).toMatchObject({ behavior: "deny" });
  });

  it("#4187: its answer is given, and nothing of the program is said to the engine: no id to resume, no tools, no commands", async () => {
    const { ended, events } = await turnOf([init(), answer, result()]);
    expect(ended).toMatchObject({ outcome: "finished" });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "message", text: "Four.", streaming: false }),
    );
    expect(events.filter(({ type }) => ["commands", "tools", "notice"].includes(type))).toEqual([]);
    expect(events.filter(({ type }) => type === "session")).toEqual([
      { type: "session", status: "ready" },
    ]);
  });

  it.each([
    { has: "a tool", more: { tools: ["Read"] } },
    { has: "a tool server", more: { mcp_servers: [{ name: "mail", status: "connected" }] } },
    { has: "a skill", more: { skills: ["doctor", "deploy"] } },
    { has: "a plugin", more: { plugins: [{ name: "extra", path: "/srv/extra" }] } },
    {
      has: "a plugin from a folder",
      more: { plugins: [{ name: "x", path: "/srv/x", source: "x@builtin" }] },
    },
    { has: "another way of asking", more: { permissionMode: "default" } },
    { has: "tools it doesn't name", more: { tools: undefined } },
  ])(
    "#4187: a program that says it started with $has is ended, and its answer withheld",
    async ({ more }) => {
      const { ended, events, closed } = await turnOf([init(more), answer, result()]);
      expect(ended).toMatchObject({
        outcome: "failed",
        failure: { kind: "other", notLimited: true },
      });
      expect(events.filter(({ type }) => type === "message")).toEqual([]);
      expect(closed).toEqual([1]);
    },
  );

  it("#4187: what Claude Code lists as its own whatever it is asked doesn't end it", async () => {
    const { ended } = await turnOf([init(OWN), answer, result()]);
    expect(ended).toMatchObject({ outcome: "finished" });
  });

  it("#4187: a picture goes to it as a picture, and any other file by name and kind, never by its path", async () => {
    const folder = mkdtempSync(join(tmpdir(), "limited-files-"));
    onTestFinished(() => rmSync(folder, { recursive: true }));
    const file = (name: string, mimeType: string, bytes: Uint8Array): TurnFile => {
      writeFileSync(join(folder, name), bytes);
      return { path: join(folder, name), name, mimeType };
    };
    const png = HEADERS.png(640, 480);
    const { asked, opened } = await turnOf([init(), answer, result()], {
      files: [
        file("dock.png", "image/png", png),
        file("plan.pdf", "application/pdf", Buffer.from("%PDF-1.7")),
        // Wider than a model takes: it isn't shown, so it is only named.
        file("wide.png", "image/png", HEADERS.png(9_000, 10)),
      ],
    });
    const data = Buffer.from(png).toString("base64");
    const [picture, words] = asked[0] as [object, { text: string }];
    expect(asked).toEqual([[picture, words]]);
    expect(picture).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data },
    });
    expect(words.text).toContain('"plan.pdf" (application/pdf); "wide.png" (image/png).');
    expect(words.text).toContain('Pictures in order: "dock.png"</attached-files>');
    expect(words.text).toContain("say that you couldn't read it");
    expect(words.text.endsWith("What is two and two?")).toBe(true);
    expect(JSON.stringify([asked, opened])).not.toContain(folder);
    // It is given nothing to act with for it.
    expect(opened[0]).toMatchObject({ tools: [], mcpServers: {}, permissionMode: "dontAsk" });
  });

  it("#4187: nothing is asked before the program said how it started, nor where it can't say", async () => {
    const seen: string[] = [];
    const wait = () => new Promise((resolve) => setTimeout(resolve, 20));
    const slow = standIn([init(), answer, result()], undefined, undefined, async () => {
      await wait();
      seen.push("started");
      return STARTED;
    });
    const { events } = await turnOf([], { program: slow });
    expect(seen).toEqual(["started"]);
    expect(events).toContainEqual(expect.objectContaining({ type: "message", text: "Four." }));

    const never = standIn([init(), answer, result()], undefined, undefined, async () => {
      await wait();
      throw new Error("no answer");
    });
    const failed = await turnOf([], { program: never });
    expect(failed.ended).toMatchObject({ outcome: "failed" });
    expect(failed.events.filter(({ type }) => type === "message")).toEqual([]);
  });

  it("#4187: the address of the account it is signed in to is left out of its answer", async () => {
    const address = STARTED.account.email;
    const frames = [
      init(),
      says(`Yours:\n_${address}, or ${address.toUpperCase()}. Theirs: help@example.org.`),
      result({ result: address }),
    ];
    const { events } = await turnOf(frames);
    const text = "Yours:\n_(address left out), or (address left out). Theirs: help@example.org.";
    expect(events).toContainEqual(expect.objectContaining({ type: "message", text }));
    expect(JSON.stringify(events)).not.toContain(address);

    // The bot was given this one: it is no secret of the program's.
    const kept = expect.objectContaining({ text: expect.stringContaining(address) });
    const asked = await turnOf(frames, { text: `Is ${address} right?` });
    expect(asked.events).toContainEqual(kept);
    const instructions = `You are Ada. People write to ${address}.`;
    const told = await turnOf(frames, { input: { ...INPUT, instructions } });
    expect(told.events).toContainEqual(kept);
  });

  it("#4187: that address is left out whatever characters it has", async () => {
    const { commands } = STARTED;
    for (const email of ["a&b@example.com", "ada+boats$(1)@example.com", "ada@[192.0.2.1]"]) {
      const frames = [init(), says(`It is ${email}, not b@example.com.`), result()];
      const started = async () => ({ commands, account: { email } });
      const { events } = await turnOf([], {
        program: standIn(frames, undefined, undefined, started),
      });
      const text = "It is (address left out), not b@example.com.";
      expect(events).toContainEqual(expect.objectContaining({ type: "message", text }));
    }
  });

  it.each([{ account: { tokenSource: "token" } }, { account: { email: "" } }])(
    "#4187: where the sign-in doesn't say its address, every address the bot wasn't given is left out: $account",
    async ({ account }) => {
      const frames = [init(), says("It is ada@example.com, or help@example.org."), result()];
      const { commands } = STARTED;
      const program = standIn(frames, undefined, undefined, async () => ({ commands, account }));
      const { events } = await turnOf([], { program, text: "Is it help@example.org?" });
      const text = "It is (address left out), or help@example.org.";
      expect(events).toContainEqual(expect.objectContaining({ type: "message", text }));
    },
  );

  it("#4187: an answer with a long run of letters is looked through at once", async () => {
    // With the square of its length this would take minutes.
    const run = "a".repeat(200_000);
    const frames = [init(), says(`${run} ada@example.com`), result()];
    const { commands } = STARTED;
    const program = standIn(frames, undefined, undefined, async () => ({ commands }));
    const { events } = await turnOf([], { program });
    const text = `${run} (address left out)`;
    expect(events).toContainEqual(expect.objectContaining({ type: "message", text }));
  });

  it.each([
    { what: "a message", frame: answer },
    { what: "a result", frame: result() },
  ])(
    "#4187: $what that comes before the program said how it started is withheld",
    async ({ frame }) => {
      const { ended, events, closed } = await turnOf([frame, init(), result()]);
      expect(ended).toMatchObject({
        outcome: "failed",
        failure: { kind: "other", notLimited: true },
      });
      expect(events.filter(({ type }) => type === "message")).toEqual([]);
      expect(closed).toEqual([1]);
    },
  );

  it("#4187: a program that failed to start says why, as in any session", async () => {
    const failed = { is_error: true, api_error_status: 401, result: "Please run /login" };
    const { ended } = await turnOf([result(failed)]);
    expect(ended).toMatchObject({ outcome: "failed" });
    expect(ended).not.toMatchObject({ failure: { notLimited: true } });
  });

  it("#9306: one refused for its sign-in says that it ran without the person's settings", async () => {
    const failed = { is_error: true, api_error_status: 401, result: "Please run /login" };
    const { ended } = await turnOf([init(), result(failed)]);
    expect(ended).toMatchObject({ failure: { kind: "not_signed_in", withoutSettings: true } });
  });

  it.each(["2.1.336", "2.0.400", "2.1.337-beta.1", "unknown"])(
    "#4187: it isn't opened on Claude Code %s, which wasn't shown to hold to it",
    async (version) => {
      const { adapter, opened } = standIn([], version);
      await expect(adapter.openSession(INPUT)).rejects.toThrow(CantAnswerOnlyError);
      expect(opened).toEqual([]);
    },
  );

  it("#4187: it isn't opened where an administrator set tool servers for every session", async () => {
    // Any file stands for theirs: it is never read.
    const { adapter, opened } = standIn([], "2.1.337", claude.path);
    await expect(adapter.openSession(INPUT)).rejects.toThrow(CantAnswerOnlyError);
    expect(opened).toEqual([]);
  });

  it.each([
    ["2.1.336", { needs: "2.1.337" }],
    ["2.1.337-beta.1", undefined],
    ["2.1.337", { managed: true }],
  ])(
    "#9523: one that isn't opened on Claude Code %s says what keeps it from it, where that is known",
    async (version, why) => {
      const managed = why && "managed" in why ? claude.path : undefined;
      const { adapter } = standIn([], version, managed);
      await expect(adapter.openSession(INPUT)).rejects.toMatchObject({
        name: "CantAnswerOnlyError",
        why,
      });
    },
  );
});
