// Get help on the engine (#1649): what the engine knows of why a bot may not answer
// (`help.check`), each fact in one fixed sentence, with its reason and where it came from. Nothing
// here asks a model or signs anything in; Check again has the engine look at the program again.
import type { HelpCheck, HelpCheckId, HelpOutcome, HelpState, HelpSubject } from "@clawtrate/core";
import type { FailureKind, HelpAnswer, HelpProgram } from "@clawtrate/engine/wire";
import { NotAvailable } from "../errors.ts";
import { AGENT_NAMES } from "../fold/agent-names.ts";
import type { Handlers } from "../session.ts";

const ENGINE_SOURCE = "The engine's answer to these checks.";
const LOOK_SOURCE = "The engine's last look at the program on its computer.";
const BOT_SOURCE = "The engine's record of this bot.";
const RUN_SOURCE = "The engine's record of this run.";
const COMPUTER_SOURCE = "What the engine knows of that computer now.";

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
): HelpCheck => ({ id, outcome, line, reason, source, words: null });

/** An engine from before these checks, on `computer`, as the app names the engine's computer. */
const olderEngineCheck = (computer: string): HelpCheck =>
  check(
    "engine",
    "problem",
    `${atStart(computer)} runs an older Clawtrate that can't do these checks. Update it, then choose Check again.`,
    "It answered that it doesn't know them.",
    ENGINE_SOURCE,
  );

/** The engine itself: whether this device reached it for these checks. */
const engineCheck = (reached: "answered" | "not-connected" | "no-answer"): HelpCheck =>
  reached === "answered"
    ? check(
        "engine",
        "ok",
        "Clawtrate is connected to your bots' engine.",
        "It answered these checks just now.",
        ENGINE_SOURCE,
      )
    : reached === "not-connected"
      ? check(
          "engine",
          "problem",
          "Clawtrate isn't connected to your bots' engine.",
          "Nothing else can be checked until it connects again. Clawtrate keeps trying on its own.",
          "This device's connection.",
        )
      : check(
          "engine",
          "unknown",
          "The engine didn't answer these checks.",
          "Choose Check again in a moment.",
          ENGINE_SOURCE,
        );

function programCheck({ agent, state, version, signInCommand }: HelpProgram): HelpCheck {
  const name = AGENT_NAMES[agent];
  const found = version === undefined ? "" : ` The engine found version ${version}.`;
  switch (state) {
    case "ready":
      return check(
        "program",
        "ok",
        `${name} is installed and signed in.`,
        `Bots on it can answer.${found}`,
        LOOK_SOURCE,
      );
    case "not-signed-in":
      return check(
        "program",
        "problem",
        `${name} is signed out on the engine's computer.`,
        signInCommand === null
          ? "Sign in to it on that computer, then choose Check again."
          : `Run ${signInCommand} in Terminal on that computer to sign in, then choose Check again.`,
        LOOK_SOURCE,
      );
    case "not-found":
      return check(
        "program",
        "problem",
        `${name} isn't installed on the engine's computer.`,
        "Bots on it can't answer until it is.",
        LOOK_SOURCE,
      );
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
): HelpCheck {
  if (subscription === null)
    return check(
      "subscription",
      "problem",
      "This bot's subscription is gone from the engine.",
      "Choose another one in the bot's settings.",
      BOT_SOURCE,
    );
  const { name, homeChanged, out } = subscription;
  if (homeChanged)
    return check(
      "subscription",
      "problem",
      `${name}'s folder moved or changed, so nothing starts on it.`,
      "Confirm the folder in Settings, then choose Check again.",
      BOT_SOURCE,
    );
  if (out !== null)
    return check(
      "subscription",
      "problem",
      `${name} is at its usage limit.`,
      out.until === null
        ? "Its program didn't say when the limit resets."
        : `It resets ${resetTime(out.until)}. Bots on it answer again after that.`,
      BOT_SOURCE,
    );
  return check(
    "subscription",
    "ok",
    `${name} isn't at a usage limit.`,
    "No run on it stopped at a limit that hasn't reset.",
    BOT_SOURCE,
  );
}

/** A failed run's line, naming the bot's program. */
const failed = (kind: FailureKind, name: string): string =>
  ({
    busy: `${name} was busy and didn't take this run.`,
    "usage-limit": "This run stopped at a usage limit.",
    "not-found": `${name} wasn't on the engine's computer for this run.`,
    "not-signed-in": `${name} was signed out for this run.`,
    "process-ended": `${name} ended in the middle of this run.`,
    "engine-restarted": "The engine restarted during this run.",
    "model-refused": `${name} wouldn't run this bot's model.`,
    "home-changed": "This run didn't start because its subscription's folder had changed.",
    "auth-required": "The model this run tried needs you to sign in to its provider.",
    "choice-needed": "This run didn't start because its subscription needs a model chosen.",
    "machine-away":
      "This run's machine disconnected, and the engine couldn't confirm how it ended.",
    other: `This run failed, and ${name} didn't say why.`,
  })[kind];

function attemptCheck(turn: NonNullable<HelpAnswer["turn"]>, name: string): HelpCheck {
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
  return check(
    "attempt",
    "problem",
    failed(turn.failureKind ?? "other", name),
    "The engine recorded this when the run ended.",
    RUN_SOURCE,
  );
}

/** The other computer a bot works on, and its program there, which this engine doesn't look at. */
function elsewhereChecks(
  { name, connected }: NonNullable<NonNullable<HelpAnswer["bot"]>["computer"]>,
  program: HelpProgram | undefined,
): HelpCheck[] {
  return [
    connected
      ? check("computer", "ok", `${name} is connected.`, "Its runs start there.", COMPUTER_SOURCE)
      : check(
          "computer",
          "problem",
          `This bot works on ${name}, which isn't connected.`,
          "Its runs wait until it connects again.",
          COMPUTER_SOURCE,
        ),
    ...(program
      ? [
          check(
            "program",
            "unknown",
            `Clawtrate can't check ${AGENT_NAMES[program.agent]} on ${name} from here.`,
            "Its runs there use that computer's own program.",
            BOT_SOURCE,
          ),
        ]
      : []),
  ];
}

/** The checks for an engine's answer, in the order the panel shows them. */
export function engineHelpChecks(answer: HelpAnswer): HelpCheck[] {
  const { bot, turn } = answer;
  const [program] = answer.agents;
  // A bot on another computer runs there, on its sign-in: none of this one's is said for it.
  const elsewhere = bot?.computer;
  return [
    engineCheck("answered"),
    ...(elsewhere ? elsewhereChecks(elsewhere, program) : answer.agents.map(programCheck)),
    ...(bot && !elsewhere ? [subscriptionCheck(bot.subscription)] : []),
    ...(bot
      ? [
          bot.folderMissing
            ? check(
                "folder",
                "problem",
                "This bot's folder is missing.",
                "The engine can't start its runs until the folder is back.",
                BOT_SOURCE,
              )
            : check(
                "folder",
                "ok",
                "This bot's folder is in place.",
                "Its instructions, memory and skills are there for its runs.",
                BOT_SOURCE,
              ),
        ]
      : []),
    // Asked about a bot, the one program listed is its.
    ...(turn && program ? [attemptCheck(turn, AGENT_NAMES[program.agent])] : []),
  ];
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
            (answer) => engineHelpChecks(answer as HelpAnswer),
            (error: unknown) => [
              olderEngine(error)
                ? olderEngineCheck(client.state.connection.computer ?? "this computer")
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
