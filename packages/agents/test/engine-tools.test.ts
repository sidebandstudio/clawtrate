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
  CARD_TEXT_MAX_CHARS,
  CARD_WORDS_MAX_CHARS,
  cardText,
  engineToolPrompt,
  ordinal,
  OWN_TOOLS,
  ROUTINE_DAYS,
  TOOL_SERVER_NAME,
} from "../src/engine-tools.ts";
import { loadRecording } from "./recordings.ts";
import { closed, playCodex, recordedText } from "./codex/replay.ts";

/**
 * The engine's tools that start work elsewhere, or change what a routine does later, each with an
 * input and its card's words.
 */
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
  [
    "set_bot_model",
    { bot: "Bo", subscription: "codex", model: "gpt-b" },
    'Change what "Bo" runs on: gpt-b on codex',
  ],
  ["resume_routine", { routine_id: "routine-1" }, "Turn a routine back on"],
  [
    "change_routine_schedule",
    {
      routine_id: "routine-1",
      days: ["friday", "monday", "monday"],
      time: "08:00",
      time_zone: "Europe/Berlin",
    },
    "Change when a routine runs: on Monday and Friday at 08:00 (Europe/Berlin)",
  ],
  [
    "change_routine_message",
    { routine_id: "routine-1", message: "Check the tide tables." },
    "Change the message of a routine: Check the tide tables.",
  ],
  // The agent as the call wrote it is never shown: the engine's own card names it.
  ["sign_in_agent", { agent: "codex" }, "Open an agent's sign-in page on this computer"],
];

/** The engine refuses a sign-in to Kiro for the rest of the turn, and nothing else. */
const IN_TERMINAL = "Only the person can sign in to Kiro.";
const LASTING: EngineToolCard = (tool, input) =>
  tool === "sign_in_agent" && input.agent === "kiro"
    ? { refused: IN_TERMINAL, lasting: true }
    : undefined;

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

  it("#4118: names the routine a change is for, and says when it would run or its new message", () => {
    const known = { routineName: "Morning\ntide" };
    const card = (tool: string, input: Record<string, unknown>) =>
      engineToolPrompt(tool, { routine_id: "routine-1", ...input }, known);
    expect(card("resume_routine", {})).toBe('Turn the routine "Morning tide" back on');
    const runs = (days: unknown, more: Record<string, unknown> = {}) =>
      card("change_routine_schedule", { days, time: "08:30", time_zone: "Europe/Berlin", ...more });
    const changed = 'Change when the routine "Morning tide" runs';
    const at = "at 08:30 (Europe/Berlin)";
    expect(runs(ROUTINE_DAYS)).toBe(`${changed}: every day ${at}`);
    expect(runs(ROUTINE_DAYS.slice(1, 6))).toBe(`${changed}: on weekdays ${at}`);
    expect(runs(["friday", "monday", "wednesday"])).toBe(
      `${changed}: on Monday, Wednesday and Friday ${at}`,
    );
    expect(runs(["sunday"])).toBe(`${changed}: on Sunday ${at}`);
    // Times the tool refuses are not put in words.
    for (const refused of [
      runs([]),
      runs(["today"]),
      runs("monday"),
      runs(["monday"], { time: 8 }),
    ])
      expect(refused).toBe(changed);
    expect(card("change_routine_message", { message: "Check the wind.\nThen the tide." })).toBe(
      'Change the message of the routine "Morning tide": Check the wind. Then the tide.',
    );
  });

  it("#3873: names the bot whose effort changes and the level as the effort menu names it", () => {
    expect(engineToolPrompt("set_effort", { effort: "high" }, { botName: "Pip" })).toBe(
      "Change how hard Pip thinks: High",
    );
    expect(engineToolPrompt("set_effort", { effort: "xhigh" }, { botName: "Pip" })).toBe(
      "Change how hard Pip thinks: Xhigh",
    );
    // The longest level a model's list may name is said whole, so no two read the same.
    const long = "x".repeat(100);
    expect(engineToolPrompt("set_effort", { effort: long }, { botName: "Pip" })).toBe(
      `Change how hard Pip thinks: X${long.slice(1)}`,
    );
    // Without the engine's words, the bot is "it"; with no level, none is said.
    expect(engineToolPrompt("set_effort", { effort: "low" })).toBe(
      "Change how hard it thinks: Low",
    );
    expect(engineToolPrompt("set_effort", {})).toBe("Change how hard it thinks");
  });

  it("says which task of its own a turn's later start_task is", () => {
    const ordinals = [1, 2, 3, 4, 5, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal);
    expect(ordinals).toEqual(
      "1st 2nd 3rd 4th 5th 11th 12th 13th 21st 22nd 23rd 101st 111th".split(" "),
    );
    const start = (input: Record<string, unknown>) =>
      engineToolPrompt("start_task", input, { count: 2 });
    expect(start({ message: "Tidy the notes.", title: "Notes" })).toBe(
      "Start a 2nd task of its own this turn: Notes",
    );
    expect(start({ message: "Tidy the notes." })).toBe(
      "Start a 2nd task of its own this turn: Tidy the notes.",
    );
    expect(start({})).toBe("Start a 2nd task of its own this turn");
    expect(engineToolPrompt("start_task", { message: "Tidy" })).toBe("Start task: Tidy");
  });

  it("still says something with its fields missing, and is never the bare title", () => {
    expect(engineToolPrompt("message_bot", {})).toBe("Message a bot");
    expect(engineToolPrompt("message_bot", { bot: "  ", message: 4 })).toBe("Message a bot");
    expect(engineToolPrompt("make_bot", {})).toBe("Make a bot, also asking first");
    expect(engineToolPrompt("schedule_check_in", {})).toBe("Schedule a routine");
    expect(engineToolPrompt("set_bot_model", {})).toBe("Change what it runs on: a model");
    expect(engineToolPrompt("sign_in_agent", {})).toBe(
      "Open an agent's sign-in page on this computer",
    );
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
/** The engine's limit of tasks one turn starts (`MAX_TASKS_PER_TURN`). */
const MAX_TASKS_A_TURN = 5;
const named = (tool: string, server = SERVER) => `mcp__${server}__${tool}`;
const KEPT_INPUTS: Record<string, Record<string, unknown>> = {
  ask_question: { question: "Which colour?", options: ["Red", "Blue"] },
  send_file: { path: "out/report.pdf" },
  preview_page: { path: "out/quiz.html" },
  render_page: { path: "out/quiz.html", title: "Quiz" },
  rename_bot: { name: "Scout" },
  set_bot_picture: { creature: "owl", colour: "teal" },
  start_task: { message: "Tidy the notes." },
  read_task: { task_id: "task-2" },
  start_brief: {},
  publish_brief: { title: "Morning", needs_you: [], today: [], overnight: [] },
  propose_brief: { days: [1, 2, 3, 4, 5], time: "08:00", time_zone: "America/New_York" },
  remember: { scope: "personal", text: "Starts an internship in June." },
  forget: { scope: "bot", item: "Prefers tea." },
  replace_memory: { scope: "bot", item: "Prefers tea.", text: "Prefers green tea." },
  list_subscriptions: {},
  refresh_models: { subscription: "claude" },
  set_job: { job: "Plans the garden." },
  set_instructions: { text: "Water the beds on Mondays." },
  set_asking: { on: true },
  list_routines: {},
  pause_routine: { routine_id: "routine-1" },
  remove_routine: { routine_id: "routine-1" },
  set_fast_mode: { on: false },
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

/** The engine's words for the calling bot's own effort, as it is called now: Pip. */
const PIP: EngineToolCard = (tool, input) =>
  tool === "set_effort" ? engineToolPrompt(tool, input, { botName: "Pip" }) : undefined;

/** The engine's words for a message to the bot first made as Scout, now called Helper. */
const HELPER: EngineToolCard = (tool, input) =>
  tool === "message_bot" && input.bot === "scout" ? "Message Helper: Check the build" : undefined;

/** What `decide` does for one call: allowed at once, or the request it raised, then declined. */
async function decided(
  { asks, events }: ReturnType<typeof asking>,
  toolName: string,
  input: Record<string, unknown>,
  more: Partial<ToolOptions> = {},
  turnId = "turn-1",
): Promise<"allowed" | RequestEvent> {
  const toolUseID = `tool-${events.length + 1}-${toolName}`;
  const options = { signal: new AbortController().signal, toolUseID, requestId: "r", ...more };
  const result = asks.decide(turnId, toolName, input, options);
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
  it("F-721 leaves computer consent to the engine only on its own server", async () => {
    const input = { action: "screenshot" };
    expect(await decided(asking(), named("computer"), input)).toBe("allowed");
    expect(await decided(asking(), named("computer", "notes"), input)).toMatchObject({
      kind: "approval",
    });
  });

  it("runs each kept tool of the engine's server with no request", async () => {
    expect([...OWN_TOOLS].sort()).toEqual(Object.keys(KEPT_INPUTS).sort());
    const stand = asking();
    for (const [tool, input] of Object.entries(KEPT_INPUTS)) {
      expect(await decided(stand, named(tool), input, { title: title(tool) })).toBe("allowed");
    }
    expect(stand.events).toEqual([]);
  });

  it("asks for each that starts work elsewhere or changes what a routine does later, saying what it wants to do", async () => {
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

  it("#3873: an asking bot's change to its own effort asks, naming it and the level, and turning fast mode off doesn't", async () => {
    const options = (tool: string) => ({ title: title(tool) });
    for (const effort of ["high", "low"]) {
      const raised = await decided(
        asking(SERVER, true, PIP),
        named("set_effort"),
        { effort },
        options("set_effort"),
      );
      expect(raised).toMatchObject({
        kind: "approval",
        prompt: `Change how hard Pip thinks: ${effort === "high" ? "High" : "Low"}`,
      });
    }
    const off = asking(SERVER, true, PIP);
    expect(
      await decided(off, named("set_fast_mode"), { on: false }, options("set_fast_mode")),
    ).toBe("allowed");
    expect(off.events).toEqual([]);
    // A bot that doesn't ask gets no card for either.
    const full = asking(SERVER, false, PIP);
    expect(await decided(full, named("set_effort"), { effort: "high" })).toBe("allowed");
    expect(await decided(full, named("set_fast_mode"), { on: false })).toBe("allowed");
    expect(full.events).toEqual([]);
  });

  it("#4127: a call refused for the rest of the turn is refused in its words with no card, and another asks as before", async () => {
    const stand = () => asking(SERVER, true, LASTING);
    const agent = (name: string) => ({ agent: name });
    const refusing = stand();
    const toolUseID = "tool-refused";
    const options = { signal: new AbortController().signal, toolUseID, requestId: "r" };
    expect(
      await refusing.asks.decide("turn-1", named("sign_in_agent"), agent("kiro"), options),
    ).toEqual({ behavior: "deny", message: IN_TERMINAL, toolUseID });
    expect(refusing.events).toEqual([]);
    // The owner's alone to allow, which no other card of the engine's says.
    expect(await decided(stand(), named("sign_in_agent"), agent("codex"))).toMatchObject({
      kind: "approval",
      ownerOnly: true,
    });
    const other = await decided(stand(), named("make_bot"), { name: "Scout" });
    expect(other).not.toHaveProperty("ownerOnly");
    // Another server's tool of the same name is not the engine's to answer for.
    const notes = await decided(stand(), named("sign_in_agent", "notes"), agent("kiro"));
    expect(notes).toMatchObject({ kind: "approval" });
    expect(notes).not.toHaveProperty("ownerOnly");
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

  it("#4168: a card carries the whole message its words cut, exactly as the call gives it", async () => {
    const message = `${"Water the beds before the heat. ".repeat(8)}\nThen the pots.`;
    const raised = await decided(asking(), named("message_bot"), { bot: "Ada", message }, {});
    expect(raised).toMatchObject({ kind: "approval", text: message });
    expect(raised).not.toHaveProperty("textCut");
  });

  it("#4168: a call the engine would refuse anyway is refused in its words, and no card is shown", async () => {
    const refusing: EngineToolCard = () => ({ refused: "No bot is named Nobody." });
    const stand = asking(SERVER, true, refusing);
    const toolUseID = "tool-refused";
    const options = { signal: new AbortController().signal, toolUseID, requestId: "r" };
    const input = { bot: "Nobody", message: "Hi" };
    expect(await stand.asks.decide("turn-1", named("message_bot"), input, options)).toEqual({
      behavior: "deny",
      message: "No bot is named Nobody.",
      toolUseID,
    });
    expect(stand.events).toEqual([]);
  });

  it("#3844: the engine is told which call it is asked about before a card, so it can mark one it refuses", async () => {
    const asked: Parameters<EngineToolCard>[] = [];
    const stand = asking(SERVER, true, (...call) => {
      asked.push(call);
      return { refused: "June was removed." };
    });
    const input = { bot: "June", message: "Hi" };
    const options = { signal: new AbortController().signal, toolUseID: "tool-1", requestId: "r" };
    await stand.asks.decide("turn-1", named("message_bot"), input, options);
    expect(asked).toEqual([["message_bot", input, { turnId: "turn-1", itemId: "tool-1" }]]);
  });

  it("with full access runs every tool as before", async () => {
    const full = asking(SERVER, false);
    for (const [tool, input] of ASKING)
      expect(await decided(full, named(tool), input)).toBe("allowed");
  });

  it("runs a turn's first task of its own with no request, and asks for each one after", async () => {
    const stand = asking();
    const start = (n: number, turnId = "turn-1") =>
      decided(stand, named("start_task"), { message: `Task ${n} of this turn.` }, {}, turnId);
    expect(await start(1)).toBe("allowed");
    for (let n = 2; n <= MAX_TASKS_A_TURN; n += 1) {
      // Each is declined, and still counts.
      expect(await start(n)).toMatchObject({
        kind: "approval",
        prompt: `Start a ${ordinal(n)} task of its own this turn: Task ${n} of this turn.`,
      });
    }
    // The next turn counts from the start again.
    expect(await start(1, "turn-2")).toBe("allowed");
    expect(await start(2, "turn-2")).toMatchObject({
      prompt: "Start a 2nd task of its own this turn: Task 2 of this turn.",
    });
    const titled = { message: "Long work", title: "Weekly notes" };
    expect(await decided(stand, named("start_task"), titled, {}, "turn-2")).toMatchObject({
      prompt: "Start a 3rd task of its own this turn: Weekly notes",
    });
    // With full access every one runs, as before.
    const full = asking(SERVER, false);
    for (let n = 1; n <= MAX_TASKS_A_TURN; n += 1) {
      expect(await decided(full, named("start_task"), { message: "x" })).toBe("allowed");
    }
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
    const use = async (
      toolName: string,
      input: Record<string, unknown>,
      rules: Rules = NONE,
      turnId = "turn-1",
    ) => {
      const hook = (await stand.asks.beforeTool(turnId, {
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
      return decided(stand, toolName, input, {}, turnId);
    };
    for (const [tool, input] of Object.entries(KEPT_INPUTS)) {
      expect(await use(named(tool), input)).toBe("allowed");
      // A rule of the person's that asks about the engine's server still puts up no card.
      const asked = { ...NONE, ask: [`mcp__${SERVER}`] };
      expect(await use(named(tool), input, asked, "turn-2")).toBe("allowed");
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

/** One of Codex's requests in a turn, and the answer the adapter must send it. */
type Asked = readonly [request: Record<string, unknown>, result: unknown];

/**
 * The hand-made asking conversation as one turn a list of `turns` gives, each turn with Codex's
 * requests in it, in order; `full`: the turns are started with full access.
 */
function codexTurns(folder: string, turns: readonly (readonly Asked[])[], full = false): Recording {
  const recording = loadRecording("file_change_declined/codex_transcript.ndjson");
  const inJson = JSON.stringify(folder).slice(1, -1);
  const all = recording.entries.map((entry) =>
    entry.type === "runtime_exit"
      ? entry
      : {
          ...entry,
          frame: JSON.parse(JSON.stringify(entry.frame).replaceAll("<workspace>", inJson)),
        },
  );
  const labels = all.map((entry) => (entry.type === "runtime_exit" ? undefined : entry.label));
  expect(labels.slice(5, 8)).toEqual(["turn/start", "turn/start", "turn/started"]);
  expect(labels.slice(13, 16)).toEqual(["item/started", "item/completed", "turn/completed"]);
  let rpc = 0;
  const entries = turns.flatMap((asks, index) => {
    const ours = (entry: (typeof all)[number]) => {
      if (entry.type === "runtime_exit") return entry;
      let text = JSON.stringify(entry.frame).replaceAll("0000000000a1", `0000000000a${index + 1}`);
      if (full) {
        text = text
          .replace('"approvalPolicy":"on-request"', '"approvalPolicy":"never"')
          .replace('{"type":"readOnly","networkAccess":false}', '{"type":"dangerFullAccess"}');
      }
      const frame = JSON.parse(text) as Record<string, unknown>;
      return {
        ...entry,
        frame: entry.label === "turn/start" ? { ...frame, id: 3 + index } : frame,
      };
    };
    const requests = asks.flatMap(([request, result]) => {
      const id = rpc++;
      const method = request.method as string;
      const params = JSON.parse(
        JSON.stringify(request.params).replaceAll("0000000000a1", `0000000000a${index + 1}`),
      ) as unknown;
      return [
        { type: "emit_inbound" as const, label: method, frame: { method, id, params } },
        { type: "expect_outbound" as const, label: method, frame: { id, result } },
      ];
    });
    return [...all.slice(5, 8).map(ours), ...requests, ...all.slice(13, 16).map(ours)];
  });
  return { ...recording, entries: [...all.slice(0, 5), ...entries, ...all.slice(16)] };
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
  /** Plays `turns` of asking turns; the requests each turn showed, each declined. */
  async function playedTurns(
    turns: readonly (readonly Asked[])[],
    toolServer = true,
    card?: EngineToolCard,
    full = false,
  ): Promise<RequestEvent[][]> {
    const folder = join(tempDir("codex-engine-tools-"), "bot");
    mkdirSync(folder);
    const play = playCodex(codexTurns(folder, turns, full));
    const session = await play.open({
      cwd: folder,
      permissionMode: full ? "full-access" : "ask",
      ...(toolServer ? { toolServer: TOOL_SERVER } : {}),
      ...(card === undefined ? {} : { engineToolCard: card }),
    });
    const shown: RequestEvent[][] = [];
    for (const [index] of turns.entries()) {
      const turnId = `turn-${index + 1}`;
      const these: RequestEvent[] = [];
      shown.push(these);
      const answering = play.events.until((event) => {
        if (event.type === "request" && event.status === "open" && event.turnId === turnId) {
          these.push(event);
          void session.respond({ requestId: event.id, answer: { optionId: "decline" } });
        }
        return event.type === "turn_ended" && event.turnId === turnId;
      });
      const text = recordedText(play.recording, "turn/start", index + 1);
      await session.startTurn({ turnId, text, files: [] });
      expect(await answering).toMatchObject({ outcome: "finished" });
    }
    await session.close();
    await play.events.until(closed);
    play.player.finish();
    return shown;
  }

  /** Plays one asking turn whose one request is `request`; the requests it showed. */
  const played = async (
    request: Record<string, unknown>,
    result: unknown,
    toolServer = true,
    card?: EngineToolCard,
  ) => (await playedTurns([[[request, result]]], toolServer, card))[0]!;

  it("#4168: a card carries the whole message its words cut, and one the engine would refuse is declined with none", async () => {
    const message = `${"Water the beds before the heat. ".repeat(8)}\nThen the pots.`;
    const to = { bot: "Ada", message };
    expect(await played(elicitation("message_bot", to), DECLINED)).toMatchObject([
      { kind: "approval", text: message },
    ]);
    const refusing: EngineToolCard = () => ({ refused: "No bot is named Nobody." });
    const nobody = elicitation("message_bot", { bot: "Nobody", message: "Hi" });
    expect(await played(nobody, DECLINED, true, refusing)).toEqual([]);
  });

  it("#2531: Codex declines an automatic tool approval after switch-off", async () => {
    const folder = tempDir("codex-engine-tools-");
    const call = elicitation("computer", { action: "screenshot" });
    const play = playCodex(codexTurns(folder, [[[call, DECLINED]]], false), {
      holdAt: [call.method],
    });
    let off = false;
    const session = await play.open({
      cwd: folder,
      permissionMode: "ask",
      toolServer: TOOL_SERVER,
      beforeActing: () => {
        if (off) throw new Error("Off");
      },
    });
    await session.startTurn({
      turnId: "t1",
      text: recordedText(play.recording, "turn/start"),
      files: [],
    });
    await play.player.reached(call.method);
    off = true;
    play.player.release(call.method);
    await new Promise((resolve) => setImmediate(resolve));
    expect(play.sent).toContainEqual(expect.objectContaining({ result: DECLINED }));
    await session.close();
    play.player.finish();
  });

  it("F-721 leaves computer consent to the engine only on its own server", async () => {
    const input = { action: "screenshot" };
    const accepted = { action: "accept", content: {}, _meta: null };
    expect(await played(elicitation("computer", input), accepted)).toEqual([]);
    expect(await played(elicitation("computer", input, "notes"), DECLINED)).toMatchObject([
      { kind: "approval" },
    ]);
  });

  it("approves each kept tool of the engine's server with no request", async () => {
    for (const [tool, input] of Object.entries(KEPT_INPUTS)) {
      const accepted = { action: "accept", content: {}, _meta: null };
      expect(await played(elicitation(tool, input), accepted)).toEqual([]);
    }
  });

  it("asks for each that starts work elsewhere or changes what a routine does later, saying what it wants to do", async () => {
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

  it("#4127: a call refused for the rest of the turn runs with no card, for the tool to say why, and another asks as before", async () => {
    const accepted = { action: "accept", content: {}, _meta: null };
    const signIn = (agent: string, server?: string) =>
      elicitation("sign_in_agent", { agent }, server);
    const turn: Asked[] = [
      [signIn("kiro"), accepted],
      [signIn("codex"), DECLINED],
      [signIn("kiro", "notes"), DECLINED],
    ];
    const [shown] = await playedTurns([turn], true, LASTING);
    expect(shown).toHaveLength(2);
    expect(shown![0]).toMatchObject({
      prompt: "Open an agent's sign-in page on this computer",
      ownerOnly: true,
    });
    expect(shown![1]).not.toHaveProperty("ownerOnly");
  });

  it("runs a turn's first task of its own with no request, and asks for each one after", async () => {
    const accepted = { action: "accept", content: {}, _meta: null };
    const start = (n: number) => elicitation("start_task", { message: `Task ${n} of this turn.` });
    const turn: Asked[] = [[start(1), accepted]];
    for (let n = 2; n <= MAX_TASKS_A_TURN; n += 1) turn.push([start(n), DECLINED]);
    const [first, second] = await playedTurns([
      turn,
      [
        [start(1), accepted],
        [start(2), DECLINED],
      ],
    ]);
    expect(first!.map((request) => request.prompt)).toEqual(
      [2, 3, 4, 5].map(
        (n) => `Start a ${ordinal(n)} task of its own this turn: Task ${n} of this turn.`,
      ),
    );
    // The next turn counts from the start again.
    expect(second!.map((request) => request.prompt)).toEqual([
      "Start a 2nd task of its own this turn: Task 2 of this turn.",
    ]);
  });

  it("with full access counts nothing: Codex asks for none, and one asked is shown as before", async () => {
    const start = elicitation("start_task", { message: "Tidy" });
    const [shown] = await playedTurns(
      [
        [
          [start, DECLINED],
          [start, DECLINED],
        ],
      ],
      true,
      undefined,
      true,
    );
    expect(shown!.map((request) => request.prompt)).toEqual([
      "Start task: Tidy",
      "Start task: Tidy",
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

describe("#4168: the whole text of a card", () => {
  it("#4168: is the field its words cut, exactly as given, and none when the words show all of it", () => {
    const long = `${"Check the tide tables. ".repeat(10)}Then the harbour.`;
    expect(cardText("message_bot", { bot: "Ada", message: long })).toEqual({ text: long });
    expect(cardText("make_bot", { name: "Bo", job: long })).toEqual({ text: long });
    expect(cardText("schedule_check_in", { text: long })).toEqual({ text: long });
    expect(cardText("change_routine_message", { routine_id: 1, message: long })).toEqual({
      text: long,
    });
    // A line break the words fold into a space is kept, as are spaces at either end.
    expect(cardText("message_bot", { bot: "Ada", message: "Hi\nthere " })).toEqual({
      text: "Hi\nthere ",
    });
    // A character the words leave out is kept, however short the text.
    expect(cardText("message_bot", { bot: "Ada", message: "Pay \u202E05 now" })).toEqual({
      text: "Pay \u202E05 now",
    });
    expect(cardText("message_bot", { bot: "Ada", message: "Hi there" })).toBeUndefined();
    // Short enough for the words, with a character that may not show.
    for (const message of ["Hi\uFE01 there", "Hi\u2800there", "Hi\u200D\u200Dthere"]) {
      expect(cardText("message_bot", { bot: "Ada", message })).toEqual({ text: message });
    }
    expect(cardText("message_bot", { bot: "Ada", message: "" })).toBeUndefined();
    expect(cardText("set_bot_model", { bot: "Ada", model: long })).toBeUndefined();
    expect(cardText("set_effort", { effort: long })).toBeUndefined();
    expect(cardText("start_task", { message: long })).toEqual({ text: long });
  });

  it("#4168: is a task's title and then its whole message, each as given, as the words show the title alone", () => {
    const task = { title: "Tidy\tthe notes ", message: "Sort them.\nThen file \u202Ethem." };
    expect(cardText("start_task", task)).toEqual({
      text: "Tidy\tthe notes \n\nSort them.\nThen file \u202Ethem.",
    });
    // A message short enough for the words is still not in them beside a title.
    expect(cardText("start_task", { title: "Notes", message: "Tidy" })).toEqual({
      text: "Notes\n\nTidy",
    });
    // A blank title names nothing: the task is named from its message, which the words show.
    expect(cardText("start_task", { title: " ", message: "Tidy" })).toBeUndefined();
    // Both are held to the one bound, and the end of the message is what is cut.
    const message = "x".repeat(CARD_TEXT_MAX_CHARS);
    expect(cardText("start_task", { title: "Notes", message })).toEqual({
      text: `Notes\n\n${message}`.slice(0, CARD_TEXT_MAX_CHARS),
      textCut: true,
    });
  });

  it("#4168: is cut at its bound, never inside a character, and says so", () => {
    const over = "x".repeat(CARD_TEXT_MAX_CHARS + 1);
    expect(cardText("message_bot", { bot: "Ada", message: over })).toEqual({
      text: "x".repeat(CARD_TEXT_MAX_CHARS),
      textCut: true,
    });
    const split = `${"x".repeat(CARD_TEXT_MAX_CHARS - 1)}🌊 and on`;
    expect(cardText("message_bot", { bot: "Ada", message: split })).toEqual({
      text: "x".repeat(CARD_TEXT_MAX_CHARS - 1),
      textCut: true,
    });
    const exact = "x".repeat(CARD_TEXT_MAX_CHARS);
    expect(cardText("message_bot", { bot: "Ada", message: exact })).toEqual({ text: exact });
  });
});
