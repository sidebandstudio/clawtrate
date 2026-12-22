// Settings › General: how long a reply may run before Clawtrate stops it.

import { useState, type ReactNode } from "react";
import { useClawtrateState, useCommand } from "../bridge.tsx";
import { TimerIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { machineName } from "../format.ts";
import { SettingsCard, SettingsGroup, SettingsPage, SettingsRow } from "./parts.tsx";
import "./GeneralPage.css";

/** The Conversation group; `children` are further rows of its card. */
export function GeneralPage({
  announce,
  children,
}: {
  announce: (text: string) => void;
  children?: ReactNode;
}) {
  return (
    <SettingsPage>
      <SettingsGroup heading="Conversation">
        <SettingsCard>
          <TurnLimitRow announce={announce} />
          {children}
        </SettingsCard>
      </SettingsGroup>
    </SettingsPage>
  );
}

/**
 * How long a bot's turn may run before Clawtrate stops it, in minutes; 50 by default (F-100),
 * edited in place on its row.
 */
function TurnLimitRow({ announce }: { announce: (text: string) => void }) {
  const send = useCommand();
  const state = useClawtrateState();
  const minutes = state.turnLimitMinutes ?? 50;
  // On the engine the limit is the engine's, for every turn whichever device started it.
  const engine = state.connection.engine === true;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const next = Number(draft);
    if (!Number.isInteger(next) || next < 1 || next > 1440) {
      setError("Use a whole number of minutes from 1 to 1440.");
      return;
    }
    setError(null);
    setDraft(null);
    if (next === minutes) return;
    void send({ type: "setTurnLimit", minutes: next }).then(
      () => announce(`Replies stop after ${next} minutes`),
      (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
    );
  };
  return (
    <>
      <SettingsRow
        icon={<TimerIcon />}
        title={
          <label htmlFor="turn-limit-input" id="turn-limit-label">
            Stop a reply that runs longer than
          </label>
        }
        info={<InfoTip id="turn-limit-note" about="stopping a long reply" />}
        line={
          engine
            ? "For every bot, whichever device started the reply."
            : "For replies started on this device."
        }
        testId="turn-limit-row"
      >
        <span className="turn-limit-field">
          <input
            id="turn-limit-input"
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={1440}
            step={1}
            value={draft ?? String(minutes)}
            data-testid="turn-limit"
            // Its unit is part of its name: "minutes" beside it is hidden from a screen reader.
            aria-labelledby="turn-limit-label turn-limit-unit"
            aria-describedby="turn-limit-note"
            aria-invalid={error ? true : undefined}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              // An edit Escape drops puts the saved value back, and Settings stays open.
              if (event.key === "Escape" && draft !== null) {
                event.preventDefault();
                setDraft(null);
                setError(null);
              }
            }}
          />
          <span aria-hidden="true" id="turn-limit-unit">
            minutes
          </span>
        </span>
      </SettingsRow>
      <InfoCard id="turn-limit-note">
        {engine
          ? `At the limit Clawtrate stops the reply so it doesn't hang. The reply ends with a note naming the limit; send a message to pick up where it left off. It applies to every reply on ${machineName(state.connection)}, whichever device started it.`
          : "At the limit Clawtrate asks the gateway to stop the reply, so it doesn't hang. Once the gateway confirms, the reply ends with a note naming the limit. Send a message to pick up where it left off. It applies to replies this device starts."}
      </InfoCard>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}
