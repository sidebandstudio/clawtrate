// The engine the "on the engine:" checks run the app on: `pnpm mobile:check` starts it for them
// instead of a development gateway. The real engine in a home of its own, its bots' agent
// scripted, and an owner's secret made for this run alone.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { SHOPPING_COLLECTIONS, SHOPPING_HTML } from "../../../tools/sample-apps.ts";
import {
  ScriptedAgent,
  STARTED_TASK_ADDRESS,
  type AgentAdapter,
  type AgentCommand,
  type AgentEvent,
  type AgentLook,
  type AgentModel,
  type AgentSession,
  type NameTaskInput,
  type OpenSessionInput,
  type ScriptStep,
  type ToolServer,
} from "../../../packages/agents/src/index.ts";
import {
  isTerminal,
  type BridgeSession,
  type ClawtrateState,
  type MemoryItems,
} from "@clawtrate/core";
import {
  createEngineClient,
  createEngineSession,
  type EngineClient,
  type EngineSocket,
} from "../../../packages/engine-client/src/index.ts";
import { startEngine } from "../../../packages/engine/src/index.ts";
import { AGENTS } from "../../../packages/engine/src/wire/frames.ts";
import { askControlWithin } from "../../../packages/engine/src/control-client.ts";
import type { StartUpdate } from "../../../packages/engine/src/update-calls.ts";
import { pairLink } from "../../../packages/engine/src/serve.ts";
import {
  joinHome,
  readWork,
  setWork,
  startWork,
  type Work,
} from "../../../packages/engine/src/work.ts";
import {
  ATTACH_NOTE,
  ATTACH_PDF_PATH,
  ATTACH_TEXT_PATH,
  reviewsDraftPdf,
} from "../../../tools/scripted-files.ts";

/** The name the test engine gives its computer, as the phone shows it. */
export const ENGINE_COMPUTER = "Garden Mac";
/** What a bot says to the first message of a chat. */
export const ENGINE_REPLY = "The beds are watered.";
/** What it starts to say to the second, before it waits until it is stopped. */
export const ENGINE_WORKING = "Checking the next bed";

/** The models the agent's program lists: its default can run fast, the other can't. */
export const ENGINE_MODELS: readonly AgentModel[] = [
  {
    id: "garden-large",
    name: "Garden Large",
    isDefault: true,
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    fast: true,
  },
  { id: "garden-small", name: "Garden Small", isDefault: false, efforts: [], fast: false },
];

/** The job of a bot whose sessions say `ENGINE_LONG_REPLY` and report `ENGINE_SKILLS`. */
export const ENGINE_TALKER = "Looks after every bed, and says so at length.";
/** The last words of its reply, which is several screens long. */
export const ENGINE_LONG_END = "That is the last bed of the garden.";
export const ENGINE_LONG_REPLY = [
  ...Array.from(
    { length: 24 },
    (_, bed) =>
      `Bed ${bed + 1}: the soil was dry, so it had a long drink, and the weeds along its edge came out by the roots.`,
  ),
  ENGINE_LONG_END,
].join("\n\n");
/** What its agent's program offers by name: two skills and a command. */
export const ENGINE_SKILLS = [
  { name: "prune", kind: "skill", description: "Cuts back what has overgrown." },
  { name: "seed", kind: "skill", description: "Sows the next row." },
  { name: "review", kind: "command", description: "Reviews the changes." },
] as const;

/**
 * The job of a bot whose every turn holds its reply part-written, the reply still being written, and
 * goes on a stage each time a check lets it (`engineGoOn`): `HELD_FIRST` as the turn starts, then
 * `HELD_LONG`, several screens long, then that with `heldDone` of what it was asked, which ends the
 * turn.
 */
export const ENGINE_HOLDER = "Writes a long answer slowly, and goes on only when told to.";
export const HELD_FIRST = "Here is a long answer, streamed slowly.";
/** A brief bot's reply once it has gone on, still being written. */
export const HELD_GROWN = `${HELD_FIRST} Still writing, part 1 of 4, part 2 of 4, part 3 of 4, part 4 of 4.`;
export const HELD_LONG = [
  HELD_FIRST,
  ...Array.from({ length: 24 }, (_, part) => `Still writing, part ${part + 1} of 24.`),
].join("\n\n");
/** The job of a bot whose turns hold as the holder's do, its reply `HELD_FIRST`, `HELD_GROWN`, then done. */
export const ENGINE_BRIEF = "Writes a short answer slowly, and goes on only when told to.";
/** The job of a brief bot whose agent's program doesn't start the first time it is asked. */
export const ENGINE_LATE = `Starts only on the second try. ${ENGINE_BRIEF}`;
/** The last words of a held reply, which name what it was asked. */
export const heldDone = (text: string) => `Done with: ${text}`;
/**
 * A held turn asked this schedules a routine of each of `ENGINE_ROUNDS` into its own task, with the
 * engine's `schedule_check_in`, while it holds (`holding`).
 */
export const ENGINE_ROUNDS_ASK = "Set up the watering rounds";
export const ENGINE_ROUNDS = ["Water the beans.", "Water the roses."];
/** A check's "go on" (`engineGoOn`): one file each, in the bot's own memory folder. */
const GO_ON = /^go-on-[0-9a-f]+\.md$/;

/** How many times a check has let the bot whose folder is `cwd` go on. */
function goneOn(cwd: string): number {
  try {
    return readdirSync(join(cwd, "memory")).filter((name) => GO_ON.test(name)).length;
  } catch {
    return 0;
  }
}

/** The person's message of the one task the bots' agent names (F-648), and the name it gives. */
export const ENGINE_NAME_FROM = "Which beds get the spring compost first?";
export const ENGINE_NEW_NAME = "Spring compost order";

/** The job of a bot whose sessions answer with `ENGINE_DRAFT_REPLY`. */
export const ENGINE_DRAFTER = "Drafts replies about the garden for other places.";
/** A reply with a draft for X in it, marked as the guide teaches (`drafts.ts`). */
export const ENGINE_DRAFT_REPLY =
  "Here's one for the thread.\n\nDraft reply for X\n\nIn reply to Ivy Marsh (@ivy)\n\n> Raised beds aren't worth the wood. Change my mind.\n\nMine warm up a week sooner in spring, and the weeds gave up first.\n\nEnd draft\n\nWant it shorter?";

/** The job of a bot whose every turn says nothing until let go on (`engineGoOn`), then `ENGINE_REPLY`. */
export const ENGINE_PONDERER = "Thinks until it is told to go on, then answers.";
/** When a pondering turn nobody lets go on ends by itself: no check waits this long. */
const PONDER_MS = 30 * 60_000;

/** The job of a bot that answers each message with "Noted: " and the message. */
export const ENGINE_NOTER = "Notes down what it is told.";
/**
 * The job of a bot whose every reply is a note in its folder's `memory`, the one its message names
 * (`notes.md`, say), after `ENGINE_READ_STEPS`.
 */
export const ENGINE_READER = "Reads its notes back, word for word.";
/** The commands each of its turns shows it ran, before it answers. */
export const ENGINE_READ_STEPS = ["cat AGENTS.md", "ls"];
/**
 * The job of a bot each of whose turns makes `ENGINE_CHANGED` in its folder, saying
 * `ENGINE_CHANGED_TEXT`, shows the change, then answers `ENGINE_REPLY`.
 */
export const ENGINE_CHANGER = "Clears out old caches and notes what it cleared.";
export const ENGINE_CHANGED = "changes/2026-transcode-cache.md";
export const ENGINE_CHANGED_TEXT = "Cleared transcode cache\n";
/**
 * The job of a bot whose every reply is `ENGINE_FILED`, after which it writes in its own folder and
 * hands over each of `FILED` that the message's last line names by its path (`engineHandOver`).
 */
export const ENGINE_FILER = "Hands over the files it is asked for.";
export const ENGINE_FILED = "Here are the files you asked for.";
/**
 * The job of a bot each of whose replies links `ATTACH_PDF_PATH` in its own folder, by its path, as
 * `ENGINE_LINKED`: the engine hands the file over and points the link at it.
 */
export const ENGINE_LINKER = "Links the review draft it wrote.";
export const ENGINE_LINKED = "the review draft";
export const ENGINE_LINK_UPDATE = "Update the review";
/** A page a filer publishes with `render_page` rather than handing it over: a switch and a count. */
export const PAGE_PATH = "pages/tally.html";
export const PAGE_TITLE = "Tally";
const SHOPPING_PATH = "pages/shopping.html";
const PAGE = `<!doctype html><html><body style="margin:0;padding:16px;font:17px system-ui">
<button id="remind" aria-pressed="false">Reminders off</button>
<button id="count">Count 0</button>
<script>
let count = 0;
const remind = document.getElementById("remind");
remind.addEventListener("click", () => {
  const on = remind.getAttribute("aria-pressed") !== "true";
  remind.setAttribute("aria-pressed", String(on));
  remind.textContent = on ? "Reminders on" : "Reminders off";
});
document.getElementById("count").addEventListener("click", (event) => {
  event.target.textContent = "Count " + ++count;
});
</script></body></html>`;
/** What a filer writes, by its path in its folder: a two-page PDF, a short note and a page. */
export const FILED: Readonly<Record<string, string>> = {
  [ATTACH_PDF_PATH]: reviewsDraftPdf(),
  [ATTACH_TEXT_PATH]: ATTACH_NOTE,
  [PAGE_PATH]: PAGE,
  [SHOPPING_PATH]: SHOPPING_HTML,
};

/** A task's second message that has its bot hand over `HANDED`, a picture and a file. */
export const ENGINE_HAND_OVER = "Send me the chart and the notes";
/** A turn asked this makes a bot (`ENGINE_MADE`) and then renames its own (`ENGINE_RENAMED`). */
export const ENGINE_MAKE_AND_RENAME = "Make a bot for the flights, then take a new name";
/** The bot a bot makes in its turn, with a job longer than the line keeps. */
export const ENGINE_MADE = {
  name: "Kestrel",
  job: `Finds flights for the trips I plan. ${"Checks every airline and the dates around. ".repeat(8)}Then says which is best.`,
};
/** The name a bot takes in that turn. */
export const ENGINE_RENAMED = "Sorrel";
/** A turn asked this moves its bot to Garden Small (`ENGINE_MODELS`) and reads Codex's models again. */
export const ENGINE_MOVE = "Move to the small model, then read the models again";
/**
 * A turn asked this sets its bot's job to `ENGINE_NEW_JOB`, replaces its instructions and turns on
 * Ask before changes, with the engine's own-settings tools.
 */
export const ENGINE_OWN_SETTINGS = "Take the new job, rewrite your instructions and ask first";
/** The job a bot sets itself in that turn. */
export const ENGINE_NEW_JOB = "Waters the beds at dawn.";
/**
 * A turn asked this has its bot think harder, turn its fast mode off and move its one routine to
 * Monday, Wednesday and Friday mornings, with the engine's own tools.
 */
export const ENGINE_RUN_SETTINGS = "Think harder, save the plan and water on set days";
/** A turn asked this and a bot's name sends that bot `ENGINE_PASSED` with the engine's `message_bot`. */
export const ENGINE_PASS_ON = "Pass the watering on to";
/** What a bot sends another bot, on two lines: the folded row shows the first. */
export const ENGINE_PASSED =
  "Could you water the beans before noon?\nThe forecast says it turns hot by one.";
/** A 1×1 PNG and a short Markdown file, by their paths in the turn's folder. */
export const HANDED = {
  "out/chart.png": Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
  "notes.md": Buffer.from("# Beds\n\nTomatoes first, then the beans.\n"),
};

/** A task's message that has its bot's agent write the skill `LEARNED_SKILL` in its own `skills/`. */
export const ENGINE_LEARN_SKILL = "Keep the tide table steps as a skill";
/** The skill a bot's agent writes for `ENGINE_LEARN_SKILL`. */
export const LEARNED_SKILL = "tide-table";
/** A task's message that has its bot's agent set up the bot's skills and offer `OFFERED` in "/". */
export const ENGINE_SET_UP_SKILLS = "Set up the garden skills";
/** The bot's own skill the agent offers; the bot's folder holds it. */
export const OWN_SKILL = "compost";
/** The bot's skills something is in the way of: one more than the five lines a turn says. */
export const SKILLS_IN_THE_WAY = ["beans", "herbs", "leeks", "peas", "roses", "tulips"];
/** What the agent offers in "/": the bot's own skill, a skill of its own and a command. */
export const OFFERED: readonly AgentCommand[] = [
  { name: OWN_SKILL, kind: "skill", description: "Turn the compost heap." },
  { name: "weeding", kind: "skill", description: "Pull the weeds." },
  { name: "review", kind: "command", description: "Review the changes" },
];

/** The folder the scripted agent says each command ran in. */
export const ENGINE_FOLDER = "/srv/garden";
/** A command the bot's agent ran, and what it printed. */
const ran = (id: string, command: string, output: string): ScriptStep => ({
  type: "work",
  id,
  kind: "command",
  title: command,
  detail: output,
  input: { command, cwd: ENGINE_FOLDER },
  status: "completed",
});
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
/** What reading the bot's instructions printed. */
export const ENGINE_INSTRUCTIONS = "# Agents\n\nLook after the garden, one bed at a time.";
/** The job of a bot whose agent lists its folder and reads its instructions, then says so. */
export const ENGINE_WORKER = "Shows its work in the garden.";
export const ENGINE_WORKED =
  "I listed my folder and read my instructions. Both steps are shown above.";
/**
 * The job of a bot whose agent says a progress note before each of its two commands, then
 * `ENGINE_NARRATED`: each note stays in the chat as a message of its own (#3742).
 */
export const ENGINE_NARRATOR = "Says what it does as it goes.";
export const ENGINE_NOTES = ["Reading my instructions first.", "Now my folder."] as const;
export const ENGINE_NARRATED = "The garden is looked after one bed at a time.";
/** The job of a bot whose agent reads its instructions, then says so. */
export const ENGINE_LOOKER = "Reads up before it digs.";
export const ENGINE_LOOKED = "I read my instructions.";
/** The job of a bot whose agent reads its instructions, then asks `ENGINE_BED` and waits. */
export const ENGINE_WORK_ASKER = "Reads up, then asks which bed comes first.";
export const ENGINE_BED = "Which bed should I water first?";
/**
 * The job of a bot whose agent asks to run `ENGINE_TO_APPROVE` and waits for the approval. It asks
 * as Claude Code's adapter does: the exact command, with its description as the reason.
 */
export const ENGINE_APPROVER = "Asks before it clears anything away.";
export const ENGINE_TO_APPROVE = "rm -rf build";
export const ENGINE_APPROVE_REASON = "Clear the old build before the next one.";

/**
 * The job of a bot whose turn calls the engine's `make_bot` with `ENGINE_MADE`, refused in any task
 * but its main one, then says `ENGINE_MAIN_ONLY`.
 */
export const ENGINE_MAKER = "Makes new bots when asked.";
export const ENGINE_MAIN_ONLY = "I can make a new bot only from my main chat.";

/**
 * The job of a bot whose turn saves `ENGINE_REMEMBERED` to the person's profile with the engine's
 * `remember`, then says `ENGINE_KEPT`.
 */
export const ENGINE_REMEMBERER = "Keeps what you tell it about yourself for your other bots.";
export const ENGINE_REMEMBERED = "Accepted an internship";
export const ENGINE_KEPT = "I'll remember that you accepted an internship.";

/**
 * The job of a bot whose turn forgets `ENGINE_FORGOTTEN` from its own memory with the engine's
 * `forget`, which moves it to the bot's archive, then says `ENGINE_LET_GO`.
 */
export const ENGINE_FORGETTER = "Lets go of what is no longer true.";
export const ENGINE_FORGOTTEN = "Likes oat milk in coffee.";
export const ENGINE_LET_GO = "I've let that go.";
/**
 * The job of a bot whose turn replaces `ENGINE_WAS` in its own memory with `ENGINE_NOW`, with the
 * engine's `replace_memory`, then says `ENGINE_CORRECTED`.
 */
export const ENGINE_CORRECTOR = "Keeps the club's meeting time right.";
export const ENGINE_WAS = "The club meets on Mondays at noon.";
export const ENGINE_NOW = "The club meets on Mondays at five.";
export const ENGINE_CORRECTED = "I've corrected that.";
export const ENGINE_PROPOSER = "Offers a weekday brief in this chat.";

/** The job of a bot whose turn asks `ENGINE_WEEK` with the five long `ENGINE_WEEK_PLANS` and waits. */
export const ENGINE_CHOOSER = "Plans the garden's week, and asks which plan to follow.";
export const ENGINE_WEEK = "Which plan should the garden follow this week?";
export const ENGINE_WEEK_PLANS = [
  "Water the vegetable beds first thing each morning, before the sun reaches the leaves",
  "Weed the paths and the herb border on Monday, then mulch them so the weeds stay away",
  "Move the tomato seedlings into the greenhouse and tie each one to a cane as it grows",
  "Cut back the roses along the fence and feed them, then clear the fallen petals away",
  "Leave the beds alone this week and only check the water butts after it has rained",
];

/**
 * The job of a bot whose agent says it has `ENGINE_RULER_TOOLS`, then sends mail with a made-up
 * tool server's tool, which its rules may block, then says `ENGINE_RULER_TRIED`.
 */
export const ENGINE_RULER = "Keeps the study week on track, and never sends mail.";
export const ENGINE_RULER_TRIED = "I tried to send the mail.";
export const ENGINE_RULER_TOOLS = [
  "mcp__course__read_page",
  "mcp__mail__read_inbox",
  "mcp__mail__send",
];

/**
 * The job of a bot whose agent stops each turn at its subscription's usage limit, which it says
 * resets three hours after the engine started.
 */
export const ENGINE_LIMITED = "Plans the beds, as far as its plan allows.";

/** The job of a bot whose turns each ask for a secret, then reply. */
export const ENGINE_KEY_ASKER = "Keeps the shed locked, and asks for its code in private.";
const KEY_TURN: ScriptStep[] = [
  {
    type: "ask",
    id: "shed-code",
    kind: "question",
    prompt: "What is the code for the shed's lock?",
    secret: true,
  },
  say("The shed is open."),
];

/** Each job's turns, for a bot whose own job it is. */
const SCRIPTS: ReadonlyMap<string, readonly (readonly ScriptStep[])[]> = new Map([
  [
    ENGINE_WORKER,
    [
      [
        ran("listed", "ls", "AGENTS.md\nSOUL.md\nskills"),
        ran("read", "cat AGENTS.md", ENGINE_INSTRUCTIONS),
        say(ENGINE_WORKED),
      ],
    ],
  ],
  [ENGINE_LOOKER, [[ran("read", "cat AGENTS.md", ENGINE_INSTRUCTIONS), say(ENGINE_LOOKED)]]],
  [
    ENGINE_LIMITED,
    [
      [
        {
          type: "end",
          outcome: "failed",
          failure: {
            kind: "usage_limit",
            resetsAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
          },
        },
      ],
    ],
  ],
  [
    ENGINE_NARRATOR,
    [
      [
        say(ENGINE_NOTES[0]),
        ran("read", "cat AGENTS.md", ENGINE_INSTRUCTIONS),
        say(ENGINE_NOTES[1]),
        ran("listed", "ls", "AGENTS.md\nSOUL.md\nskills"),
        say(ENGINE_NARRATED),
      ],
    ],
  ],
  [
    ENGINE_RULER,
    [
      [
        { type: "tools", tools: ENGINE_RULER_TOOLS, unheld: [] },
        { type: "use", id: "send", tool: "mcp__mail__send", input: { to: "a@example.invalid" } },
        say(ENGINE_RULER_TRIED),
      ],
    ],
  ],
  [ENGINE_KEY_ASKER, [KEY_TURN, KEY_TURN, KEY_TURN]],
  [
    ENGINE_CHOOSER,
    [
      [
        {
          type: "ask",
          id: "week",
          kind: "question",
          prompt: ENGINE_WEEK,
          options: ENGINE_WEEK_PLANS.map((label, index) => ({ id: `plan-${index + 1}`, label })),
        },
        say("Following that plan."),
      ],
    ],
  ],

  [
    ENGINE_FORGETTER,
    [
      [
        {
          type: "tool",
          id: "forget",
          tool: "forget",
          input: { scope: "bot", item: ENGINE_FORGOTTEN },
        },
        say(ENGINE_LET_GO),
      ],
    ],
  ],
  [
    ENGINE_PROPOSER,
    ["08:00", "08:00", "08:30"].map((time): ScriptStep[] => [
      {
        type: "tool",
        id: "propose-brief",
        tool: "propose_brief",
        input: { days: [1, 2, 3, 4, 5], time, time_zone: "America/New_York" },
      },
    ]),
  ],
  [
    ENGINE_CORRECTOR,
    [
      [
        {
          type: "tool",
          id: "replace-memory",
          tool: "replace_memory",
          input: { scope: "bot", item: ENGINE_WAS, text: ENGINE_NOW },
        },
        say(ENGINE_CORRECTED),
      ],
    ],
  ],
  [
    ENGINE_MAKER,
    [
      [
        { type: "tool", id: "make-here", tool: "make_bot", input: ENGINE_MADE },
        say(ENGINE_MAIN_ONLY),
      ],
    ],
  ],
  [
    ENGINE_REMEMBERER,
    [
      [
        {
          type: "tool",
          id: "remember-it",
          tool: "remember",
          input: { scope: "personal", text: ENGINE_REMEMBERED },
        },
        say(ENGINE_KEPT),
      ],
    ],
  ],
  [
    ENGINE_WORK_ASKER,
    [
      [
        ran("read", "cat AGENTS.md", ENGINE_INSTRUCTIONS),
        {
          type: "ask",
          id: "bed",
          kind: "question",
          prompt: ENGINE_BED,
          options: [
            { id: "beans", label: "The beans" },
            { id: "roses", label: "The roses" },
          ],
        },
        say("Watering that one first."),
      ],
    ],
  ],
  [
    ENGINE_APPROVER,
    [
      [
        { type: "work", id: "clear", kind: "command", title: ENGINE_TO_APPROVE },
        {
          type: "ask",
          id: "clear",
          kind: "approval",
          prompt: ENGINE_TO_APPROVE,
          options: [
            { id: "accept", label: "Allow" },
            { id: "decline", label: "Deny" },
          ],
          action: {
            kind: "command",
            command: ENGINE_TO_APPROVE,
            reason: ENGINE_APPROVE_REASON,
            exact: true,
          },
        },
        say("Cleared."),
      ],
    ],
  ],
]);

/** The job of a bot whose agent reads its instructions, then won't run on the bot's model. */
export const ENGINE_REFUSER = "Reads up, then stops short of the planting.";

/** A question the agent asks, with the routes it offers. */
export const ENGINE_ROUTE = "Which route should I plan for Saturday?";
export const ENGINE_ROUTES = ["Lake loop", "Ridge trail", "Town walk"];
/** A question it asks with no options: the person types the answer. */
export const ENGINE_TRIP_NAME = "What should I call this trip?";
const ROUTE_ASK: ScriptStep = {
  type: "ask",
  id: "route",
  kind: "question",
  prompt: ENGINE_ROUTE,
  options: ENGINE_ROUTES.map((label, index) => ({ id: `route-${index + 1}`, label })),
};
const TRIP_NAME_ASK: ScriptStep = {
  type: "ask",
  id: "trip-name",
  kind: "question",
  prompt: ENGINE_TRIP_NAME,
};

/** The job of a bot whose turns each ask one question, wait for it, then reply. */
export const ENGINE_ASKER = "Plans the walks, and asks before it decides.";
/** Its turns in order: the route, the trip's name, then the route again. */
const ASKER_TURNS: readonly (readonly [ScriptStep, string])[] = [
  [ROUTE_ASK, "Planning that route now."],
  [TRIP_NAME_ASK, "The trip has its name."],
  [ROUTE_ASK, "I'll plan without it."],
];

/**
 * The job of a bot whose first turn asks `ENGINE_ROUTE` with the engine's own question tool, stops
 * waiting for the answer, says `ENGINE_LATE_WAIT` and ends; its next turn, the answer's, says
 * `engineLateReply` of the answer it was given.
 */
export const ENGINE_LATE_ASKER = "Plans the routes, and asks when it has to.";
export const ENGINE_LATE_WAIT = "I'll wait for your answer before I plan the route.";
/** What the late asker replies to the answer it was given. */
export const engineLateReply = (answer: string) => `Planning ${answer} now.`;

/** The job of a bot whose first turn writes `ENGINE_ITINERARY`, and whose next asks the trip's name. */
export const ENGINE_LONG_ASKER = "Writes out the trips day by day, then asks their names.";
export const ENGINE_ITINERARY = Array.from(
  { length: 12 },
  (_, day) =>
    `Day ${day + 1}. The itinerary leaves time for a walk and a stop for lunch before we check in.`,
).join("\n\n");

/** The job of a bot whose agent thinks `ENGINE_THOUGHT` before it replies `ENGINE_THOUGHT_REPLY`. */
export const ENGINE_THINKER = "Thinks before it plants.";
export const ENGINE_THOUGHT = "This will take a while, so I will think it through slowly.";
export const ENGINE_THOUGHT_REPLY = "The seedlings go in on Sunday.";

/**
 * Gives the bot's folder `cwd` its skills, `OWN_SKILL` and `SKILLS_IN_THE_WAY`, with a file in the
 * way of each of the latter where the engine links a skill for the agent, as the engine's own tests
 * do: the turn's end links them and says what it left as it was.
 */
function leaveSkills(cwd: string) {
  for (const name of [OWN_SKILL, ...SKILLS_IN_THE_WAY]) {
    mkdirSync(join(cwd, "skills", name), { recursive: true });
    writeFileSync(
      join(cwd, "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: Looks after the ${name}.\n---\nLook after the ${name}.\n`,
    );
  }
  mkdirSync(join(cwd, ".claude", "skills"), { recursive: true });
  for (const name of SKILLS_IN_THE_WAY)
    writeFileSync(join(cwd, ".claude", "skills", name), "in the way");
}

/** Each pause's wake, in the order they began: a hand-over ends its own turn's pause. */
const pauses: Array<() => void> = [];

/** Calls one of the engine's tools as the turn whose server it is, and resolves with its result. */
async function callTool(server: ToolServer, name: string, args: Record<string, unknown>) {
  const answer = await fetch(server.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${server.bearerToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  type Content = { type: string; text?: string; uri?: string };
  const { result } = (await answer.json()) as {
    result?: { isError?: boolean; content?: Content[] };
  };
  if (!result || result.isError === true)
    throw new Error(`${name} refused: ${result?.content?.[0]?.text ?? "no reason given"}`);
  return result.content ?? [];
}

/** Writes each file in the turn's folder and calls the engine's `send_file` as that turn. */
async function handOver(cwd: string, server: ToolServer) {
  for (const [path, bytes] of Object.entries(HANDED)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), bytes);
    await callTool(server, "send_file", { path });
  }
}

/** Makes `ENGINE_MADE`, then takes `ENGINE_RENAMED`, as the turn whose server it is. */
async function makeAndRename(server: ToolServer) {
  await callTool(server, "make_bot", ENGINE_MADE);
  await callTool(server, "rename_bot", { name: ENGINE_RENAMED });
}

async function moveAndRead(server: ToolServer) {
  await callTool(server, "set_bot_model", { subscription: "codex", model: "garden-small" });
  await callTool(server, "refresh_models", { subscription: "codex" });
}

async function setRunSettingsAndRoutine(server: ToolServer) {
  // A look at the programs first, so the engine knows the model's levels.
  await callTool(server, "list_subscriptions", {});
  await callTool(server, "set_effort", { effort: "high" });
  await callTool(server, "set_fast_mode", { on: false });
  const [listed] = await callTool(server, "list_routines", {});
  const { routines } = JSON.parse(listed?.text ?? "{}") as { routines: { id: string }[] };
  await callTool(server, "change_routine_schedule", {
    routine_id: routines[0]!.id,
    days: ["monday", "wednesday", "friday"],
    time: "07:00",
    time_zone: "UTC",
  });
}

async function setOwnSettings(server: ToolServer) {
  await callTool(server, "set_job", { job: ENGINE_NEW_JOB });
  await callTool(server, "set_instructions", { text: "Water before the sun is up.\n" });
  await callTool(server, "set_asking", { on: true });
}

/** Tells whoever listens to `session` an event of the fixture's, as its program would. */
function heard(session: AgentSession): (event: AgentEvent) => void {
  const listeners = new Set<(event: AgentEvent) => void>();
  const subscribe = session.subscribe.bind(session);
  session.subscribe = (listener) => {
    listeners.add(listener);
    const stop = subscribe(listener);
    return () => {
      listeners.delete(listener);
      stop();
    };
  };
  return (event) => {
    for (const listener of listeners) listener(event);
  };
}

/**
 * `session`, whose turns hold their reply as `ENGINE_HOLDER` says, or as `ENGINE_BRIEF` says when
 * `brief`, its bot's folder `cwd`.
 */
function holding(
  session: AgentSession,
  cwd: string,
  brief: boolean,
  server?: ToolServer,
): AgentSession {
  const tell = heard(session);
  const start = session.startTurn.bind(session);
  session.startTurn = async (turn) => {
    const from = goneOn(cwd);
    const before = pauses.length;
    await start(turn);
    if (server !== undefined && turn.text.includes(ENGINE_ROUNDS_ASK))
      void (async () => {
        for (const text of ENGINE_ROUNDS)
          await callTool(server, "schedule_check_in", { text, every_minutes: 60 });
      })().catch((error: unknown) => console.error(`The rounds weren't set up: ${String(error)}`));
    // The turn's pause began as it started, and its end lets the turn finish.
    const wake = pauses[before];
    const reply = brief ? HELD_GROWN : HELD_LONG;
    const stages = [HELD_FIRST, reply, `${reply}\n\n${heldDone(turn.text)}`];
    const say = (stage: number) =>
      tell({
        type: "message",
        turnId: turn.turnId,
        id: `${turn.turnId}:held`,
        text: stages[stage]!,
        streaming: stage < stages.length - 1,
      });
    let said = 0;
    say(said);
    const timer = setInterval(() => {
      const stage = Math.min(goneOn(cwd) - from, stages.length - 1);
      if (stage <= said) return;
      said = stage;
      say(stage);
      if (stage === stages.length - 1) wake?.();
    }, 250);
    const stop = session.subscribe((event) => {
      if (event.type !== "turn_ended" || event.turnId !== turn.turnId) return;
      clearInterval(timer);
      stop();
    });
  };
  return session;
}

/**
 * The late asker's turns, as its agent: the first asks `ENGINE_ROUTE` with the engine's
 * `ask_question` while its pause holds it, and stops waiting once the engine holds the question;
 * the answer's turn says `engineLateReply` of the answer. Each pause then ends.
 */
function askingLate(session: AgentSession, server: ToolServer): AgentSession {
  const listeners = new Set<(event: AgentEvent) => void>();
  const subscribe = session.subscribe.bind(session);
  session.subscribe = (listener) => {
    listeners.add(listener);
    const stop = subscribe(listener);
    return () => {
      listeners.delete(listener);
      stop();
    };
  };
  const start = session.startTurn.bind(session);
  session.startTurn = async (turn) => {
    const before = pauses.length;
    await start(turn);
    const wake = pauses.length > before ? pauses[pauses.length - 1] : undefined;
    if (wake === undefined) return;
    // The engine sends a late answer as `Answer to "<question>": <answer>`.
    const answer = /^Answer to ".*": (.+)$/s.exec(turn.text)?.[1];
    if (answer !== undefined) {
      const reply = {
        turnId: turn.turnId,
        id: `${turn.turnId}:reply`,
        text: engineLateReply(answer),
      };
      for (const listener of listeners) listener({ type: "message", ...reply, streaming: false });
      return wake();
    }
    const call = new AbortController();
    const asked = fetch(server.url, {
      method: "POST",
      signal: call.signal,
      headers: {
        authorization: `Bearer ${server.bearerToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "ask_question",
          arguments: { question: ENGINE_ROUTE, options: ENGINE_ROUTES },
        },
      }),
    }).catch(() => {});
    void questionOpen(turn.turnId)
      .catch((error: unknown) => console.error(`The late question didn't open: ${String(error)}`))
      .finally(() => {
        call.abort();
        void asked.finally(wake);
      });
  };
  return session;
}

/**
 * A scripted agent whose program a look finds signed in, with its models. A session of a bot with
 * the talker's job runs the talker's script instead, and one with the drafter's job the drafter's:
 * its own job, not another bot's the engine names to it, and an asker's that asker's. One with a
 * job in `SCRIPTS` runs that job's. A turn asked for `ENGINE_HAND_OVER` hands its files over while
 * its pause holds it, then goes on to its end, and one asked for `ENGINE_PASS_ON` messages the bot
 * it names that way. One asked for
 * `ENGINE_SET_UP_SKILLS` leaves the bot its skills (`leaveSkills`) and offers `OFFERED`. A session of
 * a bot with the holder's or the brief job holds each turn's reply (`holding`).
 */
class LookedAgent extends ScriptedAgent {
  /**
   * Names only a task from `ENGINE_NAME_FROM`, as `ENGINE_NEW_NAME` (F-648). Any other task gets no
   * name from it, as with no `nameTask` at all: the engine keeps its title (`noModel`).
   */
  override readonly nameTask = async (input: NameTaskInput): Promise<string> => {
    if (input.text.includes(ENGINE_NAME_FROM)) return ENGINE_NEW_NAME;
    throw new Error("This agent names no other task.");
  };
  readonly #talker = new ScriptedAgent({
    turns: [
      [
        { type: "say", pieces: [ENGINE_LONG_REPLY] },
        { type: "commands", commands: ENGINE_SKILLS },
      ],
    ],
  });
  readonly #refuser = new ScriptedAgent({
    turns: [
      [
        { type: "work", id: "read", kind: "command", title: "cat AGENTS.md", status: "completed" },
        { type: "end", outcome: "failed", failure: { kind: "model_refused" } },
      ],
    ],
  });
  readonly #asker = new ScriptedAgent({
    turns: ASKER_TURNS.map(([ask, reply]) => [ask, { type: "say", pieces: [reply] }]),
  });
  readonly #longAsker = new ScriptedAgent({
    turns: [[{ type: "say", pieces: [ENGINE_ITINERARY] }], [TRIP_NAME_ASK]],
  });
  readonly #lateAsker = new ScriptedAgent({
    clock,
    turns: [
      [
        { type: "say", pieces: [ENGINE_LATE_WAIT] },
        { type: "pause", ms: WAIT_MS },
      ],
      // Its reply, which says the answer, comes from `askingLate` while this pause holds it.
      [{ type: "pause", ms: WAIT_MS }],
    ],
  });
  readonly #thinker = new ScriptedAgent({
    turns: [
      [
        {
          type: "work",
          id: "thought",
          kind: "thinking",
          title: "Thinking",
          detail: ENGINE_THOUGHT,
        },
        { type: "say", pieces: [ENGINE_THOUGHT_REPLY] },
      ],
    ],
  });
  readonly #drafter = new ScriptedAgent({
    turns: [[{ type: "say", pieces: [ENGINE_DRAFT_REPLY] }]],
  });

  /** The folders of the late bots whose program has refused to start once (`ENGINE_LATE`). */
  readonly #refused = new Set<string>();
  /**
   * Each turn waits until a check lets it go on, or it is stopped, for at most an hour: longer than
   * a check holds one on a hosted runner, which is about four times slower than here. It can be
   * steered.
   */
  readonly #holder = new ScriptedAgent({
    clock: { sleep: (ms) => clock.sleep(ms) },
    capabilities: { canSteer: true },
    turns: Array.from({ length: 20 }, () => [{ type: "pause", ms: 60 * 60_000 }] as const),
  });

  async look(): Promise<AgentLook> {
    return { found: true, signedIn: true, models: ENGINE_MODELS };
  }

  override async openSession(input?: OpenSessionInput): Promise<AgentSession> {
    // The engine names the other bots and their jobs after the bot's own text.
    const own = input?.instructions.split("Other bots you can ask")[0] ?? "";
    if (own.includes(ENGINE_TALKER)) return this.#talker.openSession(input);
    if (own.includes(ENGINE_DRAFTER)) return this.#drafter.openSession(input);
    if (input !== undefined && own.includes(ENGINE_PONDERER)) return ponderer(input);
    if (input !== undefined && own.includes(ENGINE_CHANGER)) return changer(input);
    if (own.includes(ENGINE_REFUSER)) return this.#refuser.openSession(input);
    if (own.includes(ENGINE_THINKER)) return this.#thinker.openSession(input);
    if (input !== undefined && own.includes(ENGINE_NOTER)) return noter(input);
    if (input !== undefined && own.includes(ENGINE_READER)) return reader(input);
    if (input !== undefined && own.includes(ENGINE_FILER)) return filer(input);
    if (input !== undefined && own.includes(ENGINE_LINKER)) return linker(input);
    if (own.includes(ENGINE_ASKER)) return this.#asker.openSession(input);
    if (own.includes(ENGINE_LONG_ASKER)) return this.#longAsker.openSession(input);
    if (own.includes(ENGINE_LATE) && !this.#refused.has(input!.cwd)) {
      this.#refused.add(input!.cwd);
      throw new Error("The program didn't start.");
    }
    // A late bot's job holds the brief bot's.
    const brief = own.includes(ENGINE_BRIEF);
    if (own.includes(ENGINE_HOLDER) || brief)
      return holding(await this.#holder.openSession(input), input!.cwd, brief, input!.toolServer);
    if (own.includes(ENGINE_LATE_ASKER) && input?.toolServer)
      return askingLate(await this.#lateAsker.openSession(input), input.toolServer);
    const script = [...SCRIPTS].find(([job]) => own.includes(job));
    if (script) return new ScriptedAgent({ turns: script[1] }).openSession(input);
    const session = await super.openSession(input);
    const server = input?.toolServer;
    if (input === undefined || server === undefined) return session;
    // Who listens to the session, so the list it offers goes to them as a program's would.
    const tell = heard(session);
    const start = session.startTurn.bind(session);
    session.startTurn = async (turn) => {
      if (turn.text.includes(ENGINE_SET_UP_SKILLS)) {
        leaveSkills(input.cwd);
        tell({ type: "commands", commands: OFFERED });
      }
      if (turn.text.includes(ENGINE_LEARN_SKILL)) {
        // As the agent's own Write would: the engine finds it at the turn's end, whatever wrote it.
        mkdirSync(join(input.cwd, "skills", LEARNED_SKILL), { recursive: true });
        writeFileSync(
          join(input.cwd, "skills", LEARNED_SKILL, "SKILL.md"),
          "---\nname: tide-table\ndescription: Reads the harbour's tide table.\n---\nRead it.\n",
        );
      }
      const before = pauses.length;
      await start(turn);
      // The turn's pause began as it started: only that one is ended.
      const wake = pauses.length > before ? pauses[pauses.length - 1] : undefined;
      if (wake === undefined) return;
      if (turn.text.includes(ENGINE_HAND_OVER))
        void handOver(input.cwd, server)
          .catch((error: unknown) => console.error(`The hand-over failed: ${String(error)}`))
          .finally(wake);
      else if (turn.text.includes(ENGINE_MAKE_AND_RENAME))
        void makeAndRename(server)
          .catch((error: unknown) => console.error(`Making and renaming failed: ${String(error)}`))
          .finally(wake);
      else if (turn.text.includes(ENGINE_MOVE))
        void moveAndRead(server)
          .catch((error: unknown) => console.error(`Moving the bot failed: ${String(error)}`))
          .finally(wake);
      else if (turn.text.includes(ENGINE_OWN_SETTINGS))
        void setOwnSettings(server)
          .catch((error: unknown) =>
            console.error(`Changing its settings failed: ${String(error)}`),
          )
          .finally(wake);
      else if (turn.text.includes(ENGINE_RUN_SETTINGS))
        void setRunSettingsAndRoutine(server)
          .catch((error: unknown) =>
            console.error(`Changing its effort or routine failed: ${String(error)}`),
          )
          .finally(wake);
      else if (turn.text.includes(ENGINE_PASS_ON)) {
        const bot = turn.text.split(ENGINE_PASS_ON)[1]?.trim().split(/\s/)[0] ?? "";
        void callTool(server, "message_bot", { bot, message: ENGINE_PASSED })
          .then((content) => {
            // The call's item, as an agent's program reports its call of the engine's tool once it
            // is done: with the task the engine says it started, which the Messaged card opens.
            const started = content
              .find((each) => each.uri?.startsWith(STARTED_TASK_ADDRESS))
              ?.uri?.slice(STARTED_TASK_ADDRESS.length);
            tell({
              type: "work_item",
              turnId: turn.turnId,
              id: `${turn.turnId}:message-bot`,
              kind: "tool_call",
              status: "completed",
              title: "clawtrate: message_bot",
              detail: content.find((each) => each.type === "text")?.text ?? "",
              ...(started === undefined ? {} : { startedTaskId: started }),
            });
          })
          .catch((error: unknown) => console.error(`Messaging ${bot} failed: ${String(error)}`))
          .finally(wake);
      }
    };
    return session;
  }
}

/** How many of its go-ons each ponderer has used, by its folder. */
const pondered = new Map<string, number>();

/**
 * A ponderer's session: each turn waits for a go-on of its own (`engineGoOn`), then says
 * `ENGINE_REPLY`. One that gets none within `PONDER_MS` fails, and says why.
 */
async function ponderer(input: OpenSessionInput): Promise<AgentSession> {
  let timer: NodeJS.Timeout | undefined;
  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const used = pondered.get(input.cwd) ?? 0;
      const end = Date.now() + ms;
      timer = setInterval(() => {
        if (goneOn(input.cwd) > used) {
          pondered.set(input.cwd, used + 1);
          clearInterval(timer);
          resolve();
        } else if (Date.now() > end) {
          const why = `No check let this turn go on within ${ms / 60_000} minutes, so it ended by itself.`;
          console.error(why);
          reject(new Error(why));
        }
      }, 250);
    });
  const session = await new ScriptedAgent({
    clock: { sleep },
    turns: Array.from(
      { length: 10 },
      () => [{ type: "pause", ms: PONDER_MS }, say(ENGINE_REPLY)] as const,
    ),
  }).openSession(input);
  session.subscribe((event) => {
    if (event.type === "turn_ended") clearInterval(timer);
  });
  return session;
}

/** A noter's session: each turn says "Noted: " and its message, the turn's last line. */
async function noter(input: OpenSessionInput): Promise<AgentSession> {
  const turns: ScriptStep[][] = [];
  const session = await new ScriptedAgent({ turns }).openSession(input);
  const start = session.startTurn.bind(session);
  session.startTurn = (turn) => {
    turns.push([{ type: "say", pieces: [`Noted: ${turn.text.trim().split("\n").pop()}`] }]);
    return start(turn);
  };
  return session;
}

/** A changer's session: each turn makes its file in the bot's folder and shows it made it. */
async function changer(input: OpenSessionInput): Promise<AgentSession> {
  const turns: ScriptStep[][] = [];
  const session = await new ScriptedAgent({ turns }).openSession(input);
  const start = session.startTurn.bind(session);
  session.startTurn = (turn) => {
    mkdirSync(dirname(join(input.cwd, ENGINE_CHANGED)), { recursive: true });
    writeFileSync(join(input.cwd, ENGINE_CHANGED), ENGINE_CHANGED_TEXT);
    turns.push([
      {
        type: "work",
        id: `cache-${turns.length}`,
        kind: "file_change",
        title: ENGINE_CHANGED,
        status: "completed",
        changes: [{ path: ENGINE_CHANGED, kind: "made" }],
      },
      { type: "say", pieces: [ENGINE_REPLY] },
    ]);
    return start(turn);
  };
  return session;
}

/** A reader's session: each turn's script is made as the turn starts, from the file it names. */
async function reader(input: OpenSessionInput): Promise<AgentSession> {
  const turns: ScriptStep[][] = [];
  const session = await new ScriptedAgent({ turns }).openSession(input);
  const start = session.startTurn.bind(session);
  session.startTurn = (turn) => {
    const name = /[\w-]+\.md\b/.exec(turn.text)?.[0] ?? "notes.md";
    const steps = ENGINE_READ_STEPS.map((title, i): ScriptStep => ({
      type: "work",
      id: `read-${turns.length}-${i}`,
      kind: "command",
      title,
      status: "completed",
    }));
    turns.push([
      ...steps,
      { type: "say", pieces: [readFileSync(join(input.cwd, "memory", name), "utf8")] },
    ]);
    return start(turn);
  };
  return session;
}

/** A linker's session: each turn writes the PDF in the bot's folder, then links it by its path. */
export async function linker(input: OpenSessionInput): Promise<AgentSession> {
  const turns: ScriptStep[][] = [];
  const session = await new ScriptedAgent({ turns }).openSession(input);
  const start = session.startTurn.bind(session);
  session.startTurn = (turn) => {
    mkdirSync(dirname(join(input.cwd, ATTACH_PDF_PATH)), { recursive: true });
    const draft = FILED[ATTACH_PDF_PATH]!;
    // The engine may retire the idle session while the Simulator reads the draft.
    // Equal-length words keep the PDF's cross-reference offsets intact.
    const pdf =
      turn.text === ENGINE_LINK_UPDATE
        ? draft.replace("Lake loop review", "Lake loop update")
        : draft;
    writeFileSync(join(input.cwd, ATTACH_PDF_PATH), pdf);
    turns.push([{ type: "say", pieces: [`Here is [${ENGINE_LINKED}](${ATTACH_PDF_PATH}).`] }]);
    return start(turn);
  };
  return session;
}

/**
 * A filer's session: each turn says `ENGINE_FILED`, then, while its pause holds it, writes in its
 * folder and hands over with the engine's `send_file` each of `FILED` the message's last line names,
 * publishing `PAGE_PATH` with `render_page` instead, and goes on to its end. The owner can write only a bot's own text files, so the bot writes these.
 */
async function filer(input: OpenSessionInput): Promise<AgentSession> {
  const turns: ScriptStep[][] = [];
  const session = await new ScriptedAgent({ clock, turns }).openSession(input);
  const server = input.toolServer;
  const start = session.startTurn.bind(session);
  session.startTurn = async (turn) => {
    turns.push([
      { type: "say", pieces: [ENGINE_FILED] },
      { type: "pause", ms: WAIT_MS },
    ]);
    const before = pauses.length;
    await start(turn);
    const wake = pauses.length > before ? pauses[pauses.length - 1] : undefined;
    if (wake === undefined) return;
    const paths =
      turn.text
        .trim()
        .split("\n")
        .pop()
        ?.match(/[\w-]+(?:\/[\w-]+)*\.\w+/g) ?? [];
    void (async () => {
      if (server === undefined) throw new Error("The session has no tool server.");
      for (const path of paths.filter((each) => each in FILED)) {
        mkdirSync(dirname(join(input.cwd, path)), { recursive: true });
        writeFileSync(join(input.cwd, path), FILED[path]!);
        if (path === PAGE_PATH) await callTool(server, "render_page", { path, title: PAGE_TITLE });
        else if (path === SHOPPING_PATH)
          await callTool(server, "make_app", {
            path,
            name: "Groceries",
            icon: "cart",
            tint: "orchid",
            collections: SHOPPING_COLLECTIONS,
          });
        else await callTool(server, "send_file", { path });
      }
    })()
      .catch((error: unknown) => console.error(`The hand-over failed: ${String(error)}`))
      .finally(wake);
  };
  return session;
}

const WAIT_MS = 15 * 60_000;
/** How long the owner's client may take to be let in. */
const WELCOME_MS = 30_000;
/** How long the owner waits for a task to come to what it waits for. */
const SETTLE_MS = 120_000;
const clock = {
  sleep: (ms: number) =>
    new Promise<void>((resolve) => {
      pauses.push(resolve);
      setTimeout(resolve, ms).unref();
    }),
};

/** Runs each of `stops`, then removes `home`, each even when one before it failed, and throws every failure. */
export async function closeHome(home: string, ...stops: (() => Promise<unknown>)[]): Promise<void> {
  const failed: unknown[] = [];
  for (const step of [...stops, () => rmSync(home, { recursive: true, force: true })])
    try {
      await step();
    } catch (error) {
      failed.push(error);
    }
  if (failed.length > 1) throw new AggregateError(failed, failed.map(String).join("; "));
  if (failed.length === 1) throw failed[0];
}

export async function serveEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-engine-"));
  const credential = randomBytes(32).toString("base64url");
  const hour = 3_600_000;
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const agent = new LookedAgent({
    clock,
    turns: [
      [
        { type: "say", pieces: ["The beds", " are watered."] },
        // As a program says its limits once a turn tells it: a five-hour and a weekly window.
        {
          type: "limits",
          limits: {
            windows: [
              { id: "five_hour", usedPercent: 42, resetsAt: at(3 * hour) },
              { id: "seven_day", usedPercent: 18, resetsAt: at(4 * 24 * hour) },
            ],
          },
        },
      ],
      [
        { type: "say", pieces: [ENGINE_WORKING] },
        { type: "pause", ms: WAIT_MS },
      ],
    ],
  });
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      ownerSecret: credential,
      agents: new Map([["codex", agent]]),
      env: {},
      // Bringing bots over finds no home here, never the person's own: a check names the folder
      // of a made-up one (`engineBroughtOver`).
      importFrom: { home, env: {} },
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
    });
    served = { url: `ws://127.0.0.1:${engine.port}/ws`, credential };
    return {
      url: `ws://127.0.0.1:${engine.port}/ws`,
      credential,
      close: () => closeHome(home, () => engine.close()),
    };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** The engine version the stand-in update program says its feed offers (`serveBehindEngine`). */
export const ENGINE_NEWEST = "99.0.0";

/**
 * Stands in for `clawtrate-engine update --json` outside the engine's service: its feed offers
 * `ENGINE_NEWEST`, and it refuses the update itself as on an engine not installed from a release,
 * which this one isn't.
 */
function behindUpdate(finish: Promise<void>): StartUpdate {
  return async (args) => {
    if (args.includes("--check"))
      return JSON.stringify({ available: ENGINE_NEWEST, current: "0.1.0" });
    await finish;
    return JSON.stringify({ refused: "not-packaged" });
  };
}

/**
 * An engine of a check's own, started where the check runs, whose update program is the stand-in
 * `behindUpdate`, so Settings offers an update. The engine the other checks share has none, as
 * one run from source has none, and so offers nothing.
 */
export async function serveBehindEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-behind-"));
  const credential = randomBytes(32).toString("base64url");
  const finish = Promise.withResolvers<void>();
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      ownerSecret: credential,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
      update: behindUpdate(finish.promise),
    });
    return {
      url: `ws://127.0.0.1:${engine.port}/ws`,
      credential,
      finishUpdate: finish.resolve,
      close: async () => {
        finish.resolve();
        await closeHome(home, () => engine.close());
      },
    };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** The name of a Mac with two engines (`serveTwoEngines`): longer than a bar's title has room for. */
export const TWO_ENGINES_COMPUTER = "Alexandra's MacBook Pro 16-inch";

/**
 * The two engines of one Mac: `background`, which has an update program as one run in the
 * background does, and `app`, which has none, as the desktop app's own, so its welcome says that it
 * runs with the app.
 */
export async function serveTwoEngines() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-two-"));
  const closing: (() => Promise<void>)[] = [];
  const close = async () => {
    for (const each of closing) await each();
    rmSync(home, { recursive: true, force: true });
  };
  const serve = async (name: string, update?: StartUpdate) => {
    const credential = randomBytes(32).toString("base64url");
    const engine = await startEngine({
      home: join(home, name),
      ownerSecret: credential,
      agents: new Map([["codex", new ScriptedAgent({ turns: [[say(ENGINE_REPLY)]] })]]),
      env: {},
      computer: { host: TWO_ENGINES_COMPUTER, os: "macOS 27.0", arch: "arm64" },
      ...(update && { update }),
    });
    closing.push(() => engine.close());
    return { url: `ws://127.0.0.1:${engine.port}/ws`, credential };
  };
  try {
    const background = await serve("background", async () =>
      JSON.stringify({ updated: false, current: "0.1.0" }),
    );
    return { background, app: await serve("app"), close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * The engine at `url` as one from before `field` would be: a way to it that leaves that field out
 * of all it says. `host` is its address, for a code. Closed, it is as if Clawtrate was closed there.
 */
export async function engineWithout(url: string, field: string) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  server.on("connection", (app) => {
    // The engine takes a code only at the address it was made for.
    const engine = new WebSocket(url, { headers: { Host: host } });
    const early: string[] = [];
    app.on("message", (data) => {
      if (engine.readyState === WebSocket.OPEN) engine.send(String(data));
      else early.push(String(data));
    });
    engine.on("open", () => {
      for (const message of early) engine.send(message);
    });
    engine.on("message", (data) =>
      app.send(
        JSON.stringify(
          JSON.parse(String(data), (key, value: unknown) => (key === field ? undefined : value)),
        ),
      ),
    );
    for (const [one, other] of [
      [app, engine],
      [engine, app],
    ] as const) {
      one.on("close", () => other.terminate());
      one.on("error", () => other.terminate());
    }
  });
  return {
    host,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  };
}

/**
 * An engine of a check's own whose computer has Codex signed in and Claude Code signed out.
 * `signOut` signs Codex out too, and has the engine look at both programs again.
 */
export async function serveSignedOutEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-signed-out-"));
  const credential = randomBytes(32).toString("base64url");
  let codexIn = true;
  const codex = new LookedAgent({ turns: [] });
  Object.assign(codex, {
    look: async (): Promise<AgentLook> =>
      codexIn
        ? { found: true, signedIn: true, models: ENGINE_MODELS }
        : { found: true, signedIn: false },
  });
  const claude = new ScriptedAgent({ turns: [] });
  Object.assign(claude, {
    look: async (): Promise<AgentLook> => ({ found: true, signedIn: false }),
  });
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      ownerSecret: credential,
      agents: new Map<string, AgentAdapter>([
        ["codex", codex],
        ["claude", claude],
      ]),
      env: {},
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
    });
    const url = `ws://127.0.0.1:${engine.port}/ws`;
    return {
      url,
      credential,
      signOut: async () => {
        codexIn = false;
        await asOwner(url, credential, (client) => client.call("agents.look", { fresh: true }));
      },
      close: () => closeHome(home, () => engine.close()),
    };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** The page and code of Kiro's sign-in on `serveKiroEngine`, made up. */
export const KIRO_SIGN_IN = { url: "https://device.example.test/kiro", code: "KIRO-2468" };

/**
 * An engine of a check's own with Kiro on its computer, signed out, beside Codex signed in. Kiro
 * signs in by a code alone, once the person has said which kind of account, as its adapter does;
 * nothing is run or fetched. `signIn` ends the sign-in under way as Kiro's program does once the
 * person is done on its page, and Kiro is signed in from then. `asked` holds the account each
 * sign-in was started with, and `stopped` each stopped one's.
 */
export async function serveKiroEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-kiro-"));
  const credential = randomBytes(32).toString("base64url");
  let signedIn = false;
  const asked: unknown[] = [];
  const stopped: unknown[] = [];
  const underWay: (() => void)[] = [];
  const kiro: AgentAdapter = {
    kind: "kiro",
    signInAccounts: ["google", "github", "builder-id"],
    capabilities: () =>
      new ScriptedAgent({
        turns: [],
        capabilities: { canResumeAfterRestart: true, permissionModes: [], ownPermissions: true },
      }).capabilities(),
    look: async () => ({ found: true, signedIn, models: [...ENGINE_MODELS] }),
    openSession: (input) => new ScriptedAgent({ turns: [] }).openSession(input),
    async deviceSignIn({ account }) {
      asked.push(account);
      const { promise: ended, resolve } = Promise.withResolvers<"completed" | "failed">();
      underWay.push(() => resolve("completed"));
      return {
        started: {
          ...KIRO_SIGN_IN,
          ended,
          exited: ended.then(() => {}),
          stop: async () => {
            stopped.push(account);
            resolve("failed");
          },
        },
      };
    },
  };
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      ownerSecret: credential,
      agents: new Map<string, AgentAdapter>([
        ["codex", new LookedAgent({ turns: [] })],
        ["kiro", kiro],
      ]),
      env: {},
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
      // The engine offers a sign-in only where it could start one: this one starts no program.
      setUp: {
        start: () => {
          throw new Error("This engine starts no installer or sign-in program.");
        },
        home: join(home, "person"),
        platform: "darwin",
        canRun: () => true,
      },
    });
    return {
      url: `ws://127.0.0.1:${engine.port}/ws`,
      credential,
      asked,
      stopped,
      signIn: () => {
        signedIn = true;
        for (const end of underWay.splice(0)) end();
      },
      close: () => closeHome(home, () => engine.close()),
    };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/**
 * An engine of a check's own with no bots, whose only agent is OpenCode with no sign-in, so it has
 * only its own free models, which nobody chose yet. `freeModels` is what OpenCode's row says of
 * them once the engine has looked at it, or, with `want`, once it says that.
 */
export async function serveFreeModelsEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-free-"));
  const credential = randomBytes(32).toString("base64url");
  const opencode: AgentAdapter = {
    kind: "opencode",
    capabilities: () =>
      new ScriptedAgent({
        turns: [],
        capabilities: { permissionModes: ["ask", "full-access"], modelPerSession: true },
      }).capabilities(),
    look: async () => ({ found: true, onlyFree: true, models: [...ENGINE_MODELS] }),
    openSession: (input) => new ScriptedAgent({ turns: [] }).openSession(input),
  };
  // The engine lists a subscription of every agent it offers: the others' programs aren't there.
  const absent = (kind: string): AgentAdapter => ({
    kind,
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    look: async () => ({ found: false }),
    openSession: (input) => new ScriptedAgent({ turns: [] }).openSession(input),
  });
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      ownerSecret: credential,
      agents: new Map(AGENTS.map((kind) => [kind, kind === "opencode" ? opencode : absent(kind)])),
      env: {},
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
    });
    const url = `ws://127.0.0.1:${engine.port}/ws`;
    return {
      url,
      credential,
      freeModels: (want?: "offered" | "chosen") =>
        asOwner(url, credential, (client) =>
          settled(client, `OpenCode's free models ${want ?? "looked at"}`, (state) => {
            const said = state.engineAgents?.find((each) => each.agent === "opencode")?.freeModels;
            return (want === undefined || said === want) && said;
          }),
        ),
      close: () => closeHome(home, () => engine.close()),
    };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** The machine `serveMachineEngine` joins to its engine, and what a bot's run there says first. */
export const ENGINE_MACHINE = "Spare laptop";
export const MACHINE_SAYS = "Watering the beds on the spare laptop";

/**
 * An engine of a check's own that runs turns on another machine, which the shared one doesn't
 * (`remoteTurns` is off by default), with `ENGINE_MACHINE` joined to it as a person joins one with
 * a work code. There Claude Code is signed in and Codex isn't; here only Codex is. A run there says
 * `MACHINE_SAYS`, then holds until its machine goes. `drop` ends the machine's link, as a lost
 * network would, and `remove` takes the machine away, as its owner does from Settings. With `kiro`,
 * Kiro is signed in here too: it decides by itself when it asks, as no agent of the shared engine
 * does.
 */
export async function serveMachineEngine({ kiro = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-machine-"));
  const credential = randomBytes(32).toString("base64url");
  const work = join(home, "work");
  const link = new AbortController();
  let linked: Work | undefined;
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
  const there = (agent: string, signedIn: boolean): AgentAdapter => ({
    kind: agent,
    // A machine runs a bot only at a mode its program offers: these offer every one.
    capabilities: () =>
      new ScriptedAgent({
        turns: [],
        capabilities: { permissionModes: ["read-only", "ask", "auto-edit", "full-access"] },
      }).capabilities(),
    look: async () => ({ found: true, signedIn }),
    openSession: (input) =>
      new ScriptedAgent({
        clock: { sleep },
        turns: [
          [
            { type: "say", pieces: [MACHINE_SAYS] },
            { type: "pause", ms: WAIT_MS },
          ],
        ],
      }).openSession(input),
  });
  const agents = new Map([["codex", new LookedAgent({ turns: [] })]]);
  if (kiro)
    agents.set("kiro", new LookedAgent({ turns: [], capabilities: { ownPermissions: true } }));
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      remoteTurns: true,
      ownerSecret: credential,
      agents,
      env: {},
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
    });
    const url = `ws://127.0.0.1:${engine.port}/ws`;
    const { code } = (await asOwner(url, credential, (client) =>
      client.call("machine.code.create", {}),
    )) as { code: string };
    setWork(work, { on: true });
    const address = `ws://127.0.0.1:${engine.port}`;
    await joinHome(work, { address, engineId: engine.engineId }, code, ENGINE_MACHINE);
    const machineId = readWork(work).home!.id;
    linked = startWork({
      home: work,
      agents: new Map([
        ["claude", there("claude", true)],
        ["codex", there("codex", false)],
      ]),
      env: {},
      signal: link.signal,
    });
    // Linked, with what is signed in there said.
    await asOwner(url, credential, (client) =>
      settled(client, "the machine, linked", (state) =>
        state.workMachines?.some((each) => each.connected && each.agents !== undefined),
      ),
    );
    const drop = async () => {
      link.abort();
      await linked?.done;
    };
    return {
      url,
      credential,
      machineId,
      drop,
      remove: () =>
        asOwner(url, credential, (client) => client.call("machine.remove", { machineId })),
      close: () => closeHome(home, drop, () => engine.close()),
    };
  } catch (error) {
    link.abort();
    await linked?.done;
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** The administrator's command the engine of `serveJoinEngine` sends with a wait, as a packaged one does. */
export const JOIN_COMMAND = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";

/**
 * An engine of a check's own whose devices wait for a yes once one has connected: its switch is on
 * in this engine's home alone. `link` gives a code as `clawtrate-engine pair` does on its computer,
 * through the control socket. `other` is a device let in first, which runs on another computer and
 * says yes when asked; `join` is a device that gives a code and waits, until it is let in or not.
 */
export async function serveJoinEngine() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-join-"));
  const credential = randomBytes(32).toString("base64url");
  const clients: EngineClient[] = [];
  try {
    const engine = await startEngine({
      home: join(home, "engine"),
      ownerSecret: credential,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      computer: { host: ENGINE_COMPUTER, os: "macOS 27.0", arch: "arm64" },
      waitForYes: "always",
      administratorCommand: JOIN_COMMAND,
      control: { platform: process.platform },
    });
    const at = `127.0.0.1:${engine.port}`;
    const url = `ws://${at}/ws`;
    const doorCode = async () => {
      const made = await askControlWithin(
        join(home, "engine"),
        { request: "code", host: at },
        process.platform,
        WELCOME_MS,
      );
      if (!made.ok) throw new Error(`The engine made no code: ${made.reason}`);
      return made.code as string;
    };
    /** A device on another computer that gives a code: welcomed, or the end of its wait. */
    const device = async (name: string) => {
      const client = createEngineClient({
        open,
        pair: { code: await doorCode(), name },
        onPaired: () => {},
        waits: true,
        here: false,
      });
      clients.push(client);
      await client.connect({ url });
      const { status } = await settled(client, `${name} let in or not`, ({ connection }) =>
        connection.status === "connected" || connection.status === "error" ? connection : null,
      );
      return { client, welcomed: status === "connected" };
    };
    const other = await device("Other phone");
    if (!other.welcomed) throw new Error("The first device wasn't let in.");
    return {
      url,
      credential,
      link: async () => pairLink(at, await doorCode()),
      /** The other device says yes to the one device that waits. */
      letIn: async () => {
        const [request] = await settled(other.client, "a device waiting", (state) =>
          state.joining?.requests.length === 1 ? state.joining.requests : null,
        );
        await other.client.call("device.join.answer", { requestId: request!.id, yes: true });
      },
      join: async (name: string) => (await device(name)).welcomed,
      close: async () => {
        for (const client of clients) client.stop();
        await closeHome(home, () => engine.close());
      },
    };
  } catch (error) {
    for (const client of clients) client.stop();
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** Runs `work` as the engine's owner, once let in, and lets go after. */
function asOwner<T>(
  url: string,
  credential: string,
  work: (client: EngineClient, session: BridgeSession) => Promise<T>,
): Promise<T> {
  return connectedAs(url, { credential, open }, work);
}

/** As `asOwner`, on a phone of the person's own let in with a code, and removed again at the end. */
function asPhone<T>(
  url: string,
  credential: string,
  work: (client: EngineClient, session: BridgeSession) => Promise<T>,
): Promise<T> {
  return asOwner(url, credential, async (owner) => {
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    let deviceId: string | undefined;
    const onPaired = (device: { id: string }) => void (deviceId = device.id);
    try {
      return await connectedAs(url, { pair: { code, name: "Phone" }, onPaired, open }, work);
    } finally {
      if (deviceId !== undefined) await owner.call("device.revoke", { deviceId });
    }
  });
}

const open = (address: string) => new WebSocket(address) as unknown as EngineSocket;

async function connectedAs<T>(
  url: string,
  who: Parameters<typeof createEngineClient>[0],
  work: (client: EngineClient, session: BridgeSession) => Promise<T>,
): Promise<T> {
  const client = createEngineClient(who);
  const session = createEngineSession(client);
  try {
    await client.connect({ url });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(
          new Error(`The engine at ${url} didn't let its owner in within ${WELCOME_MS / 1000} s.`),
        );
      }, WELCOME_MS);
      const check = () => {
        const { status, error } = client.state.connection;
        if (status !== "connected" && status !== "error") return;
        clearTimeout(timer);
        stop();
        if (status === "connected") resolve();
        else reject(new Error(`The engine refused its owner: ${error?.message ?? "no reason"}`));
      };
      const stop = client.store.subscribe(check);
      check();
    });
    return await work(client, session);
  } finally {
    session.dispose();
    client.stop();
  }
}

/** The engine `serveEngine` serves, once it has started: what a scripted turn reads it through. */
let served: { url: string; credential: string } | undefined;

/** Resolves once the engine holds an open request of the turn, as its owner sees it. */
function questionOpen(turnId: string) {
  if (served === undefined) return Promise.reject(new Error("No engine is served."));
  const { url, credential } = served;
  return asOwner(url, credential, (client, session) => {
    const opened = new Set<string>();
    return settled(client, "the turn's question", (state) => {
      for (const task of Object.values(state.tasksByBot).flat())
        if (WORKING.includes(task.status) && !opened.has(task.key)) {
          opened.add(task.key);
          void session.apply({ type: "openSession", key: task.key }).catch(() => {});
        }
      return [...opened].some((key) =>
        client
          .record(key)
          ?.requests.some((each) => each.turnId === turnId && each.status === "open"),
      );
    });
  });
}

/** A task's status while its bot works on it. */
const WORKING: readonly string[] = ["queued", "running", "waiting"];

/** Stops each reply the bot is working on, as its owner does, since the engine keeps a working bot. */
async function stopTurns(client: EngineClient, session: BridgeSession, botId: string) {
  const working = (state: ClawtrateState, key: string) =>
    WORKING.includes(state.tasksByBot[botId]?.find((task) => task.key === key)?.status ?? "");
  for (const { key } of client.state.tasksByBot[botId] ?? []) {
    if (!working(client.state, key)) continue;
    await session.apply({ type: "openSession", key });
    const runs = await settled(
      client,
      "the working task's history",
      (state) => state.transcripts[key]?.status === "ready" && state.transcripts[key]!.runs,
    );
    for (const run of runs.filter((each) => !isTerminal(each.state)))
      await session.apply({ type: "stopRun", key, runId: run.id });
    await settled(client, "the task to stop", (state) => !working(state, key));
  }
}

/** No bot keeps `name`, any case: the engine gives a name to one bot only. */
async function freeName(client: EngineClient, session: BridgeSession, name: string) {
  for (const { id } of client.state.bots.filter(
    (bot) => bot.name.toLowerCase() === name.toLowerCase(),
  )) {
    await stopTurns(client, session, id);
    await client.command("bot.remove", { botId: id });
    await settled(client, `${name}'s removal`, (state) => state.bots.every((bot) => bot.id !== id));
  }
}

/**
 * Turns Ask before changes off, as its switch does: a new bot asks first, and a tool its script
 * calls would wait on a card that no check answers.
 */
async function letAct(client: EngineClient, session: BridgeSession, botId: string) {
  await settled(client, "the bot", (state) => state.bots.some((bot) => bot.id === botId));
  const { gatewayId, target } = client.state.connection;
  const stamp = { gatewayId, target };
  await session.apply({ type: "setBotPermissions", botId, permissions: "full", stamp });
}

/**
 * Makes a bot for each name on the engine, as its owner, and resolves with their ids in order.
 * Each looks after the garden, unless `job` says otherwise. The checks share one engine, which
 * gives a name to one bot at a time: an earlier check's bot of that name is removed first.
 */
export function engineBots(
  url: string,
  credential: string,
  names: readonly string[],
  job?: string,
) {
  return asOwner(url, credential, async (client, session) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    const ids: string[] = [];
    for (const name of names) {
      await freeName(client, session, name);
      const { gatewayId, target } = client.state.connection;
      const { botId } = await session.apply({
        type: "createBot",
        name,
        avatar: null,
        account: null,
        provider: "codex",
        model: "",
        effort: null,
        job: job ?? `${name} looks after the garden.`,
        stamp: { gatewayId, target },
      });
      ids.push(botId);
    }
    return ids;
  });
}

/** The engine's id, as it stamps its links and its owner's commands. */
export function engineIdOf(url: string, credential: string) {
  return asOwner(url, credential, async (client) => client.state.connection.gatewayId!);
}

/** Removes the bots of these names, as `engineBots` frees a name: a check leaves none it made. */
export function engineRemoveBots(url: string, credential: string, names: readonly string[]) {
  return asOwner(url, credential, async (client, session) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    for (const name of names) await freeName(client, session, name);
  });
}

/** The bot of this name as the engine keeps it, with its job: its `SOUL.md`, as the phone reads it. */
export function engineBotNamed(url: string, credential: string, name: string) {
  return asOwner(url, credential, async (client) => {
    const { id } = await settled(client, `the bot named ${name}`, (state) =>
      state.bots.find((bot) => bot.name === name),
    );
    const bot = client.bot(id)!;
    const soul = (await client.read("bot.file", { botId: id, name: "SOUL.md" })) as {
      text: string;
    };
    return {
      id,
      name: bot.name,
      subscription: bot.subscription,
      job: soul.text.replace(/\n$/, ""),
    };
  });
}

/** Adds a subscription of the bots' agent, at `home`, as the owner does on the computer. */
export function engineSubscription(url: string, credential: string, name: string, home: string) {
  return asOwner(url, credential, (client) =>
    client.command("subscription.add", { agent: "codex", name, home }),
  );
}

/** Removes a subscription a check added, moving any bot on it to its agent's default first. */
export function engineRemoveSubscription(url: string, credential: string, subscriptionId: string) {
  return asOwner(url, credential, (client) =>
    client.command("subscription.remove", { subscriptionId, moveBotsTo: "codex" }),
  );
}

/** Writes one of the bot's instruction files, as the owner does in its settings. */
export function engineInstruction(
  url: string,
  credential: string,
  botId: string,
  name: "AGENTS.md" | "SOUL.md",
  content: string,
) {
  return asOwner(url, credential, async (client, session) => {
    const { gatewayId, target } = client.state.connection;
    const stamp = { gatewayId, target };
    const files = await session.apply({ type: "readBotInstructions", botId, stamp });
    const expectedHash = files.find((file) => file.name === name)?.hash ?? null;
    await session.apply({ type: "writeBotInstruction", botId, name, content, expectedHash, stamp });
  });
}

/** Puts a skill in the bot's own folder, whose text its card then shows. */
export function engineSkill(
  url: string,
  credential: string,
  botId: string,
  name: string,
  text: string,
) {
  return asOwner(url, credential, (client) =>
    client.call("bot.file.write", { botId, name: `skills/${name}/SKILL.md`, text, hash: null }),
  );
}

/** Commits one of the engine's commands as its owner: a bot's label, a routine and the like. */
export function engineCommand(
  url: string,
  credential: string,
  name: string,
  payload: Record<string, unknown>,
) {
  return asOwner(url, credential, (client) => client.command(name, payload));
}

/** A run of a routine as the engine records it, with the turn it started while that is kept. */
export interface EngineRoutineRun {
  status: string;
  reason: string | null;
  taskId: string | null;
  turn: { state: "running" | "done" | "failed" | "stopped" } | null;
}

/** A routine as the engine keeps it, and its runs, newest first, as its owner reads them. */
export function engineRoutine(url: string, credential: string, checkInId: string) {
  return asOwner(url, credential, async (client) => {
    const routine = (await client.read("checkin.get", { checkInId })) as { enabled: boolean };
    const page = await client.read("checkin.runs", { checkInId, limit: 20 });
    return { routine, runs: (page as { runs: EngineRoutineRun[] }).runs };
  });
}

/** One bot's routines as the engine keeps them whole, as its owner reads them. */
export function engineBotRoutines(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    const page = (await client.read("checkins.list", { botId, limit: 200 })) as {
      checkIns: Array<{ id: string }>;
    };
    return Promise.all(
      page.checkIns.map(
        (each) =>
          client.read("checkin.get", { checkInId: each.id }) as Promise<{
            id: string;
            name: string;
            text: string;
            schedule: { kind: string; ms?: number };
          }>,
      ),
    );
  });
}

/**
 * The task's messages as the engine records them, once its history is read: whose each is (its
 * role, the routine that sent it, the bot that sent it) and its words.
 */
export function engineMessages(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    await settled(
      client,
      "the task's history",
      (state) => state.transcripts[key]?.status === "ready",
    );
    return (client.record(key)?.messages ?? []).map((message) => ({
      role: message.role,
      checkInId: message.checkInId,
      fromBot: message.fromBot,
      text: message.text,
    }));
  });
}

/** Sets up a file in a new bot's folder. */
export function engineFile(
  url: string,
  credential: string,
  botId: string,
  name: string,
  text: string,
) {
  return asOwner(url, credential, async (client) => {
    let hash: string | null = null;
    // The engine creates MEMORY.md with the bot. A null hash means the file is missing.
    if (name === "MEMORY.md") {
      const file = (await client.read("bot.file", { botId, name })) as {
        text: string;
        hash: string | null;
      };
      if (file.text !== "" || !file.hash) throw new Error("Expected an empty MEMORY.md.");
      hash = file.hash;
    }
    return client.call("bot.file.write", { botId, name, text, hash });
  });
}

// Removing Fern leaves her shared profile item behind if the check ends before Forget.
export function engineForgetInternship(url: string, credential: string) {
  return asOwner(url, credential, async (client) => {
    const { items } = (await client.read("profile.memory", {})) as MemoryItems;
    const saved = items.find((item) => item.text === ENGINE_REMEMBERED);
    if (saved) await client.call("profile.memory.item", { id: saved.id, text: null });
  });
}

/** The text of each item of the bot's memory, as the engine lists it. */
export function engineMemory(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    const { items } = (await client.read("bot.memory", { botId })) as { items: { text: string }[] };
    return items.map((item) => item.text);
  });
}

/** Sends the task a message as its owner, as Enter (`auto`) or Send when it's done (`queue`) sends it. */
export function engineSend(
  url: string,
  credential: string,
  key: string,
  text: string,
  mode: "auto" | "queue" = "auto",
) {
  return asOwner(url, credential, async (_client, session) => {
    await session.apply({ type: "openSession", key });
    await session.apply({ type: "sendMessage", key, text, mode, attachmentIds: [] });
  });
}

/**
 * Sends the task a message with `files`, as the owner's own client: another device than the
 * phone's. Each file is put in the task first, as a client puts a person's file.
 */
export function engineSendFiles(
  url: string,
  credential: string,
  key: string,
  text: string,
  files: readonly { name: string; type: string; bytes: Uint8Array }[],
) {
  return asOwner(url, credential, async (client) => {
    const ids: string[] = [];
    for (const { name, type, bytes } of files) {
      const begun = await client.call("file.put.begin", {
        taskId: key,
        name,
        size: bytes.byteLength,
        type,
      });
      const { uploadId } = begun as { uploadId: string };
      const piece = Buffer.from(bytes).toString("base64");
      await client.call("file.put.piece", { uploadId, offset: 0, bytes: piece });
      const ended = (await client.call("file.put.end", { uploadId })) as { fileId: string };
      ids.push(ended.fileId);
    }
    await client.command("message.send", { taskId: key, text, files: ids });
  });
}

export async function engineShoppingList(url: string, credential: string, botId: string) {
  const key = await engineTask(url, credential, botId, "Shopping list");
  await engineHandOver(url, credential, key, [SHOPPING_PATH]);
  return asOwner(url, credential, async (client) => {
    const appId = await settled(
      client,
      "the shopping list",
      (state) => state.apps?.find((app) => app.taskId === key)?.id,
    );
    await client.command("app.save", { appId });
    return appId;
  });
}

/**
 * Asks a filer's task (`ENGINE_FILER`) for the files at `paths` in its bot's folder, as the owner,
 * once its last turn has ended, and resolves once the bot handed each over and the turn ended.
 */
export function engineHandOver(
  url: string,
  credential: string,
  key: string,
  paths: readonly string[],
) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    const runs = (state: ClawtrateState) => state.transcripts[key]?.runs ?? [];
    const handed = (state: ClawtrateState) =>
      (state.transcripts[key]?.items ?? []).reduce(
        (count, item) => count + (item.files?.length ?? 0) + (item.pictures?.length ?? 0),
        0,
      );
    const ended = (state: ClawtrateState) => runs(state).every((run) => isTerminal(run.state));
    const before = await settled(
      client,
      "the task's last turn to end",
      (state) =>
        state.transcripts[key]?.status === "ready" &&
        ended(state) && { files: handed(state), turns: runs(state).length },
    );
    await session.apply({
      type: "sendMessage",
      key,
      text: `Send ${paths.join(" and ")}`,
      mode: "auto",
      attachmentIds: [],
    });
    await settled(
      client,
      "the handed-over files",
      (state) =>
        handed(state) >= before.files + paths.length &&
        runs(state).length > before.turns &&
        ended(state),
    );
  });
}

/**
 * Starts a task for the bot with its first message, as the owner, and resolves with its key. A
 * `label` is its title; without one the engine names it.
 */
export function engineTask(
  url: string,
  credential: string,
  botId: string,
  text: string,
  label: string | null = null,
) {
  return asOwner(url, credential, async (_client, session) => {
    const { key } = await session.apply({ type: "createTask", botId, text, label });
    return key;
  });
}

/**
 * Sends a noter's task "Note 1" to "Note `count`", one at a time, each once the one before is noted:
 * past the engine's first page (`FOLLOW_PAGE`, 100 messages) once `count` is over 50.
 */
export function engineNotes(url: string, credential: string, key: string, count: number) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    for (let n = 1; n <= count; n++) {
      const text = `Note ${n}`;
      await session.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
      await settled(client, `"Noted: ${text}"`, (state) =>
        state.transcripts[key]?.items.some((item) =>
          item.blocks.some((block) => block.kind === "text" && block.text === `Noted: ${text}`),
        ),
      );
    }
  });
}

/** Resolves once `pick` finds what it waits for in the owner's client, or rejects after a while. */
function settled<T>(client: EngineClient, what: string, pick: (state: ClawtrateState) => T) {
  return new Promise<Exclude<T, false | null | undefined>>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`The engine didn't show ${what} within ${SETTLE_MS / 1000} s.`));
    }, SETTLE_MS);
    const check = () => {
      const found = pick(client.state);
      if (found === undefined || found === null || found === false) return;
      clearTimeout(timer);
      stop();
      resolve(found as Exclude<T, false | null | undefined>);
    };
    const stop = client.store.subscribe(check);
    check();
  });
}

/**
 * Resolves once the task's running turn holds its reply (`HELD_FIRST`): the turn has read how many
 * times its bot has gone on, so the next `engineGoOn` counts for it.
 */
export function engineHeld(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    await settled(client, "the held reply", (state) =>
      state.transcripts[key]?.runs.some(
        (run) => run.state === "running" && run.text.startsWith(HELD_FIRST),
      ),
    );
  });
}

/** Lets each held turn of the bot's go on a stage (`ENGINE_HOLDER`), as the owner writes in its folder. */
export function engineGoOn(url: string, credential: string, botId: string) {
  const name = `memory/go-on-${randomBytes(4).toString("hex")}.md`;
  return asOwner(url, credential, (client) =>
    client.call("bot.file.write", { botId, name, text: "Go on.\n", hash: null }),
  );
}

/**
 * A held bot's task (`ENGINE_HOLDER`) whose first turn, still held, scheduled a routine of each of
 * `ENGINE_ROUNDS` into the task, each then run as the owner runs one: both wait in the task behind
 * the held turn. Resolves with the task's key and the routines' ids, in `ENGINE_ROUNDS`' order.
 */
export function engineQueuedRounds(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    await letAct(client, session, botId);
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: ENGINE_ROUNDS_ASK,
      label: null,
    });
    await session.apply({ type: "openSession", key });
    await settled(client, "the held turn", (state) =>
      state.transcripts[key]?.runs[0]?.text.startsWith(HELD_FIRST),
    );
    // A routine as the list gives it: its text as a preview, whole for one this short.
    type Listed = { id: string; preview: string; taskId: string | null };
    // The turn's calls are made as it starts; read until both routines are there.
    let ids: string[] = [];
    for (let tries = 0; tries < 120 && ids.length < ENGINE_ROUNDS.length; tries += 1) {
      const page = (await client.read("checkins.list", { botId, limit: 50 })) as {
        checkIns: Listed[];
      };
      ids = ENGINE_ROUNDS.flatMap(
        (text) =>
          page.checkIns.find((each) => each.preview === text && each.taskId === key)?.id ?? [],
      );
      if (ids.length < ENGINE_ROUNDS.length) await new Promise((done) => setTimeout(done, 500));
    }
    if (ids.length < ENGINE_ROUNDS.length) throw new Error("The turn's routines weren't made.");
    for (const checkInId of ids) await client.command("checkin.run", { checkInId });
    await settled(
      client,
      "both routines' messages in the task",
      (state) =>
        (state.transcripts[key]?.items ?? []).filter((item) => item.sender === "check-in")
          .length === ENGINE_ROUNDS.length,
    );
    return { key, routines: ids };
  });
}

/** A task for the bot with no message yet, as the owner makes one: resolves with its key. */
export function engineNewTask(url: string, credential: string, botId: string, label: string) {
  return asOwner(url, credential, async (_client, session) => {
    const { key } = await session.apply({ type: "newTask", botId, label });
    return key;
  });
}

/** `count` tasks of the bot's, each settled after the one before: resolves with their keys, newest first. */
export function engineSettled(url: string, credential: string, botId: string, count: number) {
  return asOwner(url, credential, async (client) => {
    const keys: string[] = [];
    for (let n = 1; n <= count; n += 1) {
      const { made } = await client.command("task.create", { botId, title: `Old check ${n}` });
      const taskId = (made as string[])[0]!;
      // The engine lists settled tasks by when they were settled: one a millisecond keeps them in order.
      await new Promise((done) => setTimeout(done, 2));
      await client.command("task.archive", { taskId, stop: false });
      keys.unshift(taskId);
    }
    return keys;
  });
}

/** The bot's tasks as its owner's client shows them, its main one among them, once it has `count`. */
export function engineTasks(url: string, credential: string, botId: string, count = 1) {
  return asOwner(url, credential, (client) =>
    settled(client, `the bot's ${count} tasks`, (state) => {
      const tasks = state.tasksByBot[botId] ?? [];
      return tasks.length >= count && tasks.some((task) => task.isMain) && tasks;
    }),
  );
}

/** Gives the bot a picture, a PNG data URL, as the owner does from its profile. */
export function engineSetPicture(url: string, credential: string, botId: string, avatar: string) {
  return asOwner(url, credential, async (client, session) => {
    const { gatewayId, target } = client.state.connection;
    const { confirmed } = await session.apply({
      type: "setBotPicture",
      botId,
      avatar,
      // A new bot has no picture yet.
      expected: null,
      stamp: { gatewayId, target },
    });
    if (!confirmed) throw new Error("The engine didn't keep the bot's picture.");
  });
}

/** Sets the bot's model to `model`, which the engine takes whether or not its agent lists it. */
export function engineModel(url: string, credential: string, botId: string, model: string) {
  return asOwner(url, credential, (client) => client.command("bot.update", { botId, model }));
}

/** Sets the task's own effort, as Task details does. */
export function engineTaskEffort(url: string, credential: string, key: string, effort: string) {
  return asOwner(url, credential, (client) =>
    client.command("task.model.set", { taskId: key, effort }),
  );
}

/** The bot's model, effort, fast mode and profile choice as the engine keeps them, read by its owner's client. */
export function engineBotSettings(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    const bot = client.bot(botId);
    if (bot === undefined) throw new Error("The engine has no such bot.");
    return { model: bot.model, effort: bot.effort, fast: bot.fast, usesProfile: bot.usesProfile };
  });
}

/** Sets the bot's rules, as its Rules page does; null clears them. */
export function engineSetBotRules(
  url: string,
  credential: string,
  botId: string,
  rules: { deny: string[]; writeOnly?: string[] } | null,
) {
  return asOwner(url, credential, (client) => client.command("bot.update", { botId, rules }));
}

/** The bot's rules as the engine keeps them, with their statuses; undefined for none. */
export function engineBotRules(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    return client.bot(botId)?.rules;
  });
}

/** Which other bots may not message the bot, as the engine keeps it; undefined for none. */
export function engineBotClosedTo(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    return client.bot(botId)?.closedTo;
  });
}

/** The bot's name as the engine keeps it, or null once the bot is removed. */
export function engineBotName(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    return client.state.bots.find((bot) => bot.id === botId)?.name ?? null;
  });
}

/** The agent the bot runs on as the engine keeps it, and whether it is set to ask before changes. */
export function engineBotAgent(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    const bot = client.bot(botId);
    return { agent: bot?.agent, permissions: bot?.permissions };
  });
}

/**
 * Where the bot works as the engine keeps it, a machine's id or null for the engine's computer, and
 * whether it still needs a subscription chosen there.
 */
export function engineWorksOn(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    const bot = client.bot(botId);
    return { worksOn: bot?.worksOn ?? null, needsSubscription: bot?.needsSubscription === true };
  });
}

/** The task's own model, effort and fast mode as the engine keeps them, each null for its bot's. */
export function engineTaskSettings(url: string, credential: string, botId: string, key: string) {
  return asOwner(url, credential, (client) =>
    settled(client, "the task", (state) => {
      const task = state.tasksByBot[botId]?.find((each) => each.key === key);
      return (
        task && {
          model: task.modelOverride ?? null,
          effort: task.effort ?? null,
          fast: task.fast?.from === "task" ? (task.fast.own ?? null) : null,
        }
      );
    }),
  );
}

/**
 * Where the task is as the engine keeps it: among its bot's tasks with its title, status and unread
 * mark, archived with its title, or gone.
 */
export function engineTaskPlace(url: string, credential: string, botId: string, key: string) {
  return asOwner(url, credential, async (client) => {
    const tasks = await settled(client, "the bot's tasks", (state) => state.tasksByBot[botId]);
    const listed = tasks.find((task) => task.key === key);
    if (listed !== undefined) {
      const { title, status, unread } = listed;
      return { place: "listed" as const, title, status, unread, pinned: listed.pinned === true };
    }
    const read = (await client.read("tasks.archived", { botId, limit: 50 })) as {
      tasks: { id: string; title: string }[];
    };
    const archived = read.tasks.find((task) => task.id === key);
    return archived === undefined
      ? { place: "gone" as const }
      : { place: "archived" as const, title: archived.title };
  });
}

/**
 * A task of the bot's whose second reply, `ENGINE_WORKING`, goes on until it is stopped: resolves
 * with its key once the bot works on it.
 */
export function engineWorking(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: "Plan the beds",
      label: null,
    });
    await session.apply({ type: "openSession", key });
    const status = (state: ClawtrateState) =>
      state.tasksByBot[botId]?.find((task) => task.key === key)?.status;
    await settled(client, "the first reply", (state) => status(state) === "done");
    await session.apply({
      type: "sendMessage",
      key,
      text: "And the next one?",
      mode: "auto",
      attachmentIds: [],
    });
    await settled(client, "the second reply to run", (state) => status(state) === "running");
    return key;
  });
}

/** Stops the task's running reply, as its owner does, and resolves once the task has stopped. */
export function engineStop(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    const run = await settled(client, "the running reply", (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "running"),
    );
    await session.apply({ type: "stopRun", key, runId: run.id });
    await settled(client, "the reply to stop", (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .some((task) => task.key === key && task.status !== "running"),
    );
  });
}

/**
 * A task of the bot's in which it handed over `HANDED`, as the owner asked in its second message:
 * resolves with its key once its bot's picture and file are both in it.
 */
export function engineHandedFiles(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: "Plan the beds",
      label: null,
    });
    await session.apply({ type: "openSession", key });
    const runs = (state: ClawtrateState) => state.transcripts[key]?.runs ?? [];
    await settled(client, "the first reply", (state) => runs(state)[0]?.state === "completed");
    await session.apply({
      type: "sendMessage",
      key,
      text: ENGINE_HAND_OVER,
      mode: "auto",
      attachmentIds: [],
    });
    await settled(client, "the handed-over picture and file", (state) => {
      const items = state.transcripts[key]?.items ?? [];
      return (
        items.some((item) => (item.pictures?.length ?? 0) > 0) &&
        items.some((item) => (item.files?.length ?? 0) > 0) &&
        runs(state)[1]?.state === "completed"
      );
    });
    return key;
  });
}

/**
 * The bot's main conversation, in which its agent made `ENGINE_MADE` and renamed itself
 * `ENGINE_RENAMED` (a bot makes a bot only there): resolves with its key once both lines are in it
 * and the turn has ended. The new bot's name and the new name are freed first, as `engineBots`
 * frees a name.
 */
export function engineMadeLines(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    await letAct(client, session, botId);
    for (const name of [ENGINE_MADE.name, ENGINE_RENAMED]) await freeName(client, session, name);
    const { key } = await settled(client, "the bot's main conversation", (state) =>
      state.tasksByBot[botId]?.find((task) => task.isMain),
    );
    await session.apply({ type: "openSession", key });
    await session.apply({
      type: "sendMessage",
      key,
      text: "Plan the trip",
      mode: "auto",
      attachmentIds: [],
    });
    const runs = (state: ClawtrateState) => state.transcripts[key]?.runs ?? [];
    await settled(client, "the first reply", (state) => runs(state)[0]?.state === "completed");
    await session.apply({
      type: "sendMessage",
      key,
      text: ENGINE_MAKE_AND_RENAME,
      mode: "auto",
      attachmentIds: [],
    });
    await settled(client, "the made and rename lines", (state) => {
      const kinds = (state.transcripts[key]?.items ?? []).map((item) => item.engineLine?.kind);
      return (
        kinds.includes("bot-made") &&
        kinds.includes("bot-renamed") &&
        runs(state)[1]?.state === "completed"
      );
    });
    return key;
  });
}

/**
 * A task of the bot's whose second message, sent from a phone, moved it to Garden Small and read
 * Codex's models again (`ENGINE_MOVE`): resolves with its key once both lines are in it and the turn
 * has ended.
 */
export function engineMovedLines(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    await letAct(client, session, botId);
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: "Plan the beds",
      label: null,
    });
    await session.apply({ type: "openSession", key });
    const runs = (state: ClawtrateState) => state.transcripts[key]?.runs ?? [];
    await settled(client, "the first reply", (state) => runs(state)[0]?.state === "completed");
    // Said on the person's phone, whose words may have a bot moved as the computer's may.
    await asPhone(url, credential, async (_phone, said) => {
      await said.apply({ type: "openSession", key });
      await said.apply({
        type: "sendMessage",
        key,
        text: ENGINE_MOVE,
        mode: "auto",
        attachmentIds: [],
      });
    });
    await settled(client, "the move and models lines", (state) => {
      const kinds = (state.transcripts[key]?.items ?? []).map((item) => item.engineLine?.kind);
      return (
        kinds.includes("runs-on-changed") &&
        kinds.includes("subscription-checked") &&
        runs(state)[1]?.state === "completed"
      );
    });
    return key;
  });
}

/**
 * A task of the bot's whose second message had it change its own job, instructions and Ask before
 * changes (`ENGINE_OWN_SETTINGS`): resolves with its key once the three lines are in it and the
 * turn has ended.
 */
export function engineOwnSettingLines(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    // Off, so the bot can also turn it on.
    await letAct(client, session, botId);
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: "Plan the beds",
      label: null,
    });
    await session.apply({ type: "openSession", key });
    const runs = (state: ClawtrateState) => state.transcripts[key]?.runs ?? [];
    await settled(client, "the first reply", (state) => runs(state)[0]?.state === "completed");
    await session.apply({
      type: "sendMessage",
      key,
      text: ENGINE_OWN_SETTINGS,
      mode: "auto",
      attachmentIds: [],
    });
    await settled(client, "the own-settings lines", (state) => {
      const lines = (state.transcripts[key]?.items ?? []).filter(
        (item) => item.engineLine?.kind === "bot-setting-changed",
      );
      return lines.length === 3 && runs(state)[1]?.state === "completed";
    });
    return key;
  });
}

/**
 * A task of the bot's whose second message had it think harder, turn off fast mode, which its owner
 * turned on first, and change when its one routine runs (`ENGINE_RUN_SETTINGS`): resolves with its
 * key once the three lines are in it and the turn has ended.
 */
export function engineRunSettingLines(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    await letAct(client, session, botId);
    const { gatewayId, target } = client.state.connection;
    await session.apply({ type: "setBotFastMode", botId, on: true, stamp: { gatewayId, target } });
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: "Plan the beds",
      label: null,
    });
    await session.apply({ type: "openSession", key });
    const runs = (state: ClawtrateState) => state.transcripts[key]?.runs ?? [];
    await settled(client, "the first reply", (state) => runs(state)[0]?.state === "completed");
    await session.apply({
      type: "sendMessage",
      key,
      text: ENGINE_RUN_SETTINGS,
      mode: "auto",
      attachmentIds: [],
    });
    await settled(client, "the effort, fast mode and routine lines", (state) => {
      const kinds = (state.transcripts[key]?.items ?? []).map((item) => item.engineLine?.kind);
      const lines = kinds.filter(
        (kind) => kind === "run-setting-changed" || kind === "routine-changed",
      );
      return lines.length === 3 && runs(state)[1]?.state === "completed";
    });
    return key;
  });
}

/**
 * A task of `fromId`'s whose second message had its agent send `ENGINE_PASSED` to the bot named
 * `to` with `message_bot`, and the task of `to`'s that it started, once that task's first reply
 * has ended. Who sent the message is read from the engine's record of it, as the owner's client
 * folds it: its sender, and the task it says it came from; and the task the sender's call started
 * (`opens`), from the engine's record of that call.
 */
export function engineMessagedBot(url: string, credential: string, fromId: string, to: string) {
  return asOwner(url, credential, async (client, session) => {
    await letAct(client, session, fromId);
    const { key } = await session.apply({
      type: "createTask",
      botId: fromId,
      text: "Plan the beds",
      label: null,
    });
    await session.apply({ type: "openSession", key });
    const runs = (state: ClawtrateState, at: string) => state.transcripts[at]?.runs ?? [];
    await settled(client, "the first reply", (state) => runs(state, key)[0]?.state === "completed");
    await session.apply({
      type: "sendMessage",
      key,
      text: `${ENGINE_PASS_ON} ${to}`,
      mode: "auto",
      attachmentIds: [],
    });
    await settled(client, "the passing on", (state) => runs(state, key)[1]?.state === "completed");
    const { id: toId } = await settled(client, `the bot named ${to}`, (state) =>
      state.bots.find((bot) => bot.name === to),
    );
    const { key: there } = await settled(client, `${to}'s new task`, (state) =>
      state.tasksByBot[toId]?.find((task) => !task.isMain),
    );
    await session.apply({ type: "openSession", key: there });
    const transcript = await settled(
      client,
      `${to}'s first reply`,
      (state) => runs(state, there)[0]?.state === "completed" && state.transcripts[there],
    );
    const received = transcript.interSession.map((each) => ({
      text: each.text,
      senderId: each.senderAgentId,
      fromTask: each.sourceSessionKey,
      // The item the message is drawn from: another bot's, never the person's.
      sender: transcript.items.find((item) => item.id === each.itemId)?.sender ?? null,
    }));
    // The engine's record of the sender's call: the task it says the call started, which the
    // sender's Messaged card opens.
    const opens = (client.record(key)?.items ?? []).flatMap((item) =>
      item.startedTaskId === undefined ? [] : [item.startedTaskId],
    );
    return { key, there, received, opens };
  });
}

/**
 * A task of the bot's in which its agent was asked for `ENGINE_SET_UP_SKILLS`: resolves with its key once
 * the engine wrote both kinds of its skill lines in it.
 */
export function engineSkills(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: ENGINE_SET_UP_SKILLS,
      label: null,
    });
    await session.apply({ type: "openSession", key });
    await settled(client, "the skill lines", (state) => {
      const kinds = (state.transcripts[key]?.items ?? []).map((item) => item.engineLine?.kind);
      return kinds.includes("skill-left") && kinds.includes("skills-left");
    });
    return key;
  });
}

/**
 * A task of the bot's whose one turn wrote the skill `LEARNED_SKILL`: resolves with its key once
 * the turn's learned-skill line is in it.
 */
export function engineLearnedSkill(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: ENGINE_LEARN_SKILL,
      label: null,
    });
    await session.apply({ type: "openSession", key });
    await settled(client, "the learned skill's line", (state) =>
      (state.transcripts[key]?.items ?? []).some(
        (item) => item.engineLine?.kind === "skill-learned",
      ),
    );
    return key;
  });
}

/**
 * Brings Pebble over from the made-up OpenClaw home in the folder `path` (`makeHome`), as its owner
 * does from a folder they chose, on Codex: resolves with Pebble's id once the import has ended.
 */
export function engineBroughtOver(url: string, credential: string, path: string) {
  return asOwner(url, credential, async (client, session) => {
    await settled(client, "the engine's bots", (state) => state.discovery.status === "ready");
    await freeName(client, session, "Pebble");
    const [home] = await session.apply({ type: "importHomes", path });
    const { bots } = await session.apply({ type: "importPreview", home: home!.id, path });
    const { importId } = await session.apply({
      type: "importStart",
      home: home!.id,
      path,
      bots: bots.filter((bot) => bot.name === "Pebble").map((bot) => bot.source),
      agent: "codex",
    });
    const end = Date.now() + SETTLE_MS;
    for (;;) {
      const result = await session.apply({ type: "importResult", importId: importId! });
      const botId = result.status === "done" ? result.bots[0]?.botId : null;
      if (botId) return botId;
      if (result.status !== "running" || Date.now() > end)
        throw new Error(`Pebble didn't come over: ${JSON.stringify(result)}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  });
}

/** The person's messages of a task as the engine serves them: words, files and links. */
export function engineSent(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    const items = await settled(
      client,
      "the task's history",
      (state) => state.transcripts[key]?.status === "ready" && state.transcripts[key]!.items,
    );
    return items
      .filter((item) => item.role === "user")
      .map((item) => ({
        text: item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
        files: (item.attachments ?? []).map((file) => file.fileName),
        links: (item.links ?? []).map((link) => link.key),
        ...(item.quotes?.length ? { quotes: item.quotes } : {}),
      }));
  });
}

/** Leaves the bot nothing open, as its owner does: skips its open questions and stops its turns. */
export function engineLeave(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client, session) => {
    await settled(client, "the bot's tasks", (state) => state.tasksByBot[botId]);
    for (const { key } of client.state.tasksByBot[botId] ?? []) {
      await session.apply({ type: "openSession", key });
      await settled(
        client,
        "the task's history",
        (state) => state.transcripts[key]?.status === "ready",
      );
      for (const { turnId, id, status, kind } of client.record(key)?.requests ?? [])
        if (status === "open" && kind === "question")
          await client.command("request.skip", { turnId, requestId: id });
    }
    await stopTurns(client, session, botId);
  });
}

/** The task's questions and approvals as the engine keeps them, once its history is read. */
export function engineRequests(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    await settled(
      client,
      "the task's history",
      (state) => state.transcripts[key]?.status === "ready",
    );
    return client.record(key)?.requests ?? [];
  });
}

/** Resolves once the task's turn has ended and left a question open, as its owner sees it. */
export function engineQuestionOpen(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    await settled(client, "an open question after the turn", (state) => {
      const record = client.record(key);
      return (
        state.transcripts[key]?.status === "ready" &&
        record?.requests.some((each) => each.status === "open") &&
        record.turns.every((turn) => turn.status !== "queued" && turn.status !== "running")
      );
    });
  });
}

/** Skips each question the task still has open, as its owner does, so none is left behind. */
export function engineSkipQuestions(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    await settled(
      client,
      "the task's history",
      (state) => state.transcripts[key]?.status === "ready",
    );
    for (const { turnId, id, status, kind } of client.record(key)?.requests ?? [])
      if (status === "open" && kind === "question")
        await client.command("request.skip", { turnId, requestId: id });
  });
}

/** The task's messages as the engine keeps them, each with whose it is and its emoji. */
export function engineReactions(url: string, credential: string, key: string) {
  return asOwner(url, credential, async (client, session) => {
    await session.apply({ type: "openSession", key });
    await settled(
      client,
      "the task's history",
      (state) => state.transcripts[key]?.status === "ready",
    );
    return (client.record(key)?.messages ?? []).map(({ role, text, reactions }) => ({
      role,
      text,
      reactions,
    }));
  });
}

/** The bot's picture file as the engine holds it, as a `data:` URL; null for none. */
export function enginePicture(url: string, credential: string, botId: string) {
  return asOwner(url, credential, async (client) => {
    const read = (await client.read("bot.picture", { botId })) as {
      file: string;
      bytes: string;
    } | null;
    return read === null ? null : `data:image/png;base64,${read.bytes}`;
  });
}

/** The link the computer's Clawtrate shows for a new code, made as the owner makes one. */
export function engineLink(
  url: string,
  credential: string,
  host = new URL(url).host,
): Promise<string> {
  return asOwner(url, credential, async (client) => {
    const { code } = (await client.call("device.code.create", { host })) as { code: string };
    return pairLink(host, code);
  });
}

/**
 * A link for a new code, as `engineLink` makes one, and when the engine says the code expires,
 * from the same answer (`expiresAt`, by the engine's clock): for a check that reports its timing.
 */
export function engineLinkExpiring(
  url: string,
  credential: string,
  host = new URL(url).host,
): Promise<{ link: string; expiresAt: number }> {
  return asOwner(url, credential, async (client) => {
    const { code, expiresAt } = (await client.call("device.code.create", { host })) as {
      code: string;
      expiresAt: number;
    };
    return { link: pairLink(host, code), expiresAt };
  });
}

/** A link to the engine whose code it never made, so it refuses it. */
export const refusedLink = (url: string): string =>
  pairLink(new URL(url).host, "ABCDEFGHIJKLMNOPQRST");

/** Removes every device the engine let in, as its owner does on the computer. */
export function revokeDevices(url: string, credential: string): Promise<number> {
  return asOwner(url, credential, async (client) => {
    const devices = (await client.read("devices.list", {})) as { id: string }[];
    for (const { id } of devices) await client.call("device.revoke", { deviceId: id });
    return devices.length;
  });
}
