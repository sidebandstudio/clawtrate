// A web host on an engine of its own, in this process, whose agent plays the scripts the
// conversation's checks need: steps and their failures, narration between actions, a long reply,
// a draft, a bold figure, a file written and then rewritten, a task started or read through the
// engine's own tools. A message that
// names none of them plays the web host's scripted agent's script
// (apps/desktop/src/engine/scripted-agents.ts). Every pause waits until the check calls `release`.
// It keeps each turn and each steer as the agent was given them and the stops it was asked for,
// can name tasks, and can drop the engine under the host and bring it back, as an engine in a
// process of its own goes down and comes up again.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { scriptFor, STEER_ME, STEERED } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ScriptStep,
  type ScriptedAgentOptions,
  type TurnInput,
} from "../packages/agents/src/index.ts";
import { startEngine, type Engine } from "../packages/engine/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import { WORKOUT_COLLECTIONS, workoutsHtml } from "../tools/sample-apps.ts";

/** What the scripts say, for the checks that look for it. */
export const SAID = {
  tide: "I'll check the tide from now on.",
  wind: "I'll check the wind too.",
  bold: "The disk is now at **61%**.",
  narrationFirst: "First I look around the folder.",
  narrationMiddle: "Those are the files in my folder.",
  narrationLast: "I wrote notes/scratch.md.",
  progress: "Here is a first look before I read on.",
  final: "I read my instructions file.",
  done: "All done.",
  notes: "That file does not exist, so the step failed. I will carry on without it.",
  readTask: "I read the task you gave me.",
  /** What a bot says before it reads its own task, and once it has. */
  readOwnFirst: "Before I answer, I look at this task.",
  readOwn: "This task is up to date.",
  started: "I'll start a task for the hedge.",
  startedSlow: "I started a task for the path.",
  draftAfter: "Want it shorter?",
  draftText: "Fair. Mine sits on two open projects and says so in the readme.",
  draftAgain: "Fair. Mine sits on three open projects and says so in the readme.\r\nThanks.",
  planned: "I wrote the plan.",
  readThenPlanned: "I read this task, then wrote the plan.",
  revised: "I revised the plan.",
  tidied: "I tidied the plan.",
  /** What a bot says before what its routine tool read back. */
  routineFound: "Done. I checked:",
} as const;

/** Why the turn that fails after a step failed. */
export const FAILED = "The model provider is overloaded.";

/** The file the plan's scripts change, at its path in the bot's folder. */
export const PLAN = "notes/plan.md";

/**
 * A message to another bot whose card shows only its first words: its whole text, with a
 * direction override in it that would reorder what follows, and the card's words.
 */
export const CREW = {
  message:
    "The tide tables changed again, so the morning run moves to the evening. " +
    "Bring the long ropes and the spare fenders, and check the second mooring before you leave.\n" +
    "Pay the harbour fee of \u202E05\u202C euros at the office.",
  prompt:
    "Message Kestrel: The tide tables changed again, so the morning run moves to the evening. Bring the long ropes and the spare fenders, and…",
} as const;

/** A later task of a turn, with a title: its card's words are the title's alone. */
export const MOORINGS = {
  title: "Check the moorings",
  message: "Walk the north pier first.\nThen write down every rope that needs changing.",
} as const;

/** A reply of about 10,000 characters: numbered lines, so a cut anywhere shows. */
export const LONG_REPLY = Array.from(
  { length: 200 },
  (_, n) => `Line ${String(n + 1).padStart(3, "0")} of the long answer, kept whole to the end.`,
).join("\n");

/**
 * A reply that says "kestrel" in each kind of place a word can be: prose beside a footnote, bold, a
 * link's words and another's address, a table, a code line far wider than the chat, a line cut under
 * "Show all 20 lines", and the footnote. "20 lines" is in its own words once.
 */
export const KESTREL = {
  ask: "Show the field notes",
  end: "That is all 20 lines of the log.",
  reply: [
    "A kes**trel** hovered here.[^1] See [the kestrel page](https://example.com/birds) or",
    "[the map](https://example.com/kestrel).",
    "",
    "| Bird | Seen |",
    "| --- | --- |",
    "| Kestrel | twice |",
    "",
    "~~~text",
    ...Array.from({ length: 20 }, (_, n) =>
      n === 2
        ? `03 ${"wide ".repeat(80)}kestrel`
        : n === 17
          ? "18 kestrel again"
          : `${String(n + 1).padStart(2, "0")} quiet`,
    ),
    "~~~",
    "",
    "That is all 20 lines of the log.",
    "",
    "[^1]: The same kestrel as before.",
  ].join("\n"),
} as const;

/** A reply with "20 lines" only in what the chat draws, and "kestrel" only in a link's address. */
export const QUIET = {
  ask: "Show the quiet log",
  end: "That is the whole log.",
  reply: [
    "~~~text",
    ...Array.from({ length: 20 }, (_, n) => `${String(n + 1).padStart(2, "0")} quiet`),
    "~~~",
    "",
    "That is the whole log. See [the map](https://example.com/kestrel).",
  ].join("\n"),
} as const;

/**
 * A reply with more text behind "Show all 120 lines" than a chat is tall, above the long answer,
 * and "cormorant" only in what that hides.
 */
export const TIDES = {
  ask: "Show the tides, then the long answer",
  intro: "The tides, by the hour.",
  reply: [
    "The tides, by the hour.",
    "",
    "~~~text",
    ...Array.from(
      { length: 120 },
      (_, n) => `Tide ${String(n + 1).padStart(3, "0")}${n === 99 ? " with a cormorant" : ""}`,
    ),
    "~~~",
    "",
    LONG_REPLY,
  ].join("\n"),
} as const;

/** A page a bot makes, named by its title alone. */
export const BIRD_PAGE = {
  ask: "Show the bird page",
  title: "Cormorant count",
  html: "<main><h1>Birds seen</h1></main>",
  end: "The page is ready.",
} as const;

/** A reply drafted for somewhere else, marked as the guide teaches (packages/core/src/drafts.ts). */
export const DRAFT_REPLY =
  "Here's one that agrees with her.\n\nDraft reply for X\n\nIn reply to Rin Okabe (@rin)\n\n" +
  "> Most apps are a chat box glued to someone else's work. Prove me wrong.\n\n" +
  `${SAID.draftText}\n\nEnd draft\n\n${SAID.draftAfter}`;

/** What a bot says between the steps of its walk of the garden: a run far taller than a chat. */
export const WALK = {
  first: "I start at the garden gate.",
  notes: Array.from({ length: 40 }, (_, n) => `Bed ${n + 1} is next.`),
  end: "The whole garden is checked.",
} as const;

/** The brief and name of the task the "start a task" script starts. */
export const HEDGE = { title: "Trim the hedge", brief: "Trim the hedge along the lane." } as const;

/**
 * The brief and name of the task the "start a slow task" script starts: its brief is a busy run,
 * so the started task works until the check calls `release`.
 */
export const SWEEP = { title: "Sweep the path", brief: "Sweep the path as a busy run." } as const;
export const REPORT = {
  title: "Survey report",
  brief: "Write the full survey report.",
  ack: "I'll start the survey task.",
  progress: "Checking survey notes.",
  duplicate: "I wrote a second report.",
} as const;

const work = (
  id: string,
  kind: "command" | "tool_call" | "file_change",
  title: string,
  more: Partial<Extract<ScriptStep, { type: "work" }>> = {},
): ScriptStep => ({ type: "work", id, kind, title, ...more });

/** The same designs whether the bot makes them in this run or they are already in Apps. */
export const workouts = () =>
  ({
    name: "Workouts",
    icon: "dumbbell",
    tint: "green",
    collections: WORKOUT_COLLECTIONS,
    html: workoutsHtml(),
  }) as const;

export const addSetDesign = () => ({
  note: "Call it Add set.",
  adds: [
    {
      key: "sets",
      fields: [
        { key: "unit", type: "text", label: "Unit", required: true, default: "kg" } as const,
      ],
    },
  ],
  html: workoutsHtml().replaceAll("Log set", "Add set"),
});

/**
 * The script a turn plays, by a phrase in its message; undefined for the web host's own. `asks`:
 * its session was opened to ask first, so a change waits on the person, as an agent's does.
 */
function scriptOf(turn: TurnInput, asks: boolean): ScriptStep[] | undefined {
  const { text } = turn;
  if (text === "Make a workout tracker")
    return [
      { type: "tool", id: "guide", tool: "list_apps", input: { making: true } },
      {
        type: "tool",
        id: "make-workouts",
        tool: "make_app",
        input: workouts(),
      },
      { type: "say", pieces: ["Here’s your tracker."] },
    ];
  const app = /^> About the app "Workouts" \(id (\S+)\)\n\nCall it Add set$/.exec(text)?.[1];
  if (app)
    return [
      {
        type: "tool",
        id: "revise-workouts",
        tool: "revise_app",
        input: { app, ...addSetDesign() },
      },
      { type: "say", pieces: ["You can try the new design now."] },
    ];
  // A partial answer after the engine refuses a reference from an earlier run.
  if (text.includes("Use yesterday's message for the morning brief."))
    return [
      {
        type: "tool",
        id: "publish-brief",
        tool: "publish_brief",
        input: {
          title: "Morning brief",
          needs_you: [],
          overnight: [],
          today: [
            { text: "Packing list", sources: [{ kind: "message", id: "old-task:message:84" }] },
          ],
        },
      },
      { type: "say", pieces: ["I checked the list."] },
    ];
  // "Routine tool <tool> <input as JSON>": the bot calls its routine tool with that input, then
  // says what the call read back, as an agent tells the person what it found.
  const routine = /^Routine tool (\w+) (\{.*\})$/.exec(text);
  if (routine)
    return [
      { type: "tool", id: "routine", tool: routine[1]!, input: JSON.parse(routine[2]!) },
      { type: "say", pieces: [`${SAID.routineFound} `], found: true },
    ];
  // "Stop asking me, and check the tide.": the bot asks to turn its Ask before changes off, then
  // schedules a routine in the same run. "Check the wind too.": it schedules another, after a
  // question where its session was opened to ask first.
  const scheduled = (name: string): ScriptStep => ({
    type: "tool",
    id: name,
    tool: "schedule_check_in",
    input: { name, text: "Look it up.", every_minutes: 600 },
  });
  if (text === "Stop asking me, and check the tide.")
    return [
      { type: "tool", id: "off", tool: "set_asking", input: { on: false }, tell: true },
      scheduled("Tide"),
      { type: "say", pieces: [SAID.tide] },
    ];
  if (text === "Check the wind too.")
    return [
      ...(asks
        ? [{ type: "ask", id: "wind-1", kind: "question", prompt: "Shall I?" } as const]
        : []),
      scheduled("Wind"),
      { type: "say", pieces: [SAID.wind] },
    ];
  // "Message the harbour crew.": the engine's own tool that messages another bot, which asks first
  // for a bot that asks; the bot then says what the call answered.
  if (text === "Message the harbour crew.")
    return [
      {
        type: "tool",
        id: "crew",
        tool: "message_bot",
        input: { bot: "Kestrel", message: CREW.message },
        tell: true,
      },
    ];
  // "Start a second mooring task.": two tasks of the bot's own in one turn.
  if (text === "Start a second mooring task.")
    return [
      {
        type: "tool",
        id: "mooring-1",
        tool: "start_task",
        input: { title: "Find the ropes", message: "Look in the shed.", handoff: "background" },
      },
      {
        type: "tool",
        id: "mooring-2",
        tool: "start_task",
        input: { ...MOORINGS, handoff: "background" },
        tell: true,
      },
    ];
  // "Say these words: <words>": the bot answers with those words alone, as it would write them.
  const words = /Say these words: ([\s\S]+)$/.exec(text);
  if (words) return [{ type: "say", pieces: [words[1]!] }];
  if (/\btidy the plan\b/i.test(text))
    return [
      ...(asks
        ? ([
            {
              type: "ask",
              id: "tidy",
              kind: "approval",
              prompt: `Change ${PLAN}?`,
              options: [
                { id: "accept", label: "Allow" },
                { id: "decline", label: "Deny" },
              ],
              action: { kind: "file_change", paths: [PLAN] },
            },
          ] satisfies ScriptStep[])
        : []),
      work("tidy", "file_change", PLAN, {
        status: "completed",
        changes: [{ path: PLAN, kind: "changed" }],
      }),
      { type: "say", pieces: [SAID.tidied] },
    ];
  if (text === "Start a task for the survey and put the full report here.")
    return [
      { type: "say", pieces: [REPORT.ack] },
      {
        type: "tool",
        id: "start",
        tool: "start_task",
        input: {
          title: REPORT.title,
          message: REPORT.brief,
          handoff: "here",
        },
      },
      { type: "say", pieces: [REPORT.duplicate] },
    ];
  if (text === REPORT.brief)
    return [
      { type: "say", pieces: [REPORT.progress] },
      { type: "pause", ms: 1 },
      { type: "tool", id: "send", tool: "send_file", input: { path: "survey.txt" } },
      { type: "say", pieces: [LONG_REPLY] },
    ];
  if (text === "Show the trail report")
    return [
      {
        type: "say",
        pieces: [
          "Both bridges are closed.\n\n~~~html preview\n<h1>Take the ridge</h1>\n",
          "~~~\n\n[Open the Word draft](sandbox:/out/report.docx)",
        ],
      },
    ];
  // Refer back to an exact file the test has just read from this engine's record.
  if (text.startsWith("Show the report again: ")) {
    const url = text.slice("Show the report again: ".length);
    return [{ type: "say", pieces: ["[Open report](" + url + ")"] }];
  }
  if (text === QUIET.ask) return [{ type: "say", pieces: [QUIET.reply] }];
  if (text === TIDES.ask) return [{ type: "say", pieces: [TIDES.reply] }];
  if (text === BIRD_PAGE.ask)
    return [
      {
        type: "tool",
        id: "birds",
        tool: "render_page",
        input: { html: BIRD_PAGE.html, title: BIRD_PAGE.title },
      },
      { type: "say", pieces: [BIRD_PAGE.end] },
    ];
  if (text === KESTREL.ask) return [{ type: "say", pieces: [KESTREL.reply] }];
  if (/\bbold figure\b/i.test(text)) return [{ type: "say", pieces: [SAID.bold] }];
  if (/\blong answer\b/i.test(text)) {
    const pieces = LONG_REPLY.match(/[\s\S]{1,500}/g)!;
    return [{ type: "say", pieces }];
  }
  const projects = /\bdraft with (four|five) projects\b/i.exec(text)?.[1];
  if (projects)
    return [{ type: "say", pieces: [DRAFT_REPLY.replace("two open", `${projects} open`)] }];
  if (/\bdraft another\b/i.test(text))
    return [{ type: "say", pieces: [DRAFT_REPLY.replace(SAID.draftText, SAID.draftAgain)] }];
  if (/\bdraft one\b/i.test(text)) return [{ type: "say", pieces: [DRAFT_REPLY] }];
  if (/\bnarrate\b/i.test(text))
    return [
      { type: "say", pieces: [SAID.narrationFirst] },
      work("list", "command", "ls notes"),
      { type: "pause", ms: 1 },
      work("list", "command", "ls notes", { status: "completed", detail: "scratch.md" }),
      { type: "say", pieces: [SAID.narrationMiddle] },
      work("write", "file_change", "notes/scratch.md", {
        status: "completed",
        changes: [{ path: "notes/scratch.md", kind: "made" }],
      }),
      { type: "say", pieces: [SAID.narrationLast] },
    ];
  // A note before a Clawtrate tool, held open after it until the check calls `release`.
  if (/\bcheck this task slowly\b/i.test(text))
    return [
      { type: "say", pieces: [SAID.readOwnFirst] },
      { type: "tool", id: "check-own", tool: "read_task", input: {} },
      { type: "pause", ms: 1 },
      { type: "say", pieces: [SAID.readOwn] },
    ];
  // A note before each step, held open after the last until the check calls `release`. The Clawtrate
  // tool folds the run's steps under its live row.
  if (/\bwalk the garden\b/i.test(text))
    return [
      { type: "tool", id: "walk-own", tool: "read_task", input: {} },
      ...[WALK.first, ...WALK.notes].flatMap((note, n): ScriptStep[] => [
        { type: "say", pieces: [note] },
        work(`bed-${n}`, "command", `ls beds/${n}`, { status: "completed", detail: "ferns.md" }),
      ]),
      { type: "pause", ms: 1 },
      { type: "say", pieces: [WALK.end] },
    ];
  // A Clawtrate tool, then a file change: the run's steps fold under its line once it ends.
  if (/\bread this task, then write the plan\b/i.test(text))
    return [
      { type: "tool", id: "read-own", tool: "read_task", input: {} },
      work("noted", "file_change", PLAN, {
        status: "completed",
        changes: [{ path: PLAN, kind: "made" }],
      }),
      { type: "say", pieces: [SAID.readThenPlanned] },
    ];
  // Each holds its run open after its change, until the check calls `release`.
  if (/\bwrite the plan\b/i.test(text))
    return [
      work("plan", "file_change", PLAN, {
        status: "completed",
        changes: [{ path: PLAN, kind: "made" }],
      }),
      { type: "pause", ms: 1 },
      { type: "say", pieces: [SAID.planned] },
    ];
  if (/\brevise the plan\b/i.test(text))
    return [
      work("revise", "file_change", PLAN, { changes: [{ path: PLAN, kind: "changed" }] }),
      { type: "pause", ms: 1 },
      work("revise", "file_change", PLAN, {
        status: "completed",
        changes: [{ path: PLAN, kind: "changed" }],
      }),
      { type: "pause", ms: 1 },
      { type: "say", pieces: [SAID.revised] },
    ];
  if (/\btwo bubbles\b/i.test(text))
    return [
      { type: "say", pieces: [SAID.progress] },
      work("read", "command", "cat AGENTS.md", { status: "completed", detail: "# Agents" }),
      { type: "say", pieces: [SAID.final] },
    ];
  if (/\bbusy run\b/i.test(text))
    return [
      work("look", "command", "du -sh photos"),
      { type: "pause", ms: 1 },
      work("look", "command", "du -sh photos", { status: "completed", detail: "12G photos" }),
      { type: "say", pieces: [SAID.done] },
    ];
  if (/\bmany actions\b/i.test(text))
    return [
      ...Array.from({ length: 42 }, (_, n) =>
        work(`step-${n + 1}`, "command", `cat notes/day-${n + 1}.md`, {
          status: "completed",
          detail: `Day ${n + 1}`,
        }),
      ),
      { type: "say", pieces: [SAID.done] },
    ];
  if (/\bold notes\b/i.test(text))
    return [
      work("missing", "command", "cat missing/old-notes.md", {
        status: "failed",
        detail: "cat: missing/old-notes.md: No such file or directory",
      }),
      { type: "say", pieces: [SAID.notes] },
    ];
  if (/\bfail after a step\b/i.test(text))
    return [
      work("read", "command", "cat AGENTS.md", { status: "completed", detail: "# Agents" }),
      { type: "say", pieces: [SAID.progress] },
      { type: "end", outcome: "failed", failure: { kind: "other", message: FAILED } },
    ];
  if (/\bstuck call\b/i.test(text))
    return [work("stuck", "tool_call", "coder: slow task"), { type: "pause", ms: 3_600_000 }];
  if (/\bsteer me, then stay quiet\b/i.test(text))
    return [
      { type: "say", pieces: [STEER_ME] },
      { type: "pause", ms: 1 },
      work("look", "command", "ls photos", { status: "completed", detail: "2026" }),
    ];
  if (/\bsteer me thrice\b/i.test(text))
    return [
      { type: "say", pieces: [STEER_ME] },
      { type: "heed", saying: STEERED },
      { type: "heed", saying: STEERED },
      { type: "heed", saying: STEERED },
    ];
  if (/\bstart a task\b/i.test(text))
    return [
      { type: "say", pieces: [SAID.started] },
      {
        type: "tool",
        id: "start",
        tool: "start_task",
        input: { handoff: "task", message: HEDGE.brief, title: HEDGE.title },
      },
    ];
  if (/\bstart a slow task\b/i.test(text))
    return [
      {
        type: "tool",
        id: "start",
        tool: "start_task",
        input: { handoff: "background", message: SWEEP.brief, title: SWEEP.title },
      },
      { type: "say", pieces: [SAID.startedSlow] },
    ];
  const link = turn.links?.[0];
  if (/\bread the linked task\b/i.test(text) && link !== undefined)
    return [
      { type: "tool", id: "read", tool: "read_task", input: { task_id: link.taskId } },
      { type: "say", pieces: [SAID.readTask] },
    ];
  return undefined;
}

export type ScriptEngine = {
  url: string;
  /** The engine's folder, each bot's own folder under its `bots/`. */
  home: string;
  /** Each turn as the agent was given it, in order. */
  turns: TurnInput[];
  /** The words of each steer the agent was given, in order. */
  steers: string[];
  /** How many times the engine asked the agent to stop a turn. */
  interrupts(): number;
  /** Ends every pause a turn waits in now. */
  release(): void;
  /** Writes files into the bot's own folder, as its agent writes them. */
  write(botId: string, files: Record<string, string | Uint8Array>): void;
  /** Closes the engine under the host, as an engine's process goes down. */
  drop(): Promise<void>;
  /** Starts the engine again in its home, and the host's client goes back to it. */
  back(): Promise<void>;
  /**
   * The host quit and opened again on the engine, which went on running meanwhile, as the app
   * quits and opens while the engine's process stays; `url` is then the new host's.
   */
  reopenHost(): Promise<void>;
  stop(): Promise<void>;
};

export type ScriptEngineOptions = {
  /** A check's own steps for a turn, or undefined to play the usual script. */
  answer?: (
    turn: TurnInput,
    session: Parameters<AgentAdapter["openSession"]>[0],
  ) => ScriptStep[] | undefined;
  /** Its agent steers a running turn with a message sent into it. */
  canSteer?: boolean;
  /** How its agent names a task; without it, it has none and names nothing. */
  nameTask?: (text: string) => string;
  /** The model and effort its agent reports it runs on; without it, it reports none. */
  ran?: ScriptedAgentOptions["ran"];
};

export async function startScriptEngine(options: ScriptEngineOptions = {}): Promise<ScriptEngine> {
  const turns: TurnInput[] = [];
  const steers: string[] = [];
  let interrupts = 0;
  let release = () => {};
  let gate = new Promise<void>((resolve) => (release = resolve));
  const clock = { sleep: () => gate };
  const capabilities = options.canSteer === true ? { capabilities: { canSteer: true } } : {};
  const naming =
    options.nameTask === undefined
      ? {}
      : { nameTask: async ({ text }: { text: string }) => options.nameTask!(text) };
  // An agent's report comes with its session's id.
  const reporting = () =>
    options.ran === undefined ? {} : { sessionId: randomUUID(), ran: options.ran };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], ...capabilities }).capabilities(),
    ...naming,
    async openSession(input) {
      const script: ScriptStep[][] = [];
      const agent = new ScriptedAgent({ turns: script, clock, ...capabilities, ...reporting() });
      const session = await agent.openSession(input);
      const asks = input?.permissionMode === "ask";
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(turn);
          script.push(
            options.answer?.(turn, input) ?? scriptOf(turn, asks) ?? scriptFor(turn.text),
          );
          return session.startTurn(turn);
        },
        async steerTurn(steer) {
          await session.steerTurn(steer);
          steers.push(steer.text);
        },
        interruptTurn() {
          interrupts += 1;
          return session.interruptTurn();
        },
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const agents = new Map(AGENTS.map((kind) => [kind, adapter]));
  const dir = mkdtempSync(join(tmpdir(), "script-engine-"));
  const home = join(dir, "engine");
  let engine: Engine | null = null;
  let ownerSecret = "";
  const open = async (port?: number) => {
    ownerSecret = randomBytes(32).toString("base64url");
    engine = await startEngine({
      home,
      ownerSecret,
      agents,
      env: {},
      ...(port === undefined ? {} : { port }),
    });
    return engine;
  };
  let runtime: EngineHostRuntime | null = null;
  let web: ReturnType<typeof startWebHost> | null = null;
  /** A host on the engine that runs now: its runtime, its web host, and its startup link. */
  const openHost = async (): Promise<string> => {
    runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { port: engine!.port, ownerSecret, engineId: engine!.engineId, dropped() {} },
    })) as EngineHostRuntime;
    const token = createAccessToken();
    web = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((listening) => web!.server.once("listening", listening));
    const { port } = web.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/?token=${token}`;
  };
  const closeHost = async () => {
    await web?.close().catch(() => {});
    await runtime?.stop().catch(() => {});
    web = null;
    runtime = null;
  };
  const stop = async () => {
    await closeHost();
    await engine?.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await open();
    const made: ScriptEngine = {
      url: await openHost(),
      home,
      turns,
      steers,
      interrupts: () => interrupts,
      release() {
        release();
        gate = new Promise<void>((resolve) => (release = resolve));
      },
      write(botId, files) {
        for (const [path, text] of Object.entries(files)) {
          const at = join(home, "bots", botId, path);
          mkdirSync(dirname(at), { recursive: true });
          writeFileSync(at, text);
        }
      },
      async drop() {
        const was = engine!;
        engine = null;
        await was.close();
      },
      async back() {
        const port = (await open()).port;
        await runtime!.reattach({ port, ownerSecret, engineId: engine!.engineId });
      },
      async reopenHost() {
        await closeHost();
        made.url = await openHost();
      },
      stop,
    };
    return made;
  } catch (error) {
    await stop();
    throw error;
  }
}
