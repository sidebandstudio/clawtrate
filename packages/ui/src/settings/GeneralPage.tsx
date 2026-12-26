// Settings › General: what the bots remember about the person, how long a reply may run before
// Clawtrate stops it, and on Windows whether closing the window keeps Clawtrate running.

import type { MemoryItems, SignInStart } from "@clawtrate/core";
import { useEffect, useId, useState } from "react";
import { useBridge, useClawtrateState, useCommand } from "../bridge.tsx";
import { ScreenIcon, TimerIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { machineName } from "../format.ts";
import { ABOUT_YOU } from "../memory/memory-groups.ts";
import { unmarkedChangeWords } from "../others-chat-words.ts";
import { ABOUT_YOU_ROW_LINE, factsWord } from "./AboutYouPage.tsx";
import { AboutYouIcon } from "./page-icons.tsx";
import {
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
      <WindowCloseGroup announce={announce} />
    </SettingsPage>
  );
}

export const KEEP_RUNNING = "Keep running when the window closes";

/** What the setting says of opening at sign-in (#5665), by what Windows' startup list holds. */
const AT_SIGN_IN: Partial<Record<SignInStart, string>> = {
  on: "Clawtrate also opens when you sign in, and bots on this PC stop when you sign out or shut it down.",
  "off-in-windows":
    "Windows has Clawtrate off in Settings › Apps › Startup, so bots on this PC stay stopped after a sign-out or shutdown until you open it.",
  removed:
    "Clawtrate isn't among Windows' startup apps, so bots on this PC stay stopped after a sign-out or shutdown until you open it.",
  everyone:
    "Clawtrate is installed for everyone on this PC and doesn't open when you sign in, so bots stay stopped after a sign-out or shutdown until you open it.",
};

/**
 * On Windows, whether closing the window puts it away with Clawtrate still running in the
 * notification area, or quits it (#5498), and whether Clawtrate opens as they sign in, which goes
 * with it (#5665). No group until the host has said which.
 */
function WindowCloseGroup({ announce }: { announce: (text: string) => void }) {
  const closing = useBridge().windowClose;
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [signIn, setSignIn] = useState<SignInStart>("none");
  const footId = useId();
  // Read again with each change, and as the window comes back from Windows' own settings. An answer
  // that comes after a newer read is dropped, and one that fails says nothing.
  useEffect(() => {
    if (!closing || !on) return;
    let newest = 0;
    let live = true;
    const look = () => {
      const asked = ++newest;
      const say = (now: SignInStart) => live && asked === newest && setSignIn(now);
      closing.signIn().then(say, () => say("none"));
    };
    look();
    window.addEventListener("focus", look);
    return () => {
      live = false;
      setSignIn("none");
      window.removeEventListener("focus", look);
    };
  }, [closing, on]);
  useEffect(() => {
    let live = true;
    // A read that fails leaves the group out, as for a host with no choice.
    closing
      ?.keepsRunning()
      .then((now) => {
        if (live) setOn(now);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [closing]);
  if (!closing || on === null) return null;
  // A press while the last one is being kept waits for it: the switch keeps the keyboard.
  const toggle = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const asked = !on;
    void closing
      .setKeepsRunning(asked)
      .then((now) => {
        setOn(now);
        if (now !== asked) setFailed(true);
        else
          announce(
            now
              ? "Closing the window keeps Clawtrate running"
              : "Closing the window quits Clawtrate",
          );
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  const foot = AT_SIGN_IN[signIn];
  return (
    <SettingsGroup heading="Window" foot={foot && <span id={footId}>{foot}</span>}>
      <SettingsCard>
        <SettingsSwitchRow
          icon={<ScreenIcon />}
          title={KEEP_RUNNING}
          line="Clawtrate stays in the notification area, and its notifications still arrive."
          testId="keep-running"
          describedBy={foot && footId}
          on={on}
          busy={busy}
          onToggle={toggle}
        />
      </SettingsCard>
      {failed && (
        <div className="form-error" role="alert">
          {on
            ? "Couldn't save this. Closing the window still keeps Clawtrate running."
            : "Couldn't save this. Closing the window still quits Clawtrate."}
        </div>
      )}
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
