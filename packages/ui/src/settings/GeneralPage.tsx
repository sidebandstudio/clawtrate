// Settings › General: what the bots remember about the person, how long a reply may run before
// Clawtrate stops it, and whether the bots' computer stays awake while one works.

import type { MemoryItems } from "@clawtrate/core";
import { useState } from "react";
import { useClawtrateState, useCommand } from "../bridge.tsx";
import { TimerIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { atStart, machineName } from "../format.ts";
import { ABOUT_YOU } from "../memory/memory-groups.ts";
import { unmarkedChangeWords } from "../others-chat-words.ts";
import { ABOUT_YOU_ROW_LINE, factsWord } from "./AboutYouPage.tsx";
import { AboutYouIcon, AwakeIcon } from "./page-icons.tsx";
import {
  RowState,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "./parts.tsx";
import "./GeneralPage.css";

export function GeneralPage({
  announce,
  aboutYou,
  onOpenAboutYou,
}: {
  announce: (text: string) => void;
  /** What is kept about the person; null, and no row, where the engine doesn't say. */
  aboutYou: MemoryItems | null;
  onOpenAboutYou: () => void;
}) {
  return (
    <SettingsPage>
      {aboutYou && (
        <SettingsGroup heading="Personalization">
          <SettingsCard>
            <SettingsOpenRow
              icon={<AboutYouIcon />}
              title={ABOUT_YOU}
              line={ABOUT_YOU_ROW_LINE}
              // A file it couldn't read holds an unknown number: the page says why.
              value={aboutYou.unread.length > 0 ? null : factsWord(aboutYou.items.length)}
              onOpen={onOpenAboutYou}
              testId="about-you-row"
              page="about-you"
            />
          </SettingsCard>
        </SettingsGroup>
      )}
      <SettingsGroup heading="Conversation">
        <SettingsCard>
          <TurnLimitRow announce={announce} />
        </SettingsCard>
      </SettingsGroup>
      <StaysAwake announce={announce} />
    </SettingsPage>
  );
}

/**
 * Whether the computer the bots live on stays awake while one works (#6095). It is that computer's
 * setting, so it is named, and there is no row where its engine can't keep it awake.
 */
function StaysAwake({ announce }: { announce: (text: string) => void }) {
  const send = useCommand();
  const { staysAwake: on, connection } = useClawtrateState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (on === undefined) return null;
  const { gatewayId, target, hello, onlyReads } = connection;
  const computer = machineName(connection);
  const row = {
    icon: <AwakeIcon />,
    title: `Keep ${computer} awake while a bot works`,
    info: <InfoTip id="stays-awake-note" about={`keeping ${computer} awake`} />,
    testId: "stays-awake",
  };
  const turn = () => {
    if (busy || gatewayId === null) return;
    setBusy(true);
    setError(null);
    void send({ type: "setStaysAwake", on: !on, stamp: { gatewayId, target, hello } })
      .then(
        () =>
          announce(
            on
              ? `${atStart(computer)} can sleep while a bot works`
              : `${atStart(computer)} stays awake while a bot works`,
          ),
        (failure: unknown) =>
          setError(failure instanceof Error ? failure.message : String(failure)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <SettingsGroup>
      <SettingsCard>
        {onlyReads || connection.cantSetTurnLimit ? (
          <SettingsRow
            {...row}
            line={onlyReads ? unmarkedChangeWords(connection) : "Only the owner can change this."}
          >
            <RowState tone={on ? "ok" : "off"}>{on ? "On" : "Off"}</RowState>
          </SettingsRow>
        ) : (
          <SettingsSwitchRow
            {...row}
            line="Only while it's plugged in."
            on={on}
            busy={busy}
            onToggle={turn}
            describedBy="stays-awake-note"
          />
        )}
        <InfoCard id="stays-awake-note">
          Also while a bot waits for your answer. The screen still turns off and locks, and closing
          the lid or choosing Sleep still puts it to sleep. Another computer your bots work on isn't
          kept awake.
        </InfoCard>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
      </SettingsCard>
    </SettingsGroup>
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
  // With a team it is the owner's to change: anyone else is shown it, and whose it is. A device
  // nobody marked is shown how to mark it.
  const { onlyReads } = state.connection;
  const fixed = onlyReads === true || state.connection.cantSetTurnLimit === true;
  const title = "Stop a reply that runs longer than";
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
          fixed ? (
            title
          ) : (
            <label htmlFor="turn-limit-input" id="turn-limit-label">
              {title}
            </label>
          )
        }
        info={<InfoTip id="turn-limit-note" about="stopping a long reply" />}
        line={
          onlyReads
            ? unmarkedChangeWords(state.connection)
            : fixed
              ? "Only the owner can change this."
              : engine
                ? "For every bot, whichever device started the reply."
                : "For replies started on this device."
        }
        testId="turn-limit-row"
      >
        {fixed ? (
          <span>{`${minutes} ${minutes === 1 ? "minute" : "minutes"}`}</span>
        ) : (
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
        )}
      </SettingsRow>
      <InfoCard id="turn-limit-note">
        {engine
          ? `At the limit Clawtrate stops the reply so it doesn't hang. The reply ends with a note naming the limit; send a message to pick up where it left off. It applies to every reply on ${machineName(state.connection)}, whichever device started it, also to one that is running now: a lower limit can stop it at once.`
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
