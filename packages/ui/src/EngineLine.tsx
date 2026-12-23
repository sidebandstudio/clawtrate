// A line the engine wrote in a task (`engineLine`), drawn in place from its fields: a quiet
// centred line that wraps, a path in the code face, a name in quotes, neither a link.
// A bot's own lines (one it made, its own rename, a change it made to Settings or to a routine) are
// notes with their buttons (`MadeLine`, `OwnRenameLine`, `RunsOnLine`, `AddedLine`,
// `SubscriptionLine`, `SettingLine`, `AskingOffLine`, `RoutineLine`); a skill it learned is a tool row with Undo (`SkillLine`); a brief
// it proposed is a card to turn on (`BriefProposal`), and a bot team one to review (`TeamProposal`).
import type { EngineLine as Line, MissedRun } from "@clawtrate/core";
import { OwnRenameLine } from "./bots/NameLine.tsx";
import { MadeLine } from "./bots/NewBotLine.tsx";
import {
  AddedLine,
  AskingOffLine,
  RunsOnLine,
  SettingLine,
  SubscriptionLine,
} from "./bots/SettingLine.tsx";
import { SkillLine } from "./bots/SkillLine.tsx";
import { TeamProposal } from "./bots/TeamProposal.tsx";
import { BriefProposal } from "./brief/Proposal.tsx";
import { useCardEnv, useMinuteClock } from "./cards/context.tsx";
import { computerLabel } from "./format.ts";
import { RoutineLine } from "./routines/RoutineLine.tsx";
import { missedRunWords } from "./routines/schedule.ts";
import { engineLineWords, freshStartWords } from "./engine-lines.ts";

export function MissedRunLine({ line }: { line: MissedRun }) {
  const { connection } = useCardEnv();
  const now = useMinuteClock();
  const words = missedRunWords(line, now, computerLabel(connection.computer));
  if (words === null) return null;
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      {words}
    </p>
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
  if (line.kind === "bot-made") return <MadeLine line={line} maker={bot} />;
  if (line.kind === "bot-renamed") return <OwnRenameLine line={line} />;
  if (line.kind === "skill-learned") return <SkillLine line={line} />;
  if (line.kind === "brief-proposed")
    return <BriefProposal line={line} bot={bot} messageId={messageId} />;
  if (line.kind === "bot-team-proposed")
    return <TeamProposal line={line} bot={bot} messageId={messageId} />;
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
  // Where a conversation brought over ends: not a message, so it has no actions of its own.
  if (line.kind === "fresh-start") {
    const words = freshStartWords(line.product, line.at, bot);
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
