// Settings › General: what the bots remember about the person, and how long a reply may run before
// Clawtrate stops it.

import type { MemoryItems } from "@clawtrate/core";
import { useState } from "react";
import { useClawtrateState, useCommand } from "../bridge.tsx";
import { TimerIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { machineName } from "../format.ts";
import { ABOUT_YOU } from "../memory/memory-groups.ts";
import { useNewestChange } from "../newest-change.ts";
import { unmarkedChangeWords } from "../others-chat-words.ts";
import { ABOUT_YOU_ROW_LINE, factsWord } from "./AboutYouPage.tsx";
import { AboutYouIcon } from "./page-icons.tsx";
import {
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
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
  // While a change goes, what was typed last shows; then what is so.
  const [going, setGoing] = useState<{ to: number } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const { error, setError, change } = useNewestChange(
    "turn-limit",
    "change how long a reply may run",
  );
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
    if (next === (going?.to ?? minutes)) return;
    const mine = { to: next };
    setGoing(mine);
    change(
      async () => {
        await send({ type: "setTurnLimit", minutes: next });
        announce(`Replies stop after ${next} minutes`);
      },
      () => setGoing((held) => (held === mine ? null : held)),
      // What was typed stays with its error, but for a number typed since.
      () => setDraft((typed) => typed ?? draft),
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
              value={draft ?? String(going?.to ?? minutes)}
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
