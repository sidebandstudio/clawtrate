// Get help on the engine (#1649): what the engine knows of why a bot may not answer
// (`help.check`), each fact in one fixed sentence, with its reason and where it came from. Nothing
// here asks a model or signs anything in; Check again has the engine look at the program again.
import {
  type Bot,
  chatsOwnModel,
  type ClawtrateState,
  type ConnectionState,
  DEFAULT_MODEL,
  folderWords,
  type HelpCheck,
  type HelpCheckId,
  type HelpFix,
  type HelpOutcome,
  type HelpState,
  type HelpSubject,
  parseModelRef,
} from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { programNameOf } from "@clawtrate/engine/subscription-name";
import type { FailureKind, HelpAnswer, HelpProgram } from "@clawtrate/engine/wire";
import { NotAvailable } from "../errors.ts";
import { AGENT_NAMES } from "../fold/agent-names.ts";
import type { Handlers } from "../session.ts";

const ENGINE_SOURCE = "The engine's answer to these checks.";
const LOOK_SOURCE = "The engine's last look at the program on its computer.";
const BOT_SOURCE = "The engine's record of this bot.";
const RUN_SOURCE = "The engine's record of this run.";
const COMPUTER_SOURCE = "What the engine knows of that computer now.";
const SPACE_SOURCE = "The engine's look at the free space on its computer.";
/** Where a program's state on another computer came from: never a look made just now. */
const thereSource = (computer: string) => `What ${computer} last said of its programs.`;
const THERE_REASON = "Its runs there use that computer's own program.";

/** In place of a repair a person without `manage` can't make. */
const NOT_YOURS = "Only someone who can change this bot's settings can fix this.";
/** In place of a repair only that computer can make. */
const fixOn = (computer: string): string => `Fix this on ${computer}.`;

/** Who reads the checks: what each repair needs of them, and the engine's computer's name. */
export interface HelpViewer {
  /** The engine's computer as the app names it: "this Mac", its name, or "your bots' computer". */
  computer: string;
  /** The connection may change bots and the engine (`manage`). */
  manage: boolean;
  /** The engine's computer isn't theirs to change (`cantRunComputer`): no sign-in and no install. */
  cantRunComputer?: true;
  /** The owner's own app (`owner`): only it confirms a moved folder. */
  owner: boolean;
}

/** The engine's computer in a sentence. Only on that computer itself is it ever "this computer". */
const engineComputer = ({
  computer,
  scopes,
}: Pick<ConnectionState, "computer" | "scopes">): string =>
  computer === undefined || (computer === "this computer" && !scopes.includes("owner"))
    ? "your bots' computer"
    : computer;

export const helpViewer = (
  connection: Pick<ConnectionState, "computer" | "canManage" | "cantRunComputer" | "scopes">,
): HelpViewer => ({
  computer: engineComputer(connection),
  manage: connection.canManage,
  ...(connection.cantRunComputer && { cantRunComputer: true }),
  owner: connection.scopes.includes("owner"),
});

/** A repair this person can make, as the app's own button elsewhere, or what is said instead. */
const repair = (
  fix: HelpFix,
  allowed: boolean,
  instead: string,
  account?: string,
): Pick<HelpCheck, "fix" | "account" | "instead"> =>
  allowed ? { fix, ...(account !== undefined && { account }) } : { instead };

/** Whether the engine doesn't have `help.check`: one from before it (0.2.153). */
const olderEngine = (error: unknown): boolean => error instanceof NotAvailable;

/** A computer's name at the head of a sentence: "This Mac"; a name as it is. */
const atStart = (name: string): string =>
  name.replace(/^(this|your) /, (word) => word[0]!.toUpperCase() + word.slice(1));

const check = (
  id: HelpCheckId,
  outcome: HelpOutcome,
  line: string,
  reason: string,
  source: string,
  failureKind?: string,
): HelpCheck => ({
  id,
  outcome,
  line,
  reason,
  source,
  words: null,
  ...(failureKind && { failureKind }),
});

/** An engine from before these checks, on `computer`, as the app names the engine's computer. */
export const olderEngineCheck = (computer: string): HelpCheck =>
  check(
    "engine",
    "problem",
    `${atStart(computer)} runs an older Clawtrate that can't do these checks. Update it, then choose Check again.`,
    "It answered that it doesn't know them.",
    ENGINE_SOURCE,
    "older-engine",
  );

/** The engine itself: whether this device reached it for these checks. */
export const engineCheck = (reached: "answered" | "not-connected" | "no-answer"): HelpCheck =>
  reached === "not-connected"
    ? {
        ...check(
          "engine",
          "problem",
          "Clawtrate isn't connected to your bots' engine.",
          // Whether it keeps trying is the panel's to say: only the window knows the host's wait.
          "Nothing else can be checked until it connects again.",
          "This device's connection.",
          reached,
        ),
        // Anyone may reconnect: the window's own Reconnect, or Restart engine for its own engine.
        fix: "reconnect",
      }
    : reached === "answered"
      ? check(
          "engine",
          "ok",
          "Clawtrate is connected to your bots' engine.",
          "It answered these checks just now.",
          ENGINE_SOURCE,
        )
      : check(
          "engine",
          "unknown",
          "The engine didn't answer these checks.",
          "Choose Check again in a moment.",
          ENGINE_SOURCE,
          reached,
        );

/** A program on the engine's computer; `account`, the subscription its sign-in or install is for. */
function programCheck(
  { agent, state, version, doesntStart, launcherRefused }: HelpProgram,
  viewer: HelpViewer,
  account: string,
): HelpCheck {
  const name = AGENT_NAMES[agent];
  const { computer, manage } = viewer;
  const repairs = manage && viewer.cantRunComputer !== true;
  const instead = manage ? fixOn(computer) : NOT_YOURS;
  const found = version === undefined ? "" : ` The engine found version ${version}.`;
  if (doesntStart)
    return {
      ...check(
        "program",
        "problem",
        `${name} is installed on ${computer}, but it doesn't start.`,
        "Bots on it can't answer until it's installed again.",
        LOOK_SOURCE,
      ),
      ...repair("install", repairs, instead, account),
    };
  switch (state) {
    case "ready":
      return check(
        "program",
        "ok",
        `${name} is installed and signed in.`,
        `Bots on it can answer.${found}`,
        LOOK_SOURCE,
      );
    case "needs-plan":
      return check(
        "program",
        "problem",
        `${name} is signed in on ${computer} but needs a paid plan.`,
        "Bots on it can't answer without one.",
        LOOK_SOURCE,
      );
    case "not-signed-in":
      return {
        ...check(
          "program",
          "problem",
          `${name} is signed out on ${computer}.`,
          "Bots on it can't answer until it's signed in.",
          LOOK_SOURCE,
        ),
        ...repair("sign-in", repairs, instead, account),
      };
    case "not-found":
      return {
        ...check(
          "program",
          "problem",
          launcherRefused
            ? `Clawtrate can't start ${name} on ${computer}.`
            : `${name} isn't installed on ${computer}.`,
          launcherRefused
            ? "Bots on it can't answer until there's a copy Clawtrate can start."
            : "Bots on it can't answer until it is.",
          LOOK_SOURCE,
        ),
        ...repair("install", repairs, instead, account),
      };
    case "looking":
      return check(
        "program",
        "waiting",
        `The engine is looking at ${name} now.`,
        "Choose Check again in a moment.",
        LOOK_SOURCE,
      );
    case "unchecked":
      return check(
        "program",
        "unknown",
        `The engine hasn't looked at ${name} yet.`,
        "Choose Check again in a moment.",
        LOOK_SOURCE,
      );
    case "unknown":
      return check(
        "program",
        "unknown",
        `The engine couldn't tell whether ${name} is ready.`,
        "Its last look gave no clear answer.",
        LOOK_SOURCE,
      );
  }
}

const resetTime = (at: number): string =>
  new Date(at).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });

function subscriptionCheck(
  subscription: NonNullable<HelpAnswer["bot"]>["subscription"],
  viewer: HelpViewer,
  agent: HelpProgram["agent"] | undefined,
): HelpCheck {
  const change = repair("subscription", viewer.manage, NOT_YOURS);
  if (subscription === null)
    return {
      ...check(
        "subscription",
        "problem",
        "This bot's subscription is gone from the engine.",
        "This bot needs another subscription before it can answer.",
        BOT_SOURCE,
        "gone",
      ),
      ...change,
    };
  const { id, homeChanged, out } = subscription;
  // Its one name, as Providers and `check_bot` have it: the agent's own goes by its program.
  const name =
    agent === undefined
      ? subscription.name
      : programNameOf(agent, id === agent ? null : subscription.name);
  if (homeChanged)
    return {
      ...check(
        "subscription",
        "problem",
        `${name}'s folder moved or changed, so nothing starts on it.`,
        "Only the owner can confirm that the folder still belongs to this subscription.",
        BOT_SOURCE,
        "home-changed",
      ),
      // Only the owner's own app confirms a folder; someone who manages does it on that computer.
      ...(viewer.owner && agent !== undefined
        ? { fix: "confirm-folder" as const, account: `${agent}:${id}` }
        : { instead: viewer.manage ? fixOn(viewer.computer) : NOT_YOURS }),
    };
  if (out !== null)
    return {
      ...check(
        "subscription",
        "problem",
        `${name} is at its usage limit.`,
        out.until === null
          ? "Its program didn't say when the limit resets."
          : `It resets ${resetTime(out.until)}. Bots on it answer again after that.`,
        BOT_SOURCE,
        "usage-limit",
      ),
      ...change,
    };
  return check(
    "subscription",
    "ok",
    `${name} isn't at a usage limit.`,
    "No run on it stopped at a limit that hasn't reset.",
    BOT_SOURCE,
  );
}

/**
 * A failed run's line, naming the bot's program and the computer the run was on. `chats`: its chat
 * has a model of its own, which the run went by.
 */
const failed = (kind: FailureKind, name: string, computer: string, chats: boolean): string =>
  ({
    busy: `${name} was busy and didn't take this run.`,
    "usage-limit": "This run stopped at a usage limit.",
    "not-found": `${name} wasn't on ${computer} for this run.`,
    "not-signed-in": `${name} was signed out for this run.`,
    "process-ended": `${name} ended in the middle of this run.`,
    "engine-restarted": "The engine restarted during this run.",
    "model-refused": `${name} wouldn't run this ${chats ? "chat" : "bot"}'s model.`,
    "home-changed": "This run didn't start because its subscription's folder had changed.",
    "auth-required": "The model this run tried needs you to sign in to its provider.",
    "choice-needed": "This run didn't start because its subscription needs a model chosen.",
    "machine-away":
      "This run's machine disconnected, and the engine couldn't confirm how it ended.",
    other: `This run failed, and ${name} didn't say why.`,
  })[kind];

/** The runs that another model, or one chosen at last, lets start: the bot's own model menu. */
const NEEDS_MODEL: ReadonlySet<FailureKind | null> = new Set(["model-refused", "choice-needed"]);

/** `elsewhere`: the bot works on another computer now. */
function attemptCheck(
  turn: NonNullable<HelpAnswer["turn"]>,
  name: string,
  viewer: HelpViewer,
  elsewhere: boolean,
  chats: boolean,
): HelpCheck {
  if (turn.status === "finished")
    return check("attempt", "ok", "This run finished.", "The engine recorded its end.", RUN_SOURCE);
  if (turn.status === "stopped")
    return check(
      "attempt",
      "note",
      "This run was stopped.",
      "The engine recorded its end.",
      RUN_SOURCE,
    );
  if (turn.status !== "failed")
    return check(
      "attempt",
      "waiting",
      "This run is still going.",
      "Choose Check again once it ends.",
      RUN_SOURCE,
    );
  // An engine from before it said where the run was: where the bot works now.
  const computer =
    turn.computer ?? ((turn.elsewhere ?? elsewhere) ? "the other computer" : viewer.computer);
  const kind = turn.failureKind ?? "other";
  const line = failed(kind, name, computer, chats);
  return {
    ...check(
      "attempt",
      "problem",
      line,
      "The engine recorded this when the run ended.",
      RUN_SOURCE,
      kind,
    ),
    ...((kind === "other" || !line) && { unexplained: true as const }),
    ...(NEEDS_MODEL.has(turn.failureKind) && repair("model", viewer.manage, NOT_YOURS)),
  };
}

/** The bot's program on the other computer it works on, as that computer last said it. */
function thereProgram(
  computer: NonNullable<NonNullable<HelpAnswer["bot"]>["computer"]>,
  program: HelpProgram,
): HelpCheck {
  const name = AGENT_NAMES[program.agent];
  const said = thereSource(computer.name);
  // Only that computer signs in or installs its own program.
  const there = { instead: fixOn(computer.name) };
  switch (computer.program) {
    case "ready":
      return check("program", "ok", `${name} is installed and signed in.`, THERE_REASON, said);
    case "needs-plan":
      return check(
        "program",
        "problem",
        `${name} needs a paid plan on ${computer.name}.`,
        THERE_REASON,
        said,
      );
    case "not-signed-in":
      return {
        ...check(
          "program",
          "problem",
          `${name} is signed out on ${computer.name}.`,
          THERE_REASON,
          said,
        ),
        ...there,
      };
    case "not-found":
      return {
        ...check(
          "program",
          "problem",
          `${name} isn't installed on ${computer.name}.`,
          THERE_REASON,
          said,
        ),
        ...there,
      };
    default:
      return check(
        "program",
        "unknown",
        `Clawtrate can't check ${name} on ${computer.name} from here.`,
        THERE_REASON,
        BOT_SOURCE,
      );
  }
}

/** The other computer a bot works on, and its program there, which this engine doesn't look at. */
function elsewhereChecks(
  bot: NonNullable<HelpAnswer["bot"]>,
  program: HelpProgram | undefined,
  twoConnected: boolean,
): HelpCheck[] {
  const { computer } = bot;
  // Told only that it works elsewhere, not where: nothing of that computer can be said.
  if (computer === undefined)
    return program
      ? [
          {
            ...check(
              "program",
              "unknown",
              `This bot works on another computer. You can't check ${AGENT_NAMES[program.agent]} there from this device.`,
              THERE_REASON,
              BOT_SOURCE,
            ),
            agent: program.agent,
          },
        ]
      : [];
  const { name, connected } = computer;
  return [
    twoConnected
      ? check(
          "computer",
          "problem",
          `Two computers have connected as ${name}, where this bot works.`,
          "Its runs wait until you choose one in Settings › Computers.",
          COMPUTER_SOURCE,
          "two-computers",
        )
      : connected
        ? check("computer", "ok", `${name} is connected.`, "Its runs start there.", COMPUTER_SOURCE)
        : check(
            "computer",
            "problem",
            `This bot works on ${name}, which isn't connected.`,
            "Its runs wait until it connects again.",
            COMPUTER_SOURCE,
            "machine-away",
          ),
    ...(program
      ? [
          {
            ...thereProgram(computer, program),
            agent: program.agent,
            failureKind: computer.program ?? "unknown",
          },
        ]
      : []),
  ];
}

/** The engine's computer's free space, where the engine said it. */
const spaceCheck = (low: boolean, computer: string): HelpCheck =>
  low
    ? check(
        "space",
        "problem",
        `${atStart(computer)} is almost out of space.`,
        "Bots' files and updates may not fit. Free up some space there, then choose Check again.",
        SPACE_SOURCE,
      )
    : check(
        "space",
        "ok",
        `${atStart(computer)} has room for the bots' work.`,
        "Bots' files and updates fit.",
        SPACE_SOURCE,
      );

/**
 * Whether two computers have connected as the one `botId` works on, as the shell says: only where that
 * is the one the engine's answer names, as it is shown, since a bot can be moved between the two.
 */
export function worksOnTwo(
  { bots, workMachines }: Pick<ClawtrateState, "bots" | "workMachines">,
  botId: string | undefined,
  named: string | undefined,
): boolean {
  const on = bots.find((bot) => bot.id === botId)?.worksOn;
  const machine = workMachines?.find((each) => each.id === on);
  if (machine?.twoConnected !== true || named === undefined) return false;
  // As it is shown, or whole where another computer would read the same.
  return named === machine.name || named === shownComputer(machine.name);
}

/**
 * The checks for an engine's answer, in the order the panel shows them, each repair as `viewer`
 * may make it: the engine, the bot's computer (`twoConnected`: `worksOnTwo`), its program, its
 * subscription, its folder, the engine's computer's space, and the run. `shown` is the bot as this
 * person's app has it: only from there comes the path of a missing folder, as its chat says it.
 */
export function engineHelpChecks(
  answer: HelpAnswer,
  viewer: HelpViewer,
  shown?: Pick<Bot, "name" | "missingFolder">,
  {
    chatsModel = false,
    twoConnected = false,
  }: { chatsModel?: boolean; twoConnected?: boolean } = {},
): HelpCheck[] {
  const { bot, turn } = answer;
  const [program] = answer.agents;
  const putBack = folderWords(shown)?.reason;
  // A bot on another computer runs there, on its sign-in: none of this one's is said for it.
  const elsewhere = bot !== undefined && (bot.elsewhere === true || bot.computer !== undefined);
  // The subscription a program's sign-in or install is for: the bot's, else the agent's own.
  const accountOf = (agent: HelpProgram["agent"]) => `${agent}:${bot?.subscription?.id ?? agent}`;
  return [
    engineCheck("answered"),
    ...(bot && elsewhere
      ? elsewhereChecks(bot, program, twoConnected)
      : answer.agents.map((each) => ({
          ...programCheck(each, viewer, accountOf(each.agent)),
          agent: each.agent,
          ...(each.version !== undefined && { version: each.version }),
          failureKind: each.state,
        }))),
    ...(bot && !elsewhere ? [subscriptionCheck(bot.subscription, viewer, program?.agent)] : []),
    ...(bot
      ? [
          bot.folderMissing
            ? {
                ...check(
                  "folder",
                  "problem",
                  "This bot's folder is missing.",
                  "The engine can't start its runs until the folder is back.",
                  BOT_SOURCE,
                ),
                ...(putBack !== undefined && { instead: putBack }),
              }
            : check(
                "folder",
                "ok",
                "This bot's folder is in place.",
                "Its instructions, memory and skills are there for its runs.",
                BOT_SOURCE,
              ),
        ]
      : []),
    // Room here is nothing to say of a bot that works elsewhere; too little of it is.
    ...(answer.lowOnSpace === undefined || (elsewhere && !answer.lowOnSpace)
      ? []
      : [spaceCheck(answer.lowOnSpace, viewer.computer)]),
    // Asked about a bot, the one program listed is its.
    ...(turn && program
      ? [attemptCheck(turn, AGENT_NAMES[program.agent], viewer, elsewhere, chatsModel)]
      : []),
  ];
}

/**
 * Whether the run was refused the model its bot is on now, which isn't its chat's own: a chat may
 * have been given one of its own since.
 */
function refusedBotsModel(state: ClawtrateState, subject: HelpSubject | null) {
  const { key = "", runId } = subject?.run ?? {};
  const error = state.transcripts[key]?.runs.find((each) => each.id === runId)?.error;
  const its = state.accounts.bindings.find((each) => each.botId === subject?.botId);
  const chat = state.tasksByBot[subject?.botId ?? ""]?.find((each) => each.key === key);
  const refused = error?.choice ?? DEFAULT_MODEL;
  return (
    error?.kind === "model-refused" &&
    refused === its?.model &&
    refused !== parseModelRef(chat?.modelOverride ?? "")?.model
  );
}

export const HELP_COMMANDS = {
  async helpCheck(command, { client, clock }) {
    const held = client.state.help;
    // Check again names no subject: it checks what the panel was opened about, after the engine
    // looks at the program again. Opening the panel answers from the last look.
    const subject: HelpSubject | null = command.subject ?? held?.subject ?? null;
    const fresh = command.subject === undefined && held != null;
    const checking: HelpState = {
      status: "checking",
      origin: { gatewayId: null, target: client.state.connection.target },
      checks: held?.checks ?? [],
      repair: null,
      checkedAt: held?.checkedAt ?? null,
      subject,
      attempts: [],
    };
    client.store.update((state) => ({ ...state, help: checking }));
    const reading = client.readNow("help.check", {
      ...(subject && { botId: subject.botId }),
      ...(subject?.run && { turnId: subject.run.runId }),
      ...(fresh && { fresh: true }),
    });
    const checks =
      reading === null
        ? [engineCheck("not-connected")]
        : await reading.then(
            (answer) =>
              engineHelpChecks(
                answer as HelpAnswer,
                helpViewer(client.state.connection),
                client.state.bots.find((each) => each.id === subject?.botId),
                {
                  chatsModel:
                    chatsOwnModel(client.state, subject?.botId, subject?.run?.key) &&
                    !refusedBotsModel(client.state, subject),
                  twoConnected: worksOnTwo(
                    client.state,
                    subject?.botId,
                    (answer as HelpAnswer).bot?.computer?.name,
                  ),
                },
              ),
            (error: unknown) => [
              olderEngine(error)
                ? olderEngineCheck(engineComputer(client.state.connection))
                : engineCheck("no-answer"),
            ],
          );
    // Closed, or opened again, while the engine answered: this answer is for no panel shown.
    if (client.state.help !== checking) return;
    client.store.update((state) => ({
      ...state,
      help: { ...checking, status: "ready", checks, checkedAt: clock.now() },
    }));
  },
  async helpClose(_command, { client }) {
    client.store.update((state) => ({ ...state, help: null }));
  },
} satisfies Handlers;
