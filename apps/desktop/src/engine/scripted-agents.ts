// Scripted agents, so no agent program runs: the only ones the web host's engine mode has, and the
// desktop's engine for any launch that isn't a person's own (`engineAgents`). Each turn plays the
// script its message picks, so the end-to-end specs choose what the bot does by what they send.

import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, writeSync } from "node:fs";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ScriptStep,
  type TurnInput,
} from "@clawtrate/agents";
import { WORKOUT_COLLECTIONS, workoutsHtml } from "../../../../tools/sample-apps.ts";
import { AGENTS } from "@clawtrate/engine/wire";

/** Long enough that only Stop ends the turn. */
const WAIT_MS = 10 * 60_000;
/** What the bot says once it has handed its files over. */
export const HANDED_OVER = "That's everything I made.";
/** What a bot handing a document over in two goes asks between them. */
export const SEND_THE_REST = "Shall I send the other format?";
/** What a bot that waits for a steer says first. */
export const STEER_ME = "Steer me when you like.";
/** What a bot says of a steer it took, ahead of the steer's words. */
export const STEERED = "Steered: ";
/** What a bot says once its call of `publish_brief` has ended, however it ended. */
export const BRIEF_TRIED = "I tried to publish a brief.";
/** The title of the brief a brief routine's run publishes when asked for this morning's brief. */
export const BRIEF_TITLE = "Garden brief";
/** The title of the brief a bot writes when the person asks it for one in an ordinary turn. */
export const ASKED_BRIEF_TITLE = "Your brief";
/** The overnight row of a brief written from its sources, which cites the first reply it is handed. */
export const BRIEF_ROW = "The beds were watered overnight, and the shed door was left open.";
/** What a bot says once it has saved something about the person. */
export const REMEMBERED = "I'll remember that.";
/** What a bot says once a call it was asked to make has ended, blocked or not. */
export const USED = "I tried.";
/**
 * The tools each scripted session says it has, as an agent's program names them: its own, and two
 * made-up tool servers', for a bot's rules to name.
 */
export const SCRIPTED_TOOLS = [
  "Bash",
  "Edit",
  "Read",
  "WebFetch",
  "Write",
  "mcp__course__read_page",
  "mcp__course__submit_assignment",
  "mcp__mail__read_inbox",
  "mcp__mail__send",
];

/** What a bot says when asked which row: an answer about the rows of a table asked about. */
export const ROW_ANSWER = "Row 4 is the cheese, the dearest item.";

/** What a bot says once it has forgotten something about the person. */
export const FORGOTTEN = "I've let that go.";
/** What a bot says once a call of `replace_memory` has ended, whatever it changed. */
export const CORRECTED = "I've noted the correction.";
/** The needs-you row of a brief written from the questions waiting, which lets the person answer the first. */
export const BRIEF_QUESTION_ROW = "A bot asks which bed to water.";
/** The words a brief routine's run fails with when its source can't be read. */
export const SOURCE_FAILED = "The brief's source couldn't be read.";
/** What a person asks a bot for to have it propose a brief on a schedule, and then a new time. */
export const PROPOSE_ASK = "Brief me every weekday at 8";
export const PROPOSE_AGAIN = "Make my brief 8:30";
/** What a person asks a bot for to have it propose the bot team Homes, `lead` leading `other`. */
export const teamAsk = (lead: string, other: string): string =>
  `Set up a bot team to find a flat, with ${lead} and ${other}`;
/** What the bot says once it has proposed it. */
export const TEAM_PROPOSED = "Have a look before you save it.";
/** The title of the brief a brief routine's run writes when asked for my brief. */
export const MY_BRIEF_TITLE = "Morning brief";
/** What a steered bot that narrates says after each of its two commands. */
export const NARRATED = { middle: "Those are the notes.", last: "The oldest is from March." };

/** The engine's tool and its input for a message that asks the bot to change its own setting. */
function ownSetting(text: string): { tool: string; input: Record<string, unknown> } | undefined {
  const job = /^set your job: (.+)$/is.exec(text)?.[1];
  if (job !== undefined) return { tool: "set_job", input: { job } };
  const instructions = /^set your instructions: (.+)$/is.exec(text)?.[1];
  if (instructions !== undefined)
    return { tool: "set_instructions", input: { text: instructions } };
  const asking = /^ask before changes (on|off)$/i.exec(text)?.[1]?.toLowerCase();
  if (asking !== undefined) return { tool: "set_asking", input: { on: asking === "on" } };
  return undefined;
}

/**
 * The script a turn plays, by a word in its message; with what the turn is told beside it, for a
 * brief routine's run, the list of what it may read.
 */
export function scriptFor(text: string, context = ""): ScriptStep[] {
  // "set your job: <words>", "set your instructions: <words>", "ask before changes on" or "… off":
  // one call of the engine's tool for that setting of the bot's own; the bot then says what the
  // call read back.
  const own = ownSetting(text);
  if (own) return [{ type: "tool", id: "setting", ...own, tell: true }];
  // "use mcp__mail__send", or "use Write plan.md": one call of that tool, which the bot's rules may
  // block, with the path as the file it writes; then a line.
  const used = /^use (\S+)(?: (\S+))?$/i.exec(text);
  if (used)
    return [
      {
        type: "use",
        id: "use-1",
        tool: used[1]!,
        input: used[2] === undefined ? {} : { file_path: used[2], content: "" },
      },
      { type: "say", pieces: [USED] },
    ];
  // "remember about me: <words>": the words saved to the person's profile with the engine's
  // `remember`, then a line.
  const aboutMe = /^remember about me: (.+)$/i.exec(text)?.[1];
  if (aboutMe)
    return [
      {
        type: "tool",
        id: "remember",
        tool: "remember",
        input: { scope: "personal", text: aboutMe },
      },
      { type: "say", pieces: [REMEMBERED] },
    ];
  // "forget about me: <words>": the words moved from the person's profile to its archive with the
  // engine's `forget`, then a line.
  const forgetMe = /^forget about me: (.+)$/i.exec(text)?.[1];
  if (forgetMe)
    return [
      { type: "tool", id: "forget", tool: "forget", input: { scope: "personal", item: forgetMe } },
      { type: "say", pieces: [FORGOTTEN] },
    ];
  // "remember for you: <words>": the words saved to the bot's own memory, then a line.
  const forYou = /^remember for you: (.+)$/i.exec(text)?.[1];
  if (forYou)
    return [
      { type: "tool", id: "remember", tool: "remember", input: { scope: "bot", text: forYou } },
      { type: "say", pieces: [REMEMBERED] },
    ];
  // "correct about me: <was> => <now>", or "correct for you: …": the item that reads <was>
  // replaced in place with `replace_memory`, in the profile or the bot's own memory, then a line.
  const correct = /^correct (about me|for you): (.+?) => (.+)$/i.exec(text);
  if (correct)
    return [
      {
        type: "tool",
        id: "replace-memory",
        tool: "replace_memory",
        input: {
          scope: correct[1]!.toLowerCase() === "about me" ? "personal" : "bot",
          item: correct[2],
          text: correct[3],
        },
      },
      { type: "say", pieces: [CORRECTED] },
    ];
  // "brief me every weekday at 8", "make my brief 8:30": a card proposing a brief at 08:00, or
  // 08:30, on weekdays in New York. Nothing is scheduled by it.
  const proposed = /\bbrief me every weekday at 8\b/i.test(text)
    ? "08:00"
    : /\bmake my brief 8:30\b/i.test(text)
      ? "08:30"
      : undefined;
  if (proposed !== undefined)
    return [
      {
        type: "tool",
        id: "propose-brief",
        tool: "propose_brief",
        input: { days: [1, 2, 3, 4, 5], time: proposed, time_zone: "America/New_York" },
      },
    ];
  // "set up a bot team to find a flat, with <lead> and <other>": the bots there are, read, and a card
  // proposing the bot team Homes of the two; then a line. No team is made by it.
  const team = /\bset up a bot team to find a flat, with (\w+) and (\w+)/i.exec(text);
  if (team)
    return [
      { type: "tool", id: "list-teams", tool: "list_bot_teams", input: {} },
      {
        type: "tool",
        id: "propose-team",
        tool: "propose_bot_team",
        input: {
          ...{ name: "Homes", goal: "Find a flat.", example: "Compare two flats.", lead: team[1] },
          bots: [
            { bot: team[1], role: "Plans the week" },
            { bot: team[2], role: "Reads the listings" },
          ],
        },
      },
      { type: "say", pieces: [TEAM_PROPOSED] },
    ];
  // "write my brief", the text of a brief routine a card made: one with nothing in it, a day with
  // nothing new; "… but the source fails": the run fails, its source unread.
  if (/^write my brief\b/i.test(text))
    return /\bsource fails\b/i.test(text)
      ? [{ type: "end", outcome: "failed", failure: { kind: "other", message: SOURCE_FAILED } }]
      : [
          {
            type: "tool",
            id: "publish-brief",
            tool: "publish_brief",
            input: { title: MY_BRIEF_TITLE, needs_you: [], today: [], overnight: [] },
          },
        ];
  // "write this morning's brief from its sources": a brief routine's run that publishes one
  // overnight row citing the first reply its list hands it, the reply's id as the list gives it.
  if (/\bwrite this morning's brief from its sources\b/i.test(text)) {
    const reply = /"reply":\s*\{\s*"source":\s*\{\s*"kind":\s*"message",\s*"id":\s*"([^"]+)"/.exec(
      context,
    )?.[1];
    const row = reply && { text: BRIEF_ROW, sources: [{ kind: "message", id: reply }] };
    return [
      {
        type: "tool",
        id: "publish-brief",
        tool: "publish_brief",
        input: { title: BRIEF_TITLE, needs_you: [], today: [], overnight: row ? [row] : [] },
      },
    ];
  }
  // "write me a brief": the person asks for a brief in an ordinary turn. The bot starts one with
  // `start_brief`, which hands the turn its list, then publishes a brief with nothing in it.
  if (/\bwrite me a brief\b/i.test(text))
    return [
      { type: "tool", id: "start-brief", tool: "start_brief", input: {} },
      {
        type: "tool",
        id: "publish-brief",
        tool: "publish_brief",
        input: { title: ASKED_BRIEF_TITLE, needs_you: [], today: [], overnight: [] },
      },
    ];
  // "write this morning's brief from the questions waiting": a brief routine's run that publishes
  // one needs-you row citing the first question its list hands it, which the person may answer.
  if (/\bwrite this morning's brief from the questions waiting\b/i.test(text)) {
    const asked =
      /"source":\s*\{\s*"kind":\s*"request",\s*"id":\s*"([^"]+)",\s*"turn_id":\s*"([^"]+)"/.exec(
        context,
      );
    const row = asked && {
      text: BRIEF_QUESTION_ROW,
      sources: [{ kind: "request", id: asked[1], turn_id: asked[2] }],
      answers: [{ turn_id: asked[2], id: asked[1] }],
    };
    return [
      {
        type: "tool",
        id: "publish-brief",
        tool: "publish_brief",
        input: { title: BRIEF_TITLE, needs_you: row ? [row] : [], today: [], overnight: [] },
      },
    ];
  }
  // "write this morning's brief": a brief routine's run that publishes its brief and says nothing
  // after, so the brief is the run's reply; "… and wait" keeps the run going after it, until Stop.
  if (/\bwrite this morning's brief\b/i.test(text))
    return [
      {
        type: "tool",
        id: "publish-brief",
        tool: "publish_brief",
        input: { title: BRIEF_TITLE, needs_you: [], today: [], overnight: [] },
      },
      ...(/\band wait\b/i.test(text) ? [{ type: "pause" as const, ms: WAIT_MS }] : []),
    ];
  // "which row …": an answer about the table the message asked about (#3864).
  if (/\bwhich row\b/i.test(text)) return [{ type: "say", pieces: [ROW_ANSWER] }];
  // "point at row 4", "point at page 2 of notes.pdf": an answer naming that place, written in two
  // pieces (#3880).
  const pointed = /\bpoint at ((?:row|page) \d+(?: of \S+)?)/i.exec(text)?.[1];
  if (pointed) return [{ type: "say", pieces: ["See ", `${pointed}.`] }];
  if (/\bquestion\b/i.test(text))
    return [
      {
        type: "ask",
        id: "bed",
        kind: "question",
        prompt: "Which bed should I water?",
        options: [
          { id: "north", label: "North bed" },
          { id: "south", label: "South bed" },
        ],
      },
      { type: "say", pieces: ["Watered", " the bed you chose."] },
    ];
  if (/\bapproval\b/i.test(text))
    return [
      {
        type: "ask",
        id: "hose",
        kind: "approval",
        prompt: "Turn on the hose?",
        options: [
          { id: "accept", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
      },
      { type: "say", pieces: ["The hose", " is on."] },
    ];
  if (/\bwait\b/i.test(text))
    return [
      { type: "say", pieces: ["Working on it."] },
      { type: "pause", ms: WAIT_MS },
    ];
  // "publish a brief": a brief with nothing in it, through the engine's `publish_brief`, which
  // takes one only in a brief routine's run.
  if (/\bpublish a brief\b/i.test(text))
    return [
      {
        type: "tool",
        id: "publish-brief",
        tool: "publish_brief",
        input: { title: "Quiet night", needs_you: [], today: [], overnight: [] },
      },
      { type: "say", pieces: [BRIEF_TRIED] },
    ];
  if (text === "Make a workout tracker")
    return [
      {
        type: "tool",
        id: "make-workouts",
        tool: "make_app",
        input: {
          name: "Workouts",
          icon: "dumbbell",
          tint: "green",
          collections: WORKOUT_COLLECTIONS,
          html: workoutsHtml(),
        },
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
        input: {
          app,
          note: "Call it Add set.",
          html: workoutsHtml().replaceAll("Log set", "Add set"),
        },
      },
      { type: "say", pieces: ["You can try the new design now."] },
    ];
  const page = /^publish page (\S+)$/i.exec(text)?.[1];
  if (page)
    return [
      {
        type: "tool",
        id: "render-page",
        tool: "render_page",
        input: { path: page, title: "Study session" },
      },
      { type: "say", pieces: [HANDED_OVER] },
    ];
  // 'hand over the document "Trail report": out/report.pdf out/report.docx': each file handed
  // over as one format of that document, with a line of its own, then a line. With "in two goes"
  // before the colon, the first is handed over, then the bot asks before it hands over the rest.
  const document = /\bhand over the document "([^"]+)"( in two goes)?:\s+(\S.*)$/i.exec(text);
  if (document) {
    const sends = document[3]!
      .trim()
      .split(/\s+/)
      .map((path, index): ScriptStep => ({
        type: "tool",
        id: `send-file-${index + 1}`,
        tool: "send_file",
        input: { path, document: document[1]!, caption: `Here is ${path}.` },
      }));
    const ask: ScriptStep = {
      type: "ask",
      id: "rest",
      kind: "question",
      prompt: SEND_THE_REST,
      options: [{ id: "yes", label: "Send it" }],
    };
    return [
      ...(document[2] ? [sends[0]!, ask, ...sends.slice(1)] : sends),
      { type: "say", pieces: [HANDED_OVER] },
    ];
  }
  // "hand over out/chart.png out/notes.txt": each file of the bot's folder handed to the person
  // with the engine's `send_file`, one call after another, then a line.
  const handed = /\bhand over\s+(\S.*)$/i.exec(text)?.[1]?.trim().split(/\s+/);
  if (handed !== undefined)
    return [
      ...handed.map((path, index): ScriptStep => ({
        type: "tool",
        id: `send-file-${index + 1}`,
        tool: "send_file",
        input: { path },
      })),
      { type: "say", pieces: [HANDED_OVER] },
    ];
  // "steer me": the bot waits for a steer, then says it, on an agent that can steer
  // (`scriptedAgents({ canSteer: true })`); with "gate" in it, after an approval to open the gate.
  // With "narrate" in it, it says nothing before the steer, and after it runs two commands, saying
  // something after each.
  if (/\bsteer me\b/i.test(text) && /\bnarrate\b/i.test(text))
    return [
      { type: "heed", saying: STEERED },
      { type: "work", id: "list", kind: "command", title: "ls notes", status: "completed" },
      { type: "say", pieces: [NARRATED.middle] },
      {
        type: "work",
        id: "read",
        kind: "command",
        title: "cat notes/march.md",
        status: "completed",
      },
      { type: "say", pieces: [NARRATED.last] },
    ];
  if (/\bsteer me\b/i.test(text))
    return [
      ...(/\bgate\b/i.test(text)
        ? ([
            {
              type: "ask",
              id: "gate",
              kind: "approval",
              prompt: "Open the gate?",
              options: [
                { id: "accept", label: "Allow" },
                { id: "decline", label: "Decline" },
              ],
            },
            { type: "say", pieces: ["The gate", " is open."] },
          ] satisfies ScriptStep[])
        : []),
      { type: "say", pieces: [STEER_ME] },
      { type: "heed", saying: STEERED },
    ];
  return [{ type: "say", pieces: ["Hello", " from", " the", " scripted", " bot."] }];
}

/** Only the packaged check's note. Its random line reaches the agent through the file alone. */
function checkNote(turn: TurnInput): ScriptStep | undefined {
  const [file] = turn.files;
  if (
    turn.text !== "Mark the test note as read." ||
    turn.files.length !== 1 ||
    file?.name !== "Café notes.txt" ||
    file.fromBot ||
    file.inBotFolder
  )
    return undefined;
  return {
    type: "ask",
    id: "note",
    kind: "approval",
    prompt: "Mark Café notes.txt as read?",
    action: { kind: "file_change", paths: [file.name] },
    options: [
      { id: "accept", label: "Allow" },
      { id: "decline", label: "Deny" },
    ],
    reply(answer) {
      if (!("optionId" in answer) || !["accept", "decline"].includes(answer.optionId))
        throw new Error("Expected a decision about the test note.");
      const allow = answer.optionId === "accept";
      // Check and edit the same open copy. Nothing in the message supplies a path or a change.
      const fd = openSync(file.path, allow ? "r+" : "r");
      try {
        if (fstatSync(fd).size > 100) throw new Error("Unexpected test note size.");
        const bytes = readFileSync(fd);
        if (!/^Clawtrate check [0-9a-f]{24}\r\nCafé\r\n$/.test(bytes.toString()))
          throw new Error("Unexpected test note.");
        const hash = createHash("sha256").update(bytes).digest("hex");
        if (allow) writeSync(fd, "Read.\r\n", bytes.length);
        return allow ? `I marked the note as read. ${hash}` : `You declined the change. ${hash}`;
      } finally {
        closeSync(fd);
      }
    },
  };
}

const clock = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref()),
};

/**
 * One scripted agent for each agent kind a bot can name. They cannot steer, unless made with
 * `canSteer`: then a message sent into a running turn steers it, and the turn's script takes it.
 */
export function scriptedAgents({ canSteer = false } = {}): Map<string, AgentAdapter> {
  const capabilities = canSteer ? { capabilities: { canSteer } } : {};
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], ...capabilities }).capabilities(),
    async openSession(input) {
      // The script agent reads its turns when each starts: this session's grows by one a turn.
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, clock, ...capabilities }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          const note = checkNote(turn);
          turns.push([
            { type: "tools", tools: SCRIPTED_TOOLS, unheld: [] },
            ...(note ? [note] : scriptFor(turn.text, turn.context)),
          ]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return new Map(AGENTS.map((kind) => [kind, adapter]));
}
