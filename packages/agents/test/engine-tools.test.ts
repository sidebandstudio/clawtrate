import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanUseTool, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type {
  AgentEvent,
  EngineAsks,
  EngineToolCard,
  Recording,
  RequestEvent,
} from "../src/index.ts";
import { Asks } from "../src/claude/asks.ts";
import { codexLaunch } from "../src/codex/launch.ts";
import {
  CARD_NAME_MAX_CHARS,
  CARD_TEXT_MAX_CHARS,
  CARD_TIME_MAX_CHARS,
  CARD_WORDS_MAX_CHARS,
  cardText,
  engineToolPrompt,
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
    'Make a bot named "Scout" that asks before changes: Watches the nightly build.',
  ],
  [
    "schedule_check_in",
    { text: "Look at the open issues", every_minutes: 30 },
    "Schedule a routine, every 30 minutes: Look at the open issues",
  ],
  [
    "set_bot_model",
    { bot: "Bo", subscription: "codex", model: "gpt-b" },
    'Change the model of "Bo" to gpt-b on codex',
  ],
  [
    "add_subscription",
    { agent: "codex", name: "Work" },
    'Add a subscription of Codex named "Work"',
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
    "Change when a routine runs: Mondays and Fridays at 8:00 AM Berlin",
  ],
  [
    "change_routine_message",
    { routine_id: "routine-1", message: "Check the tide tables." },
    "Change the message of a routine: Check the tide tables.",
  ],
  // The agent as the call wrote it is never shown: the engine's own card names it.
  ["sign_in_agent", { agent: "codex" }, "Open an agent's sign-in page on the bot's computer"],
  [
    "send_to_t3_thread",
    { thread: "thread-a", message: "Also fix the footer." },
    'Send a message to the T3 Code thread "thread-a": Also fix the footer.',
  ],
  [
    "start_t3_thread",
    { project: "/work/site", message: "Fix the footer." },
    'Start a T3 Code thread in "/work/site": Fix the footer.',
  ],
];

/** The tools an engine that asks itself names to the session. */
const ENGINE_ASKS: EngineAsks = {
  tools: [...OWN_TOOLS, ...ASKING.map(([tool]) => tool)],
  own: () => true,
};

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
      'Make a bot named "Scout" that asks before changes',
    );
    const at = { text: "Wish them luck", at: "2026-12-24T09:00:00+01:00" };
    expect(engineToolPrompt("schedule_check_in", at)).toBe(
      "Schedule a routine, once, Dec 24, 2026 at 8:00 AM UTC: Wish them luck",
    );
    const named = { text: "Look at the build", every_minutes: 60, name: "Hourly\nbuild" };
    expect(engineToolPrompt("schedule_check_in", { ...named, new_task_each_time: true })).toBe(
      'Schedule a routine "Hourly build", every hour, a new task each time: Look at the build',
    );
    expect(engineToolPrompt("schedule_check_in", { ...named, new_task_each_time: false })).toBe(
      'Schedule a routine "Hourly build", every hour: Look at the build',
    );
    expect(engineToolPrompt("schedule_check_in", { name: "  ", new_task_each_time: true })).toBe(
      "Schedule a routine, a new task each time",
    );
    const cron = { text: "Standup notes", cron: "0 8 * * 1-5", time_zone: "Europe/Berlin" };
    expect(engineToolPrompt("schedule_check_in", cron)).toBe(
      "Schedule a routine, weekdays at 8:00 AM Berlin: Standup notes",
    );
    expect(engineToolPrompt("tidy_folder", { folder: "out", depth: 2 })).toBe("Tidy folder: out");
  });

  it("#2531: names the other computer a file comes from", () => {
    const file = { path: "out/report.pdf", caption: "The report" };
    expect(engineToolPrompt("send_file", file, { from: "Studio" })).toBe(
      'Send you the file "out/report.pdf" from Studio: The report',
    );
  });

  it("#4345: says when a new routine runs in the Routines page's words, and the city its time is in", () => {
    // The card's words for when, the same whether its text is short or cut.
    const runs = (when: Record<string, unknown>, timeZone?: string) => {
      const known = timeZone === undefined ? {} : { timeZone };
      const card = (text: string) =>
        engineToolPrompt("schedule_check_in", { ...when, text }, known);
      const words = card("Standup").slice("Schedule a routine, ".length, -": Standup".length);
      expect(card("Standup")).toBe(`Schedule a routine, ${words}: Standup`);
      const long = "x".repeat(CARD_WORDS_MAX_CHARS);
      expect(card(`${long}x`)).toBe(`Schedule a routine, ${words}: ${long}…`);
      return words;
    };
    for (const [cron, words] of [
      ["30 7 * * *", "every day at 7:30 AM"],
      ["0 17 * * 0,6", "weekends at 5:00 PM"],
      ["0 9 * * mon,thu", "Mondays and Thursdays at 9:00 AM"],
      // Neither is one time on days of the week.
      ["*/15 9-17 * * 1-5", "on */15 9-17 * * 1-5"],
      ["0 9 1 * *", "on 0 9 1 * *"],
      // Days past the bound of what a card shows are read too.
      [`0 9 * * ${"1,".repeat(CARD_TIME_MAX_CHARS)}5`, "Mondays and Fridays at 9:00 AM"],
    ] as const) {
      const berlin = { cron, time_zone: "Europe/Berlin" };
      // Its own zone's, whatever the engine's is; with none of its own it runs in the engine's.
      for (const here of ["Europe/Berlin", "UTC", undefined])
        expect(runs(berlin, here)).toBe(`${words} Berlin`);
      expect(runs({ cron }, "America/New_York")).toBe(`${words} New York`);
      expect(runs({ cron, time_zone: "UTC" }, "Europe/Berlin")).toBe(`${words} UTC`);
    }
    for (const [every_minutes, words] of [
      [1, "every minute"],
      [90, "every 90 minutes"],
      [120, "every 2 hours"],
      [1440, "every day"],
    ] as const)
      expect(runs({ every_minutes }, "Europe/Berlin")).toBe(words);
    const at = "2026-12-24T09:00:00+01:00";
    expect(runs({ at }, "Europe/Berlin")).toBe("once, Dec 24, 2026 at 9:00 AM Berlin");
    // A session on another computer isn't told the engine's zone: its card tells the time in UTC.
    for (const here of ["UTC", undefined])
      expect(runs({ at }, here)).toBe("once, Dec 24, 2026 at 8:00 AM UTC");
    // Times the tool refuses are not put in words.
    for (const refused of ["tomorrow", "2026-12-24T09:00"])
      expect(runs({ at: refused }, "UTC")).toBe(`at ${refused}`);
  });

  it("#4345: puts what the engine says before the bot's own text, whatever its length", () => {
    const text = "Read the tide tables. ".repeat(20);
    const cards = [
      [
        "schedule_check_in",
        { name: "Harbour tide", text, cron: "0 8 * * 1-5", new_task_each_time: true },
        'Schedule a routine "Harbour tide", weekdays at 8:00 AM, a new task each time: ',
      ],
      [
        "make_bot",
        { name: "Bittern", job: text },
        'Make a bot named "Bittern" that asks before changes: ',
      ],
      ["make_bot", { job: text }, "Make a bot that asks before changes: "],
      [
        "message_task",
        { task_id: "t-1", message: text },
        "Send a message to its task “Garden plan”: ",
      ],
      ["start_task", { message: text }, "Start a new task of its own: "],
      ["message_bot", { bot: "Ada", message: text }, 'Message "Ada": '],
      ["change_routine_message", { message: text }, "Change the message of a routine: "],
      ["tidy_folder", { folder: text }, "Tidy folder: "],
    ] as const;
    for (const [tool, input, ours] of cards) {
      const words = engineToolPrompt(tool, input, { taskTitle: "Garden plan" });
      expect(words.startsWith(`${ours}Read the tide tables. Read`), words).toBe(true);
      expect(words.endsWith("…"), words).toBe(true);
    }
  });

  it("#4345: writes a quotation mark in a name as an apostrophe, so none ends the name early", () => {
    const marks = ['"', '""', "''", "\u2019\u2019", "'\"", "\u201C", "\u201D", "\u00AB", "\u00BB"];
    for (const mark of [...marks, ..."\u02BA\u05F4\u2033\u2036\u275E\u3003\u300D\u301E\uFF02"]) {
      const name = `Tide${mark} now${mark}`;
      const shown = "Tide' now'";
      for (const [tool, words] of [
        ["make_bot", `Make a bot named "${shown}" that asks before changes`],
        ["schedule_check_in", `Schedule a routine "${shown}"`],
        ["resume_routine", `Turn the routine "${shown}" back on`],
        ["change_routine_schedule", `Change when the routine "${shown}" runs`],
        ["change_routine_message", `Change the message of the routine "${shown}"`],
        ["message_task", `Send a message to its task “${shown}”`],
      ] as const) {
        const known = { routineName: name, taskTitle: name };
        expect(engineToolPrompt(tool, { name }, known)).toBe(words);
      }
    }
  });

  it("#4345: an apostrophe in a name stays as it was typed", () => {
    for (const name of ["Ada's tide", "Ada\u2019s tide", "Rock 'n' roll"])
      expect(engineToolPrompt("make_bot", { name })).toBe(
        `Make a bot named "${name}" that asks before changes`,
      );
  });

  it("#4345: a zone that is only an offset is told as its real offset from UTC", () => {
    for (const [time_zone, words] of [
      ["Etc/GMT+5", "UTC-5"],
      ["Etc/GMT-3", "UTC+3"],
      ["Etc/GMT+0", "UTC"],
      ["Etc/UTC", "UTC"],
    ] as const) {
      const input = { text: "Look", cron: "0 8 * * *", time_zone };
      expect(engineToolPrompt("schedule_check_in", input)).toBe(
        `Schedule a routine, every day at 8:00 AM ${words}: Look`,
      );
    }
  });

  it("#4118: names the routine a change is for, and says when it would run or its new message", () => {
    const known = { routineName: "Morning\ntide" };
    const card = (tool: string, input: Record<string, unknown>) =>
      engineToolPrompt(tool, { routine_id: "routine-1", ...input }, known);
    expect(card("resume_routine", {})).toBe('Turn the routine "Morning tide" back on');
    const runs = (days: unknown, more: Record<string, unknown> = {}) =>
      card("change_routine_schedule", { days, time: "08:30", time_zone: "Europe/Berlin", ...more });
    const changed = 'Change when the routine "Morning tide" runs';
    const at = "at 8:30 AM Berlin";
    expect(runs(ROUTINE_DAYS)).toBe(`${changed}: every day ${at}`);
    expect(runs(ROUTINE_DAYS.slice(1, 6))).toBe(`${changed}: weekdays ${at}`);
    expect(runs(["friday", "monday", "wednesday"])).toBe(
      `${changed}: Mondays, Wednesdays and Fridays ${at}`,
    );
    expect(runs(["sunday"])).toBe(`${changed}: Sundays ${at}`);
    // Times the tool refuses are not put in words.
    for (const refused of [
      runs([]),
      runs(["today"]),
      runs("monday"),
      runs(["monday"], { time: 8 }),
      runs(["monday"], { time: "24:00" }),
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
      "Change how hard Pip thinks: Extra high",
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

  it("says a start_task starts a new task of the bot's own, by its title or its first words", () => {
    const start = (input: Record<string, unknown>) => engineToolPrompt("start_task", input);
    expect(start({ message: "Tidy the notes.", title: "Notes" })).toBe(
      "Start a new task of its own: Notes",
    );
    expect(start({ message: "Tidy the notes." })).toBe(
      "Start a new task of its own: Tidy the notes.",
    );
    expect(start({})).toBe("Start a new task of its own");
  });

  it("#4327: says a message_task sends a message to a task of the bot's own, naming it by its title", () => {
    const send = (input: Record<string, unknown>, taskTitle?: string) =>
      engineToolPrompt("message_task", input, { ...(taskTitle && { taskTitle }) });
    expect(send({ task_id: "t-1", message: "Water the beds." }, "Garden plan")).toBe(
      "Send a message to its task “Garden plan”: Water the beds.",
    );
    expect(send({ task_id: "t-1", message: "Water the beds." })).toBe(
      'Send a message to its task "t-1": Water the beds.',
    );
    expect(cardText("message_task", { message: "Water the beds." })).toBeUndefined();
  });

  it("#4425: a move's card names the subscription as the engine gives it, never its id", () => {
    const input = { bot: "Bo", subscription: "5f0c", model: "gpt-b" };
    const subscriptionName = "Codex\u00a0·\u00a0Work";
    expect(engineToolPrompt("set_bot_model", input, { subscriptionName })).toBe(
      `Change the model of "Bo" to gpt-b on ${subscriptionName}`,
    );
  });

  it("#1649: a card for a move says who moves where and with which model, never the word default", () => {
    const known = { subscriptionName: "Claude Code\u00a0·\u00a0Work", program: "Claude Code" };
    const card = (model: string, more: object = {}) =>
      engineToolPrompt("set_bot_model", { bot: "Bo", subscription: "5f0c", model }, more);
    const moving = { ...known, moves: true };
    expect(card("default", moving)).toBe(
      'Move "Bo" to Claude Code\u00a0·\u00a0Work, with the model Claude Code picks',
    );
    expect(card("opus-b", moving)).toBe('Move "Bo" to Claude Code\u00a0·\u00a0Work, with opus-b');
    // Only the model changes: no move.
    expect(card("opus-b", known)).toBe(
      'Change the model of "Bo" to opus-b on Claude Code\u00a0·\u00a0Work',
    );
    expect(card("default", known)).toBe('Change the model of "Bo" to the model Claude Code picks');
    expect(card("default")).toBe('Change the model of "Bo" to the model its program picks');
    // Its name now, however the call names it.
    expect(card("opus-b", { ...moving, botName: "Kit" })).toMatch(/^Move "Kit" to /u);
    expect(card("default", { ...known, botName: "Kit" })).toMatch(
      /^Change the model of "Kit" to /u,
    );
  });

  it("#9350: a card for another model gives its name, and the subscription only where the bot isn't known to stay", () => {
    const input = { bot: "Bo", subscription: "codex", model: "gpt-b" };
    const known = { subscriptionName: "Codex", modelName: "GPT B" };
    const card = (more: object) => engineToolPrompt("set_bot_model", input, { ...known, ...more });
    expect(card({ moves: false })).toBe('Change the model of "Bo" to GPT B');
    expect(card({})).toBe('Change the model of "Bo" to GPT B on Codex');
    expect(card({ moves: true })).toBe('Move "Bo" to Codex, with GPT B');
  });

  it("#5153: a draft's card line names the account alone, never what the draft says or who it is to", () => {
    const input = {
      account: "desk@example.com",
      to: ["ferry@example.com"],
      cc: ["dock@example.com"],
      subject: "Berths for Monday",
      body: `The quay is free from nine. ${"word ".repeat(200)}`,
    };
    expect(engineToolPrompt("save_gmail_draft", input)).toBe("Save gmail draft: desk@example.com");
    expect(cardText("save_gmail_draft", input)).toBeUndefined();
  });

  it("#49: says that a list of T3 Code's threads without a project checks whether it is on", () => {
    expect(engineToolPrompt("list_t3_threads", {})).toBe("Check whether T3 Code is on");
    expect(engineToolPrompt("set_t3_code", { on: true })).toBe("Turn T3 Code on for your bots");
    expect(engineToolPrompt("set_t3_code", { on: false })).toBe("Turn T3 Code off for your bots");
    expect(engineToolPrompt("list_t3_threads", { project: "/work/site" })).toBe(
      'List the T3 Code threads in "/work/site"',
    );
  });

  it("#6674: a message to a bot says each thing that goes with it: its files, and how much of the chat", () => {
    const input = { bot: "Ada", message: "Look" };
    const words = (files: string[], chat?: "whole" | "part") =>
      engineToolPrompt("message_bot", { ...input, files }, { ...(chat && { chat }) });
    expect(words([])).toBe('Message "Ada": Look');
    expect(words([], "whole")).toBe('Message "Ada" with the conversation so far: Look');
    expect(words(["a.csv"], "whole")).toBe(
      'Message "Ada" with 1 file and the conversation so far: Look',
    );
    expect(words(["a.csv", "b.csv"], "part")).toBe(
      'Message "Ada" with 2 files and part of the conversation so far: Look',
    );
  });

  it("still says something with its fields missing, and is never the bare title", () => {
    expect(engineToolPrompt("message_bot", {})).toBe("Message a bot");
    expect(engineToolPrompt("message_bot", { bot: "  ", message: 4 })).toBe("Message a bot");
    expect(engineToolPrompt("make_bot", {})).toBe("Make a bot that asks before changes");
    expect(engineToolPrompt("schedule_check_in", {})).toBe("Schedule a routine");
    expect(engineToolPrompt("set_bot_model", {})).toBe("Change the model of it to a model");
    expect(engineToolPrompt("sign_in_agent", {})).toBe(
      "Open an agent's sign-in page on the bot's computer",
    );
    expect(engineToolPrompt("add_subscription", {})).toBe("Add a subscription");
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
      `Message "${"B".repeat(CARD_NAME_MAX_CHARS - 1)}…": ${"word ".repeat(CARD_WORDS_MAX_CHARS / 5 - 1)}word…`,
    );
    const broken = engineToolPrompt("make_bot", { name: "Sc\nout‮", job: "one\r\ntwo\u0007" });
    expect(broken).toBe('Make a bot named "Sc out" that asks before changes: one two');
    const longest = engineToolPrompt("schedule_check_in", {
      name: "n".repeat(500),
      text: "t".repeat(500),
      at: "a".repeat(500),
      new_task_each_time: true,
    });
    expect(longest).toBe(
      `Schedule a routine "${"n".repeat(CARD_NAME_MAX_CHARS - 1)}…", ` +
        `at ${"a".repeat(CARD_NAME_MAX_CHARS - 1)}…, a new task each time: ${"t".repeat(CARD_WORDS_MAX_CHARS)}…`,
    );
    // A name as long as the bound is said whole.
    const whole = "B".repeat(CARD_NAME_MAX_CHARS);
    expect(engineToolPrompt("message_bot", { bot: whole })).toBe(`Message "${whole}"`);
    // And so is every time a cron expression lists.
    const listed = Array.from({ length: 60 }, (_, minute) => minute).join(",");
    expect(engineToolPrompt("schedule_check_in", { text: "Look", cron: `${listed} 8 * * *` })).toBe(
      `Schedule a routine, on ${listed} 8 * * *: Look`,
    );
    const unbroken = engineToolPrompt("schedule_check_in", { text: "x".repeat(500), cron: "* *" });
    expect(unbroken).toBe(`Schedule a routine, on * *: ${"x".repeat(CARD_WORDS_MAX_CHARS)}…`);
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
  message_task: { task_id: "task-2", message: "Carry on with the notes." },
  read_task: { task_id: "task-2" },
  list_tasks: {},
  widget_guide: {},
  make_widget: { design: { name: "Next up" }, values: {} },
  update_widget: { widget: "widget-1", values: {} },
  list_apps: {},
  read_app: { app: "app-1" },
  read_app_records: { app: "app-1", collection: "sets" },
  change_app_records: { app: "app-1", ops: [{ op: "add", collection: "sets", values: {} }] },
  make_app: { name: "Workout tracker", jsx: "export default () => null" },
  revise_app: { app: "app-1", note: "Adds notes.", edits: [] },
  start_brief: {},
  publish_brief: { title: "Morning", needs_you: [], today: [], overnight: [] },
  propose_brief: { days: [1, 2, 3, 4, 5], time: "08:00", time_zone: "America/New_York" },
  list_bot_teams: {},
  connect_google: {},
  propose_bot_team: { name: "Garden", lead: "Pip", bots: [{ bot: "Pip", role: "Plans" }] },
  remember: { scope: "personal", text: "Starts an internship in June." },
  forget: { scope: "bot", item: "Prefers tea." },
  replace_memory: { scope: "bot", item: "Prefers tea.", text: "Prefers green tea." },
  check_bot: { bot: "Pip" },
  list_subscriptions: {},
  refresh_models: { subscription: "claude" },
  list_computers: {},
  check_for_update: {},
  connect_app: { app: "Slack" },
  list_devices: {},
  invite_someone: {},
  read_usage: {},
  read_app_settings: {},
  change_app_setting: { setting: "appearance", value: "dark" },
  check_app_update: {},
  open_voice_settings: { service: "openai" },
  // The engine puts its own card up, which says the computer's address.
  add_computer: { computer: "mini-2" },
  remove_computer: { computer: "c0123456789ab" },
  list_t3_threads: { project: "/work/site" },
  read_t3_thread: { thread: "thread-a" },
  set_t3_code: { on: true },
  set_job: { job: "Plans the garden." },
  set_instructions: { text: "Water the beds on Mondays." },
  set_asking: { on: true },
  remove_skill: { skill: "tide-table" },
  set_mac_access: { without_asking: false },
  set_mac_level: { level: "view_only" },
  list_routines: {},
  pause_routine: { routine_id: "routine-1" },
  remove_routine: { routine_id: "routine-1" },
  set_fast_mode: { on: false },
  set_run_limit: { runs_a_day: 10 },
  set_week_limit: { tokens: 2_000_000 },
};

/** Asking, with the engine's server given at launch; the events it raises. */
function asking(
  server: string | null = SERVER,
  ask = true,
  card?: EngineToolCard,
  asks?: EngineAsks,
) {
  const events: AgentEvent[] = [];
  const engine = server === null ? undefined : { name: server, card, asks };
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
    // Each in a turn of its own: a turn's second task of its own asks.
    for (const [tool, input] of Object.entries(KEPT_INPUTS)) {
      const options = { title: title(tool) };
      expect(await decided(stand, named(tool), input, options, `turn-${tool}`)).toBe("allowed");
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

  it("#4127: only a sign-in's card says that the owner alone may allow it", async () => {
    const agent = { agent: "codex" };
    expect(await decided(asking(), named("sign_in_agent"), agent)).toMatchObject({
      kind: "approval",
      ownerOnly: true,
    });
    const other = await decided(asking(), named("make_bot"), { name: "Scout" });
    expect(other).not.toHaveProperty("ownerOnly");
    // Nor another server's tool of the same name.
    const notes = await decided(asking(), named("sign_in_agent", "notes"), agent);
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

  it("#4168: when the engine asks about its own tools itself, runs each with no request, and asks about every other as before", async () => {
    const stand = asking(SERVER, true, undefined, ENGINE_ASKS);
    for (const [tool, input] of ASKING) {
      expect(await decided(stand, named(tool), input), tool).toBe("allowed");
    }
    for (let n = 1; n <= MAX_TASKS_A_TURN; n += 1) {
      expect(await decided(stand, named("start_task"), { message: "Tidy" })).toBe("allowed");
    }
    expect(stand.events).toEqual([]);
    // Another server's tool, of the same name or of a server named alike, and the program's own.
    const [, input] = ASKING[0]!;
    const alike = `${SERVER}__notes`;
    for (const tool of ["message_bot", "send"]) {
      expect(await decided(stand, named(tool, alike), input), tool).toMatchObject({
        kind: "approval",
      });
    }
    // One of the engine's that it didn't name.
    expect(await decided(stand, named("tidy_folder"), { folder: "out" })).toMatchObject({
      kind: "approval",
    });
    expect(await decided(stand, named("message_bot", "notes"), input)).toMatchObject({
      kind: "approval",
    });
    expect(await decided(stand, "Bash", { command: "rm notes.txt" })).toMatchObject({
      kind: "approval",
    });
  });

  it("#4168: a tool that isn't Clawtrate's own still asks", async () => {
    let own = true;
    const stand = asking(SERVER, true, undefined, { ...ENGINE_ASKS, own: () => own });
    const [tool, input] = ASKING[0]!;
    // By its name: no tool of Clawtrate's is called so.
    expect(await decided(stand, named("tidy_folder"), { folder: "out" })).toMatchObject({
      kind: "approval",
    });
    expect(await decided(stand, named(tool), input)).toBe("allowed");
    // By its server: of the same name on another, and, from the first call after it is known, on
    // one that has the engine's server's name, whatever the tool is called.
    expect(await decided(stand, named(tool, "notes"), input)).toMatchObject({ kind: "approval" });
    own = false;
    const same = [...ASKING, ...Object.entries(KEPT_INPUTS), ["computer", {}] as const];
    for (const [name, given] of same) {
      const asked = await decided(stand, named(name), given);
      expect(asked, name).toMatchObject({ kind: "approval" });
      // Its card is another server's, not one in Clawtrate's words.
      expect(asked, name).not.toMatchObject({ prompt: engineToolPrompt(name, given) });
    }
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
        prompt: `Start a new task of its own: Task ${n} of this turn.`,
      });
    }
    // The next turn counts from the start again.
    expect(await start(1, "turn-2")).toBe("allowed");
    expect(await start(2, "turn-2")).toMatchObject({
      prompt: "Start a new task of its own: Task 2 of this turn.",
    });
    const titled = { message: "Long work", title: "Weekly notes" };
    expect(await decided(stand, named("start_task"), titled, {}, "turn-2")).toMatchObject({
      prompt: "Start a new task of its own: Weekly notes",
    });
    // With full access every one runs, as before.
    const full = asking(SERVER, false);
    for (let n = 1; n <= MAX_TASKS_A_TURN; n += 1) {
      expect(await decided(full, named("start_task"), { message: "x" })).toBe("allowed");
    }
  });

  it("#4327: counts message_task with start_task, so only a turn's first of either runs with no card", async () => {
    const stand = asking();
    const send = { task_id: "t-1", message: "Water the beds." };
    const start = { message: "Plan the pots." };
    expect(await decided(stand, named("start_task"), start)).toBe("allowed");
    expect(await decided(stand, named("message_task"), send)).toMatchObject({
      kind: "approval",
      prompt: 'Send a message to its task "t-1": Water the beds.',
    });
    expect(await decided(stand, named("start_task"), start)).toMatchObject({
      prompt: "Start a new task of its own: Plan the pots.",
    });
    // A turn whose first is a message: that one runs with no card, and the start after it asks.
    expect(await decided(stand, named("message_task"), send, {}, "turn-2")).toBe("allowed");
    expect(await decided(stand, named("start_task"), start, {}, "turn-2")).toMatchObject({
      prompt: "Start a new task of its own: Plan the pots.",
    });
    // list_tasks never asks, and counts toward nothing.
    expect(await decided(stand, named("list_tasks"), {}, {}, "turn-3")).toBe("allowed");
    expect(await decided(stand, named("message_task"), send, {}, "turn-3")).toBe("allowed");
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
      // Each in turns of its own: a turn's second task of its own asks.
      expect(await use(named(tool), input, NONE, `turn-${tool}`)).toBe("allowed");
      // A rule of the person's that asks about the engine's server still puts up no card.
      const asked = { ...NONE, ask: [`mcp__${SERVER}`] };
      expect(await use(named(tool), input, asked, `turn-${tool}-2`)).toBe("allowed");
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
    engineAsks?: EngineAsks,
  ): Promise<RequestEvent[][]> {
    const folder = join(tempDir("codex-engine-tools-"), "bot");
    mkdirSync(folder);
    const play = playCodex(codexTurns(folder, turns, full));
    const session = await play.open({
      cwd: folder,
      permissionMode: full ? "full-access" : "ask",
      ...(toolServer ? { toolServer: TOOL_SERVER } : {}),
      ...(card === undefined ? {} : { engineToolCard: card }),
      ...(engineAsks && { engineAsks }),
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

  it("#4168: a card carries the whole message its words cut", async () => {
    const message = `${"Water the beds before the heat. ".repeat(8)}\nThen the pots.`;
    const to = { bot: "Ada", message };
    expect(await played(elicitation("message_bot", to), DECLINED)).toMatchObject([
      { kind: "approval", text: message },
    ]);
  });

  it("#4168: when the engine asks about its own tools itself, approves each with no request, and asks about another server's as before", async () => {
    const accepted = { action: "accept", content: {}, _meta: null };
    const [tool, input] = ASKING[0]!;
    const [shown] = await playedTurns(
      [
        [
          ...ASKING.map(([name, given]): Asked => [elicitation(name, given), accepted]),
          [elicitation("start_task", { message: "Tidy" }), accepted],
          [elicitation("start_task", { message: "Tidy" }), accepted],
          [elicitation(tool, input, "notes"), DECLINED],
          [elicitation(tool, input, "clawtrate_notes"), DECLINED],
          // One of the engine's that it didn't name.
          [elicitation("tidy_folder", { folder: "out" }), DECLINED],
        ],
      ],
      true,
      undefined,
      false,
      ENGINE_ASKS,
    );
    expect(shown).toMatchObject([
      { kind: "approval", prompt: `Allow the notes MCP server to run tool "${tool}"?` },
      { kind: "approval", prompt: `Allow the clawtrate_notes MCP server to run tool "${tool}"?` },
      { kind: "approval", prompt: "Tidy folder: out" },
    ]);
  });

  it("#4168: a tool that isn't Clawtrate's own still asks", async () => {
    const accepted = { action: "accept", content: {}, _meta: null };
    const [tool, input] = ASKING[0]!;
    const asks = async (own: boolean, requests: readonly Asked[]) =>
      (
        await playedTurns([requests], true, undefined, false, { ...ENGINE_ASKS, own: () => own })
      )[0]!.map((request) => request.prompt);
    // By its name: no tool of Clawtrate's is called so.
    expect(
      await asks(true, [
        [elicitation("tidy_folder", { folder: "out" }), DECLINED],
        [elicitation(tool, input), accepted],
        // By its server: of the same name on another.
        [elicitation(tool, input, "notes"), DECLINED],
      ]),
    ).toEqual(["Tidy folder: out", `Allow the notes MCP server to run tool "${tool}"?`]);
    // And on one that has the engine's server's name, whatever the tool is called.
    const same = [tool, "ask_question", "start_task", "computer"];
    expect(
      await asks(
        false,
        same.map((name): Asked => [elicitation(name, input), DECLINED]),
      ),
    ).toEqual(same.map((name) => `Allow the clawtrate MCP server to run tool "${name}"?`));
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

  it("#4127: only a sign-in's card says that the owner alone may allow it", async () => {
    const signIn = (server?: string) => elicitation("sign_in_agent", { agent: "codex" }, server);
    const turn: Asked[] = [
      [signIn(), DECLINED],
      [signIn("notes"), DECLINED],
    ];
    const [shown] = await playedTurns([turn], true);
    expect(shown).toHaveLength(2);
    expect(shown![0]).toMatchObject({
      prompt: "Open an agent's sign-in page on the bot's computer",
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
      [2, 3, 4, 5].map((n) => `Start a new task of its own: Task ${n} of this turn.`),
    );
    // The next turn counts from the start again.
    expect(second!.map((request) => request.prompt)).toEqual([
      "Start a new task of its own: Task 2 of this turn.",
    ]);
  });

  it("#4327: counts message_task with start_task, so only a turn's first of either runs with no card", async () => {
    const accepted = { action: "accept", content: {}, _meta: null };
    const send = elicitation("message_task", { task_id: "t-1", message: "Water the beds." });
    const start = elicitation("start_task", { message: "Plan the pots." });
    const list = elicitation("list_tasks", {});
    const [first, second] = await playedTurns([
      [
        [list, accepted],
        [start, accepted],
        [send, DECLINED],
      ],
      [
        [send, accepted],
        [start, DECLINED],
      ],
    ]);
    expect(first!.map((request) => request.prompt)).toEqual([
      'Send a message to its task "t-1": Water the beds.',
    ]);
    expect(second!.map((request) => request.prompt)).toEqual([
      "Start a new task of its own: Plan the pots.",
    ]);
  });

  it("with full access counts nothing: Codex asks for none, and one asked is shown in the same words", async () => {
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
      "Start a new task of its own: Tidy",
      "Start a new task of its own: Tidy",
    ]);
  });

  it("is started so every approval of a tool call names its server, only when asking", () => {
    const plain = { cwd: "/w", instructions: "", env: {} };
    const input = { ...plain, toolServer: TOOL_SERVER };
    const codex = { path: "codex" };
    const flag = "features.tool_call_mcp_elicitation=true";
    expect(codexLaunch({ ...input, permissionMode: "ask" }, codex).args).toContain(flag);
    expect(codexLaunch({ ...input, permissionMode: "full-access" }, codex).args).not.toContain(
      flag,
    );
    expect(codexLaunch({ ...plain, permissionMode: "ask" }, codex).args).not.toContain(flag);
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
    // A line break the words fold into a space is kept. A message to a task goes without the spaces
    // at its ends, so its card shows none.
    expect(cardText("message_task", { task_id: "t", message: " Hi\nthere " })).toEqual({
      text: "Hi\nthere",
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

  it("#6522: is a message to another bot exactly as it is sent, with its first line's indentation", () => {
    for (const message of ["    run: build\n    then: test\n", "    Hi", "Hi\n"])
      expect(cardText("message_bot", { bot: "Ada", message })).toEqual({ text: message });
    expect(cardText("message_bot", { bot: "Ada", message: " \n " })).toBeUndefined();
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

it("#4187: a card for the bot's own notes says what is saved, forgotten or changed, in full", () => {
  const [item, text] = ["Lunch is at noon", "Lunch is at one,\nin the harbour"];
  expect(engineToolPrompt("remember", { scope: "task", text: item })).toBe(`Save a note: ${item}`);
  expect(engineToolPrompt("forget", { scope: "task", item })).toBe(`Forget a note: ${item}`);
  const change = { scope: "task", item, text };
  expect(engineToolPrompt("replace_memory", change)).toBe(
    "Change a note to: Lunch is at one, in the harbour",
  );
  expect(cardText("replace_memory", change)).toEqual({ text: `${item}\n\n${text}` });
});
