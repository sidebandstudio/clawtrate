import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanUseTool, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { AgentEvent, EngineToolCard, Recording, RequestEvent } from "../src/index.ts";
import { Asks } from "../src/claude/asks.ts";
import { codexLaunch } from "../src/codex/launch.ts";
import {
  CARD_NAME_MAX_CHARS,
  CARD_WORDS_MAX_CHARS,
  engineToolPrompt,
  OWN_TOOLS,
  TOOL_SERVER_NAME,
} from "../src/engine-tools.ts";
import { loadRecording } from "./recordings.ts";
import { closed, playCodex, recordedText } from "./codex/replay.ts";

/** The engine's tools that start work elsewhere, each with an input and its card's words. */
const ASKING: readonly (readonly [string, Record<string, unknown>, string])[] = [
  [
    "message_bot",
    { bot: "Ada", message: "Can you check the build?" },
    'Message "Ada": Can you check the build?',
  ],
  [
    "make_bot",
    { name: "Scout", job: "Watches the nightly build." },
    "Make a bot named Scout: Watches the nightly build, also asking first",
  ],
  [
    "schedule_check_in",
    { text: "Look at the open issues", every_minutes: 30 },
    "Schedule a routine: Look at the open issues, every 30 minutes",
  ],
];

/** A tool's bare title, as a program makes it from the name. */
const title = (tool: string) =>
  tool
    .split("_")
    .map((word) => `${word[0]!.toUpperCase()}${word.slice(1)}`)
    .join(" ");

describe("a card for one of the engine's tools", () => {
  it("says what the bot wants to do, from the call's input", () => {
    for (const [tool, input, words] of ASKING) expect(engineToolPrompt(tool, input)).toBe(words);
    expect(engineToolPrompt("make_bot", { name: "Scout" })).toBe(
      "Make a bot named Scout, also asking first",
    );
    const at = { text: "Wish them luck", at: "2026-12-24T09:00:00+01:00" };
    expect(engineToolPrompt("schedule_check_in", at)).toBe(
      "Schedule a routine: Wish them luck, at 2026-12-24T09:00:00+01:00",
    );
    const named = { text: "Look at the build", every_minutes: 60, name: "Hourly\nbuild" };
    expect(engineToolPrompt("schedule_check_in", { ...named, new_task_each_time: true })).toBe(
      'Schedule a routine "Hourly build": Look at the build, every 60 minutes, a new task each time',
    );
    expect(engineToolPrompt("schedule_check_in", { ...named, new_task_each_time: false })).toBe(
      'Schedule a routine "Hourly build": Look at the build, every 60 minutes',
    );
    expect(engineToolPrompt("schedule_check_in", { name: "  ", new_task_each_time: true })).toBe(
      "Schedule a routine, a new task each time",
    );
    const cron = { text: "Standup notes", cron: "0 8 * * 1-5", time_zone: "Europe/Berlin" };
    expect(engineToolPrompt("schedule_check_in", cron)).toBe(
      "Schedule a routine: Standup notes, on 0 8 * * 1-5 (Europe/Berlin)",
    );
    expect(engineToolPrompt("tidy_folder", { folder: "out", depth: 2 })).toBe("Tidy folder: out");
  });

  it("still says something with its fields missing, and is never the bare title", () => {
    expect(engineToolPrompt("message_bot", {})).toBe("Message a bot");
    expect(engineToolPrompt("message_bot", { bot: "  ", message: 4 })).toBe("Message a bot");
    expect(engineToolPrompt("make_bot", {})).toBe("Make a bot, also asking first");
    expect(engineToolPrompt("schedule_check_in", {})).toBe("Schedule a routine");
    expect(engineToolPrompt("tidy_folder", {})).toBe("Tidy folder, with nothing given");
    for (const tool of [...ASKING.map(([name]) => name), ...OWN_TOOLS, "tidy_folder"]) {
      for (const input of [{}, { x: 1 }, { text: "" }]) {
        expect(engineToolPrompt(tool, input)).not.toBe(title(tool));
      }
    }
  });

  it("is one line, and cuts an over-long field: a name to its bound, words at a word", () => {
    const long = `${"word ".repeat(100)}end`;
    const message = engineToolPrompt("message_bot", { bot: "B".repeat(500), message: long });
    expect(message).toBe(
      `Message "${"B".repeat(CARD_NAME_MAX_CHARS)}": ${"word ".repeat(CARD_WORDS_MAX_CHARS / 5 - 1)}word…`,
    );
    const broken = engineToolPrompt("make_bot", { name: "Sc\nout‮", job: "one\r\ntwo\u0007" });
    expect(broken).toBe("Make a bot named Sc out: one two, also asking first");
    const longest = engineToolPrompt("schedule_check_in", {
      name: "n".repeat(500),
      text: "t".repeat(500),
      at: "a".repeat(500),
      new_task_each_time: true,
    });
    expect(longest).toBe(
      `Schedule a routine "${"n".repeat(CARD_NAME_MAX_CHARS)}": ${"t".repeat(CARD_WORDS_MAX_CHARS)}…, ` +
        `at ${"a".repeat(CARD_NAME_MAX_CHARS)}, a new task each time`,
    );
    const unbroken = engineToolPrompt("schedule_check_in", { text: "x".repeat(500), cron: "* *" });
    expect(unbroken).toBe(`Schedule a routine: ${"x".repeat(CARD_WORDS_MAX_CHARS)}…, on * *`);
  });
});

type ToolOptions = Parameters<CanUseTool>[2];
const SERVER = TOOL_SERVER_NAME;
const named = (tool: string, server = SERVER) => `mcp__${server}__${tool}`;
const KEPT_INPUTS: Record<string, Record<string, unknown>> = {
  ask_question: { question: "Which colour?", options: ["Red", "Blue"] },
  send_file: { path: "out/report.pdf" },
  rename_bot: { name: "Scout" },
  set_bot_picture: { creature: "owl", colour: "teal" },
  start_task: { message: "Tidy the notes." },
  read_task: { task_id: "task-2" },
};

/** Asking, with the engine's server given at launch; the events it raises. */
function asking(server: string | null = SERVER, ask = true, card?: EngineToolCard) {
  const events: AgentEvent[] = [];
  const engine = server === null ? undefined : { name: server, card };
  return {
    events,
    asks: new Asks((event) => events.push(event), ask, undefined, undefined, engine),
  };
}

/** The engine's words for a message to the bot first made as Scout, now called Helper. */
const HELPER: EngineToolCard = (tool, input) =>
  tool === "message_bot" && input.bot === "scout" ? "Message Helper: Check the build" : undefined;

/** What `decide` does for one call: allowed at once, or the request it raised, then declined. */
async function decided(
  { asks, events }: ReturnType<typeof asking>,
  toolName: string,
  input: Record<string, unknown>,
  more: Partial<ToolOptions> = {},
): Promise<"allowed" | RequestEvent> {
  const toolUseID = `tool-${events.length + 1}-${toolName}`;
  const options = { signal: new AbortController().signal, toolUseID, requestId: "r", ...more };
  const result = asks.decide("turn-1", toolName, input, options);
  const raised = events.find(
    (event): event is RequestEvent => event.type === "request" && event.id === toolUseID,
  );
  if (raised === undefined) {
    expect(await result).toMatchObject({ behavior: "allow", updatedInput: input });
    return "allowed";
  }
  asks.answer(raised.id, { optionId: "decline" });
  expect(await result).toMatchObject({ behavior: "deny" });
  return raised;
}

describe("in ask, Claude Code's permission callback", () => {
  it("runs each kept tool of the engine's server with no request", async () => {
    expect([...OWN_TOOLS].sort()).toEqual(Object.keys(KEPT_INPUTS).sort());
    const stand = asking();
    for (const [tool, input] of Object.entries(KEPT_INPUTS)) {
      expect(await decided(stand, named(tool), input, { title: title(tool) })).toBe("allowed");
    }
    expect(stand.events).toEqual([]);
  });

  it("asks for the three that start work elsewhere, saying what each wants to do", async () => {
    for (const [tool, input, words] of ASKING) {
      const raised = await decided(asking(), named(tool), input, { title: title(tool) });
      expect(raised).toMatchObject({ kind: "approval", prompt: words });
    }
  });

  it("names a message's bot as the engine resolves it, else as typed, in quotes", async () => {
    const options = { title: "Message Bot" };
    const to = (bot: string) => ({ bot, message: "Check the build" });
    expect(
      await decided(asking(SERVER, true, HELPER), named("message_bot"), to("scout"), options),
    ).toMatchObject({
      prompt: "Message Helper: Check the build",
    });
    expect(
      await decided(asking(SERVER, true, HELPER), named("message_bot"), to("Nobody"), options),
    ).toMatchObject({
      prompt: 'Message "Nobody": Check the build',
    });
  });

  it("asks with words for a tool of the engine's server on neither list", async () => {
    const raised = await decided(asking(), named("tidy_folder"), { folder: "out" }, { title: "T" });
    expect(raised).toMatchObject({ prompt: "Tidy folder: out" });
  });

  it("asks as before for a tool of the same name on another server, or with no engine server", async () => {
    const input = KEPT_INPUTS.ask_question!;
    const options = { title: "Ask Question" };
    expect(await decided(asking(), named("ask_question", "notes"), input, options)).toMatchObject({
      prompt: "Ask Question",
    });
    expect(await decided(asking(null), named("ask_question"), input, options)).toMatchObject({
      prompt: "Ask Question",
    });
    const elsewhere = { ...options, mcpServer: { name: "clawtrate-notes", source: "user" } };
    expect(await decided(asking(), named("ask_question"), input, elsewhere)).toMatchObject({
      prompt: "Ask Question",
    });
    const ours = { ...options, mcpServer: { name: SERVER, source: "dynamic" } };
    expect(await decided(asking(), named("ask_question"), input, ours)).toBe("allowed");
  });

  it("with full access runs every tool as before", async () => {
    const full = asking(SERVER, false);
    for (const [tool, input] of ASKING)
      expect(await decided(full, named(tool), input)).toBe("allowed");
  });

  it("runs the kept tools in Claude Code's own order, rules and mode first, with no rule of the person's", async () => {
    const folder = join(tempDir("engine-tools-"), "bot");
    mkdirSync(folder);
    writeFileSync(join(folder, "bot.json"), "{}");
    const events: AgentEvent[] = [];
    const stand = {
      events,
      asks: new Asks((event) => events.push(event), true, undefined, folder, { name: SERVER }),
    };
    /** The hook, then the person's rules (deny, ask, allow), then the mode (default), then the callback. */
    const use = async (toolName: string, input: Record<string, unknown>, rules: Rules = NONE) => {
      const hook = (await stand.asks.beforeTool("turn-1", {
        hook_event_name: "PreToolUse",
        session_id: "s",
        transcript_path: "/nowhere",
        cwd: folder,
        tool_name: toolName,
        tool_input: input,
        tool_use_id: "t",
      } as HookInput)) as { hookSpecificOutput?: { permissionDecision?: string } };
      const said = hook.hookSpecificOutput?.permissionDecision;
      if (said === "deny") return "denied";
      const matches = (rule: string) => rule === toolName || toolName.startsWith(`${rule}__`);
      if (rules.deny.some(matches)) return "denied";
      if (said !== "ask" && !rules.ask.some(matches) && rules.allow.some(matches)) return "allowed";
      return decided(stand, toolName, input);
    };
    for (const [tool, input] of Object.entries(KEPT_INPUTS)) {
      expect(await use(named(tool), input)).toBe("allowed");
      // A rule of the person's that asks about the engine's server still puts up no card.
      expect(await use(named(tool), input, { ...NONE, ask: [`mcp__${SERVER}`] })).toBe("allowed");
    }
    expect(stand.events).toEqual([]);
    expect(await use(named("message_bot"), { bot: "Ada", message: "Hi" })).toMatchObject({
      prompt: 'Message "Ada": Hi',
    });
    // The refusal of a write to the bot's settings files is unchanged and still comes first.
    expect(await use("Write", { file_path: join(folder, "bot.json"), content: "{}" })).toBe(
      "denied",
    );
  });
});

interface Rules {
  readonly allow: readonly string[];
  readonly ask: readonly string[];
  readonly deny: readonly string[];
}
const NONE: Rules = { allow: [], ask: [], deny: [] };

/** The hand-made asking turn, with Codex's request in it replaced by `request` and answered by `result`. */
function codexAsks(folder: string, request: Record<string, unknown>, result: unknown): Recording {
  const recording = loadRecording("file_change_declined/codex_transcript.ndjson");
  const inJson = JSON.stringify(folder).slice(1, -1);
  const entries = recording.entries.map((entry) => {
    if (entry.type === "runtime_exit") return entry;
    const frame = JSON.parse(JSON.stringify(entry.frame).replaceAll("<workspace>", inJson));
    if (entry.label !== "item/fileChange/requestApproval") return { ...entry, frame };
    if (entry.type === "expect_outbound") return { ...entry, frame: { ...frame, result } };
    return { ...entry, label: request.method as string, frame: { ...frame, ...request } };
  });
  return { ...recording, entries };
}

/** Codex's elicitation asking to approve a call of `tool` on `serverName`. */
const elicitation = (tool: string, toolParams: Record<string, unknown>, serverName = SERVER) => ({
  method: "mcpServer/elicitation/request",
  params: {
    threadId: "019a0000-0000-7000-8000-000000000001",
    turnId: "019a0000-0000-7000-8000-0000000000a1",
    serverName,
    environmentId: null,
    mode: "form",
    _meta: {
      codex_approval_kind: "mcp_tool_call",
      persist: "session",
      tool_name: tool,
      tool_params: toolParams,
    },
    message: `Allow the ${serverName} MCP server to run tool "${tool}"?`,
    requestedSchema: { type: "object", properties: {} },
  },
});

const DECLINED = { action: "decline", content: null, _meta: null };
const TOOL_SERVER = { url: "http://127.0.0.1:4100/mcp", bearerToken: "tok-engine-tools-test" };

describe("in ask, the Codex adapter", () => {
  /** Plays one asking turn whose request is `request`; the requests it showed, each declined. */
  async function played(
    request: Record<string, unknown>,
    result: unknown,
    toolServer = true,
    card?: EngineToolCard,
  ) {
    const folder = join(tempDir("codex-engine-tools-"), "bot");
    mkdirSync(folder);
    const play = playCodex(codexAsks(folder, request, result));
    const session = await play.open({
      cwd: folder,
      permissionMode: "ask",
      ...(toolServer ? { toolServer: TOOL_SERVER } : {}),
      ...(card === undefined ? {} : { engineToolCard: card }),
    });
    await session.startTurn({
      turnId: "turn-1",
      text: recordedText(play.recording, "turn/start"),
      files: [],
    });
    const shown: RequestEvent[] = [];
    const answering = play.events.until((event) => {
      if (event.type === "request" && event.status === "open") {
        shown.push(event);
        void session.respond({ requestId: event.id, answer: { optionId: "decline" } });
      }
      return event.type === "turn_ended";
    });
    expect(await answering).toMatchObject({ outcome: "finished" });
    await play.events.until(closed);
    play.player.finish();
    return shown;
  }

  it("approves each kept tool of the engine's server with no request", async () => {
    for (const [tool, input] of Object.entries(KEPT_INPUTS)) {
      const accepted = { action: "accept", content: {}, _meta: null };
      expect(await played(elicitation(tool, input), accepted)).toEqual([]);
    }
  });

  it("asks for the three that start work elsewhere, saying what each wants to do", async () => {
    for (const [tool, input, words] of ASKING) {
      const shown = await played(elicitation(tool, input), DECLINED);
      expect(shown).toMatchObject([{ kind: "approval", prompt: words }]);
    }
    const to = (bot: string) => elicitation("message_bot", { bot, message: "Check the build" });
    expect(await played(to("scout"), DECLINED, true, HELPER)).toMatchObject([
      { prompt: "Message Helper: Check the build" },
    ]);
    expect(await played(to("Nobody"), DECLINED, true, HELPER)).toMatchObject([
      { prompt: 'Message "Nobody": Check the build' },
    ]);
    const other = await played(elicitation("tidy_folder", { folder: "out" }), DECLINED);
    expect(other).toMatchObject([{ prompt: "Tidy folder: out" }]);
  });

  it("asks as before for a tool of the same name on another server, or with no engine server", async () => {
    const asked = elicitation("ask_question", KEPT_INPUTS.ask_question!, "notes");
    expect(await played(asked, DECLINED)).toMatchObject([
      { prompt: 'Allow the notes MCP server to run tool "ask_question"?' },
    ]);
    const ours = elicitation("ask_question", KEPT_INPUTS.ask_question!);
    expect(await played(ours, DECLINED, false)).toMatchObject([
      { prompt: 'Allow the clawtrate MCP server to run tool "ask_question"?' },
    ]);
  });

  it("is started so every approval of a tool call names its server, only when asking", () => {
    const plain = { cwd: "/w", instructions: "", env: {} };
    const input = { ...plain, toolServer: TOOL_SERVER };
    const mac = { platform: "darwin" as const, exists: () => false };
    const flag = "features.tool_call_mcp_elicitation=true";
    expect(codexLaunch({ ...input, permissionMode: "ask" }, undefined, mac).args).toContain(flag);
    expect(
      codexLaunch({ ...input, permissionMode: "full-access" }, undefined, mac).args,
    ).not.toContain(flag);
    expect(codexLaunch({ ...plain, permissionMode: "ask" }, undefined, mac).args).not.toContain(
      flag,
    );
  });
});
