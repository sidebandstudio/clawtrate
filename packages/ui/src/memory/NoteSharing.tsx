import {
  botTeamRows,
  gatewayStamp,
  type Bot,
  type BotTeam,
  type ConnectionState,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";

const stopped =
  "Clawtrate stops giving them this note. A chat that already had it may still remember it.";

function whoGetsIt(names: string[], team: string, source: string) {
  const who = new Intl.ListFormat("en").format(names);
  const gets = names.length === 1 ? "gets this note when it works" : "get this note when they work";
  return `${who} ${gets} in ${team}, and so do bots you add later. Clawtrate gives them none of ${source}'s other notes. Sharing doesn't change which files your bots can open.`;
}

export function NoteSharing({
  botId,
  bots,
  teams,
  available,
  sharedWith,
  connection,
  locked,
  id,
  entryId,
  revision,
  write,
}: {
  botId: string;
  bots: readonly Bot[];
  teams: readonly BotTeam[];
  available: readonly string[];
  sharedWith: readonly string[];
  connection: ConnectionState;
  locked: boolean;
  id: string;
  entryId: string;
  revision: string;
  write: (run: () => Promise<void>, said: string) => Promise<boolean>;
}) {
  const bridge = useBridge();
  const [choice, setChoice] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const focus = useRef<"opener" | "status" | null>(null);
  const source = bots.find((bot) => bot.id === botId);
  const shared = teams.filter((t) => sharedWith.includes(t.id));
  const choices = teams.filter(
    (t) =>
      available.includes(t.id) &&
      !sharedWith.includes(t.id) &&
      t.members.some((m) => m.botId === botId) &&
      t.members.some((m) => m.botId !== botId && !m.removed),
  );
  const chosen = choices.find((t) => t.id === choice);
  const names = chosen
    ? botTeamRows(chosen, bots)
        .filter((row) => row.bot && row.botId !== botId)
        .map((row) => row.name)
    : [];
  useEffect(() => {
    if (choice !== null) (select.current ?? confirm.current)?.focus();
  }, [choice]);
  useEffect(() => {
    if (!focus.current || locked || choice !== null) return;
    const target = focus.current === "opener" ? opener.current : status.current;
    if (target) {
      target.focus();
      focus.current = null;
    }
  }, [choice, locked, sharedWith, ended]);
  if (!source) return null;
  const cancel = () => {
    focus.current = "opener";
    setChoice(null);
  };
  const share = async (team: BotTeam) => {
    if (
      await write(
        () =>
          bridge.invoke({
            type: "shareMemoryItem",
            botId,
            teamId: team.id,
            id,
            revision,
            entryId,
            stamp: gatewayStamp(connection),
          }),
        `Shared with ${team.name}.`,
      )
    ) {
      focus.current = "status";
      setChoice(null);
    }
  };
  const stop = async (teamId: string) => {
    if (
      await write(
        () =>
          bridge.invoke({
            type: "unshareMemoryItem",
            teamId,
            entryId,
            stamp: gatewayStamp(connection),
          }),
        stopped,
      )
    ) {
      focus.current = "status";
      setEnded(true);
      setChoice(null);
    }
  };
  return (
    <>
      {choices.length > 0 && choice === null && (
        <button
          type="button"
          ref={opener}
          className="button"
          data-size="sm"
          disabled={locked}
          onClick={() => {
            setEnded(false);
            setChoice(choices[0]!.id);
          }}
        >
          Share with a team
        </button>
      )}
      {choice !== null && (
        <div className="memory-sharing" role="group" aria-label="Share with a team">
          {choices.length > 1 && (
            <label>
              Team
              <select
                className="input"
                ref={select}
                value={choice}
                disabled={locked}
                onChange={(event) => setChoice(event.target.value)}
              >
                {choices.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p aria-live="polite">
            {chosen && names.length
              ? whoGetsIt(names, chosen.name, source.name)
              : "This team is no longer available."}
          </p>
          <div className="b-actions">
            <button
              type="button"
              ref={confirm}
              className="button"
              data-size="sm"
              data-variant="primary"
              disabled={locked || !chosen || !names.length}
              onClick={() => chosen && void share(chosen)}
            >
              Share
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked}
              onClick={cancel}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {(shared.length > 0 || ended) && (
        <div className="memory-sharing" tabIndex={-1} ref={status}>
          {shared.map((team) => (
            <div className="b-actions" key={team.id}>
              <span>Shared with {team.name}</span>
              <button
                type="button"
                className="button"
                data-size="sm"
                aria-label={`Stop sharing with ${team.name}`}
                disabled={locked}
                onClick={() => void stop(team.id)}
              >
                Stop sharing
              </button>
            </div>
          ))}
          {ended && <small>{stopped}</small>}
        </div>
      )}
    </>
  );
}
