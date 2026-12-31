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

/** A share names its team. Undo returns to the first team still sharing the note. */
export type ShareFocus = { entryId: string; teamId?: string };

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
  stopButton,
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
  write: (run: () => Promise<void>, said: string | ShareFocus) => Promise<boolean>;
  stopButton: (teamId: string, button: HTMLButtonElement) => void;
}) {
  const bridge = useBridge();
  const [choice, setChoice] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const returnToOpener = useRef(false);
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
    if (!returnToOpener.current || locked || choice !== null || !opener.current) return;
    returnToOpener.current = false;
    opener.current.focus();
  }, [choice, locked, sharedWith, ended]);
  if (!source) return null;
  const cancel = () => {
    returnToOpener.current = true;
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
        { entryId, teamId: team.id },
      )
    ) {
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
      returnToOpener.current = true;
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
        <div className="memory-sharing">
          {shared.map((team) => (
            <div className="b-actions" key={team.id}>
              {/* The focused button speaks the status first, once. */}
              <span aria-hidden="true">Shared with {team.name}</span>
              <button
                type="button"
                className="button"
                data-size="sm"
                ref={(button) => {
                  if (button && !locked) stopButton(team.id, button);
                }}
                aria-label={`Shared with ${team.name}. Stop sharing`}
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
