// What the routine form says of the bot team's chat it saves in (#6499).
import type { ClawtrateState } from "@clawtrate/core";
import { Note } from "../bots/parts.tsx";
import { TEAM_CHAT_WORDS } from "../TeamChat.tsx";
import { useBotOf } from "./context.ts";
import type { TeamPlace } from "./schedule.ts";
import { fewNames } from "./words.ts";

/** The chat by its own title, then its team, who leads and who else is in it. */
export function TeamChatLine({ state, place }: { state: ClawtrateState; place: TeamPlace }) {
  const nameOf = useBotOf();
  const { taskId, team } = place;
  const lead = team.leadBotId!;
  const task = state.tasksByBot[lead]?.find(({ key }) => key === taskId);
  const others = team.members.filter(({ botId }) => botId !== lead);
  const name = state.botTeams?.find(({ id }) => id === team.id)?.name ?? team.name;
  return (
    <div className="r-team-chat" data-testid="routine-team-chat">
      <p>
        In this chat: <strong>“{task?.title ?? team.name}”</strong>
      </p>
      <p className="r-hint">
        {name}: {TEAM_CHAT_WORDS.leads(nameOf(lead).name)}, with{" "}
        {fewNames(others.map(({ botId }) => nameOf(botId).name))}.
      </p>
    </div>
  );
}

/** Why it can't be saved as it is, what changed, and the way on where this chat still has one. */
export function TeamNote({
  moved,
  usable,
  onUse,
}: {
  moved: readonly string[];
  usable: boolean;
  onUse: () => void;
}) {
  const changed = moved.length > 0;
  return (
    <Note tone="warn" testId="editor-team">
      <p role="alert">
        <strong>{changed ? "The team changed." : "This chat can't be used now."}</strong>{" "}
        {moved.slice(0, 2).join(" ")}
        {moved.length > 2 && " More changed too."}{" "}
        {changed
          ? !usable && "This chat can't take the routine now. Your words stay here."
          : usable
            ? "Its team couldn't be checked, so nothing can be saved yet."
            : "It may be settled, or no longer its team's. Your words stay here."}
      </p>
      {usable && (
        <div className="b-actions">
          <button type="button" className="button" data-size="sm" onClick={onUse}>
            {changed ? "Use the team as it is now" : "Check again"}
          </button>
        </div>
      )}
    </Note>
  );
}
