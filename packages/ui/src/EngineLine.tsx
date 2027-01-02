// A line the engine wrote in a task (`engineLine`), drawn in place from its fields: a quiet
// centred line that wraps, a path in the code face, a name in quotes, neither a link.
// A bot's own lines (one it made, its own rename, a change it made to Settings or to a routine) are
// notes with their buttons (`MadeLine`, `OwnRenameLine`, `RunsOnLine`, `AddedLine`,
// `SubscriptionLine`, `SettingLine`, `AskingOffLine`, `RoutineLine`); a skill it learned is a tool row with Undo (`SkillLine`); a brief
// it proposed is a card to turn on (`BriefProposal`), a bot team one to review (`TeamProposal`),
// and a bot one to set up (`BotProposal`);
// what others changed of the bot is a quiet line to press (`BotChangedLine`), and where the bot moved
// here from a note that opens its Settings (`BotMovedLine`).
import type { BotChangedPart, EngineLine as Line, MissedRun } from "@clawtrate/core";
import { botMovedLine } from "@clawtrate/engine/ask-words";
import { awayLine } from "./background-engine.ts";
import { botChangedWords, thingsIn } from "./bots/changed-words.ts";
import { OwnRenameLine } from "./bots/NameLine.tsx";
import { MadeLine } from "./bots/NewBotLine.tsx";
import { providerName, untilWords } from "./bots/runs-on-words.ts";
import {
  AddedLine,
  AskingOffLine,
  RunsOnLine,
  SettingLine,
  SubscriptionLine,
} from "./bots/SettingLine.tsx";
import { type BotSettingsPart, requestBotSettings } from "./bots/settings-request.ts";
import { SkillLine } from "./bots/SkillLine.tsx";
import { BotProposal } from "./bots/BotProposal.tsx";
import { TeamProposal } from "./bots/TeamProposal.tsx";
import { useNowUntil } from "./bots/UsedUp.tsx";
import { BriefProposal } from "./brief/Proposal.tsx";
import { useContext } from "react";
import { googleBotRow, OpenSettings } from "./settings-close.ts";
import { useBridge, useClawtrateSelector, useClawtrateState } from "./bridge.tsx";
import { useCardEnv, useMinuteClock } from "./cards/context.tsx";
import { machineName } from "./format.ts";
import { ChevronIcon } from "./icons.tsx";
import { RoutineLine } from "./routines/RoutineLine.tsx";
import { RunMissed } from "./routines/RunMissed.tsx";
import { missedRunWords } from "./routines/schedule.ts";
import {
  branchWords,
  accountsEndedWords,
  engineLineWords,
  freshStartWords,
} from "./engine-lines.ts";

/**
 * What others changed of the bot since its owner was last told: pressing it opens what was changed,
 * or the bot's Settings, where each change is named, when there are several or it is gone.
 */
function BotChangedLine({
  line,
  bot,
}: {
  line: Extract<Line, { kind: "bot-changed" }>;
  bot: string;
}) {
  const now = useMinuteClock();
  const open = () => {
    const { runs } = line;
    const [only] = [...line.changes, ...(runs?.changes ?? [])];
    if (only === undefined || thingsIn(line) + (runs ? thingsIn(runs) : 0) !== 1)
      return requestBotSettings(line.botId, "settings");
    // Gone since: the list it was in says so.
    const gone = only.removed === true;
    const part = gone && only.what === "skill" ? "settings" : CHANGED_OPENS[only.what];
    requestBotSettings(line.botId, part, gone ? undefined : only.name);
  };
  // The arrow stays beside the last word where the line wraps.
  const words = botChangedWords(line, bot, now);
  const last = words.lastIndexOf(" ") + 1;
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      <button type="button" className="engine-line-open" onClick={open}>
        {words.slice(0, last)}
        <span>
          {words.slice(last)}
          <ChevronIcon />
        </span>
      </button>
    </p>
  );
}

/** The bot moved here from another computer: as what came with it, its Settings are one press away. */
function BotMovedLine({ line, bot }: { line: Extract<Line, { kind: "bot-moved" }>; bot: string }) {
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label={`${bot}'s move`}
      data-testid="engine-line"
    >
      <p className="name-line-words">{botMovedLine(bot, line)}</p>
      <div className="name-line-actions">
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => requestBotSettings(line.botId, "settings")}
        >
          Bot settings
        </button>
      </div>
    </section>
  );
}

/** Where a changed thing is, in the bot's Settings. */
const CHANGED_OPENS: Record<BotChangedPart["what"], BotSettingsPart> = {
  instructions: "instructions",
  job: "job",
  memory: "memory",
  skill: "skill",
  file: "knowledge",
  rules: "rules",
  allowed: "rules",
  asking: "ask-first",
};

export function MissedRunLine({
  line,
  text,
  announce,
}: {
  line: MissedRun;
  /** The engine's own words, which name the computer that wasn't connected. */
  text?: string;
  announce: (text: string) => void;
}) {
  const { connection } = useCardEnv();
  const now = useMinuteClock();
  const accounts = useClawtrateSelector((state) => state.accounts.accounts);
  const { plan } = line;
  const account = plan && accounts.find((each) => each.subscription === plan.id);
  const ahead = useNowUntil([plan?.until]) < (plan?.until ?? 0);
  const words =
    line.kind === "routine-away"
      ? (text ?? null)
      : missedRunWords(
          line,
          now,
          awayLine(connection, line.why),
          plan && {
            plan: account ? providerName(account, accounts) : plan.name,
            // The clock alone on the day it was due, however much later the line is read.
            until: untilWords(plan.until, line.dueAt ?? now),
            still: ahead && account?.out?.skips === true,
          },
        );
  if (words === null) return null;
  return (
    <RunMissed line={line} announce={announce}>
      {words}
    </RunMissed>
  );
}

/** Words that ended a bot's use of the owner's accounts here, naming where a device is marked. */
function AccountsEndedLine({
  line,
  bot,
}: {
  line: Extract<Line, { kind: "accounts-ended" }>;
  bot: string;
}) {
  const { connection } = useCardEnv();
  const machine = machineName(connection);
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      {accountsEndedWords(line, bot, machine, connection.otherComputer?.here ?? machine)}
    </p>
  );
}

function BranchLine({ line }: { line: Extract<Line, { kind: "branched-from" }> }) {
  const { bot, openTask } = useCardEnv();
  const words = branchWords(line);
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      {words.before}
      {line.state === "open" && bot && openTask ? (
        <button
          type="button"
          className="link-button"
          onClick={() => openTask(bot.id, line.taskId, { messageId: line.messageId })}
        >
          {words.title}
        </button>
      ) : (
        words.title
      )}
      {words.after}
    </p>
  );
}

function GoogleAccess({
  line,
  bot,
}: {
  line: Extract<Line, { kind: "google-access" }>;
  bot: string;
}) {
  const { connection, bot: who } = useCardEnv();
  const bridge = useBridge();
  const open = useContext(OpenSettings);
  const owner = connection.scopes.includes("owner") && !connection.onlyReads;
  const available = (state: ReturnType<typeof bridge.getState>) => {
    const now = state.connection;
    return (
      owner &&
      open &&
      now.engine &&
      now.googleAccounts !== false &&
      now.status === "connected" &&
      !now.onlyReads &&
      now.scopes.includes("owner") &&
      now.gatewayId === connection.gatewayId &&
      now.target === connection.target &&
      now.hello === connection.hello &&
      who?.id === line.botId &&
      who.botSequence === line.botSequence &&
      state.bots.some((b) => b.id === line.botId && b.botSequence === line.botSequence) &&
      ((now.google?.groups.length ?? 0) > 0 || (state.connections?.accounts.length ?? 0) > 0)
    );
  };
  // Read whole: what the card holds can change after the state did.
  const choose = available(useClawtrateState());
  return (
    <section className="card request" data-testid="google-access" aria-label="Google access">
      <p className="request-summary">{bot} needs access to Google for this.</p>
      {choose ? (
        <div className="request-actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            onClick={() => {
              if (available(bridge.getState()))
                open?.("access", false, googleBotRow(line.botId, line.botSequence));
            }}
          >
            Choose account
          </button>
        </div>
      ) : (
        <p className="request-summary">
          {owner
            ? "Google access is unavailable here."
            : "Only the owner can change Google access for this bot."}
        </p>
      )}
    </section>
  );
}

/**
 * `bot` is the task's bot's name, and `botId` its id, which a bot's move needs to say whom it
 * moved: without it, that line draws nothing. `messageId`: the message the line is in, which a
 * press on a proposal's card names.
 */
export function EngineLine({
  line,
  bot,
  botId,
  messageId,
}: {
  line: Line;
  bot: string;
  botId?: string;
  messageId?: string | undefined;
}) {
  if (line.kind === "google-access") return <GoogleAccess bot={bot} line={line} />;
  if (line.kind === "branched-from") return <BranchLine line={line} />;
  if (line.kind === "bot-made") return <MadeLine line={line} maker={bot} />;
  if (line.kind === "bot-renamed") return <OwnRenameLine line={line} />;
  if (line.kind === "bot-changed") return <BotChangedLine line={line} bot={bot} />;
  if (line.kind === "bot-moved") return <BotMovedLine line={line} bot={bot} />;
  if (line.kind === "skill-learned") return <SkillLine line={line} />;
  if (line.kind === "brief-proposed")
    return <BriefProposal line={line} bot={bot} messageId={messageId} />;
  if (line.kind === "bot-team-proposed")
    return <TeamProposal line={line} bot={bot} messageId={messageId} />;
  if (line.kind === "bot-proposed")
    return <BotProposal line={line} bot={bot} messageId={messageId} />;
  if (line.kind === "runs-on-changed")
    return botId === undefined ? null : <RunsOnLine line={line} bot={{ id: botId, name: bot }} />;
  if (line.kind === "subscription-added") return <AddedLine line={line} bot={bot} />;
  if (line.kind === "subscription-checked") return <SubscriptionLine line={line} bot={bot} />;
  if (
    line.kind === "bot-setting-changed" ||
    line.kind === "run-setting-changed" ||
    line.kind === "mac-view-only"
  )
    return <SettingLine line={line} bot={bot} />;
  if (line.kind === "asking-turned-off") return <AskingOffLine line={line} bot={bot} />;
  if (line.kind === "routine-changed") return <RoutineLine line={line} bot={bot} />;
  if (line.kind === "accounts-ended") return <AccountsEndedLine line={line} bot={bot} />;
  // Where a conversation brought over ends: not a message, so it has no actions of its own.
  if (line.kind === "fresh-start") {
    const words = freshStartWords(line, bot);
    return (
      <p className="fresh-start" data-testid="fresh-start">
        <span>{words.title}</span>
        <small>{words.line}</small>
      </p>
    );
  }
  const words = engineLineWords(line, bot);
  if (words === null) return null;
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      {words.before}
      {words.path !== null && <code>{words.path}</code>}
      {words.after}
    </p>
  );
}
