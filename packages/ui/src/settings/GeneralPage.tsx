// Settings › General: what the bots remember about the person, how long a reply may run before
// Clawtrate stops it, and whether the bots' computer stays awake while one works.

import {
  CHANGED_WHILE_CHOOSING,
  CONNECTION_CHANGED,
  sameStamp,
  type HelloStamp,
  type MemoryItems,
} from "@clawtrate/core";
import { useRef, useState } from "react";
import { useClawtrateState, useCommand } from "../bridge.tsx";
import { TimerIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { atStart, machineName } from "../format.ts";
import { ABOUT_YOU, ABOUT_YOU_ROW_LINE, factsWord } from "../memory/memory-groups.ts";
import { useNewestChange } from "../newest-change.ts";
import { unmarkedChangeWords } from "../others-chat-words.ts";
import { shortcutKeys } from "../shortcut-keys.ts";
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
import { validMinutes, TURN_LIMIT as T } from "./turn-limit.ts";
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
  const { gatewayId, gatewayUrl, target, hello, checksTurnLimit } = state.connection;
  const [draft, setDraft] = useState<{
    text: string;
    stamp: HelloStamp;
    address: string | null;
    from: number;
    review?: true;
  } | null>(null);
  const saving = useRef<typeof draft>(null);
  const [going, setGoing] = useState<typeof draft>(null);
  const pending =
    going && sameStamp(going.stamp, state.connection) && going.address === gatewayUrl
      ? going
      : null;
  const pendingMinutes = pending ? Number(pending.text) : undefined;
  const { error, setError, change } = useNewestChange(
    "turn-limit",
    "change how long a reply may run",
  );
  // With a team it is the owner's to change: anyone else is shown it, and whose it is. A device
  // nobody marked is shown how to mark it.
  const { onlyReads } = state.connection;
  const fixed = onlyReads === true || state.connection.cantSetTurnLimit === true;
  const title = T.title;
  const changedTo = () =>
    `The reply limit changed to ${minutes} ${minutes === 1 ? "minute" : "minutes"}. ${shortcutKeys("Press Return to apply your number or Escape to cancel.")}`;
  const commit = (explicit: boolean) => {
    if (draft === null || saving.current === draft || error === CONNECTION_CHANGED) return;
    // A reconnect may refresh only the hello, and only while the original limit still stands.
    if (
      !sameStamp(draft.stamp, state.connection) ||
      draft.address !== gatewayUrl ||
      (draft.stamp.hello !== hello &&
        (state.connection.status !== "connected" || draft.from !== state.turnLimitMinutes))
    ) {
      setError(CONNECTION_CHANGED);
      return;
    }
    const next = Number(draft.text);
    if (!validMinutes(next)) {
      setError(T.invalid);
      return;
    }
    if (next === (pendingMinutes ?? minutes)) {
      setError(null);
      setDraft(null);
      // Retyping cleared the reference. The same save still owes this field its answer.
      if (pending) saving.current = pending;
      return;
    }
    // Another device's recorded number matters even while our earlier save is still on screen.
    if (engine && draft.from !== minutes) {
      setDraft({ ...draft, from: minutes, review: true });
      setError(changedTo());
      return;
    }
    if (engine && !explicit && draft.review) {
      setError(changedTo());
      return;
    }
    setError(null);
    setDraft(null);
    // Enter followed by blur saves once. A late answer must leave a newer edit alone.
    saving.current = draft;
    setGoing(draft);
    change(
      async () => {
        try {
          // A preceding save from this field may reach the engine before this one.
          const seen = pending?.from === minutes ? pendingMinutes : minutes;
          await send({
            type: "setTurnLimit",
            minutes: next,
            stamp: { ...draft.stamp, hello },
            ...(engine && checksTurnLimit && seen !== undefined && { seen }),
          });
        } catch (failure) {
          if (saving.current !== draft) return;
          const why = failure instanceof Error ? failure.message : String(failure);
          if (why.includes(CHANGED_WHILE_CHOOSING))
            throw new Error(CONNECTION_CHANGED, { cause: failure });
          throw failure;
        }
        if (saving.current === draft) announce(`Replies stop after ${next} minutes`);
      },
      () => {
        if (saving.current === draft) saving.current = null;
        setGoing((held) => (held === draft ? null : held));
      },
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
              ? T.owner
              : engine
                ? T.all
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
              value={draft?.text ?? pending?.text ?? String(minutes)}
              data-testid="turn-limit"
              // Its unit is part of its name: "minutes" beside it is hidden from a screen reader.
              aria-labelledby="turn-limit-label turn-limit-unit"
              aria-describedby="turn-limit-note"
              aria-invalid={error ? true : undefined}
              onChange={(event) => {
                const start =
                  draft && saving.current !== draft && error !== CONNECTION_CHANGED
                    ? draft
                    : { stamp: { gatewayId, target, hello }, address: gatewayUrl, from: minutes };
                saving.current = null;
                if (error === CONNECTION_CHANGED) setError(null);
                setDraft({ ...start, text: event.target.value });
              }}
              onBlur={() => commit(false)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.repeat) commit(true);
                // An edit Escape drops puts the saved value back, and Settings stays open.
                if (event.key === "Escape" && draft !== null) {
                  event.preventDefault();
                  saving.current = null;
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
          ? T.note(machineName(state.connection))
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
