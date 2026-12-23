// Settings › Voice: the switch that shows Dictate's microphone, on a host where Dictate is the
// person's choice (the packaged Mac app). Speech becomes text on this device; nothing it hears goes
// to the engine or a bot.

import { useEffect } from "react";
import { useBridge } from "../bridge.tsx";
import { DICTATION_WORDS } from "../dictation.ts";
import { useSpeechOn } from "../Dictation.tsx";
import { MicIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { SettingsCard, SettingsGroup, SettingsPage, SettingsRow } from "./parts.tsx";
import "./VoicePage.css";

/** The words of this page that no other screen says. */
export const VOICE_PAGE_WORDS = {
  dictation: "Dictation",
  stays: "Speech stays on this device.",
} as const;

export function VoicePage({ announce }: { announce: (text: string) => void }) {
  const speech = useBridge().speech;
  const on = useSpeechOn(speech);
  const choice = speech?.choice;
  const words = DICTATION_WORDS.choice;
  // Said once the host has answered: what the switch then shows, not what was asked for.
  useEffect(
    () => choice?.subscribe(() => announce(choice.on() ? words.on : words.off)),
    [choice, announce, words],
  );
  if (!choice) return null;
  return (
    <div className="voice-page" data-testid="voice-page">
      <SettingsPage>
        <SettingsGroup heading={VOICE_PAGE_WORDS.dictation} foot={VOICE_PAGE_WORDS.stays}>
          <SettingsCard>
            {/* Described by its "i" alone, as before the page. */}
            <SettingsRow
              icon={<MicIcon />}
              title={<span id="dictate-switch-label">{words.name}</span>}
              info={
                <>
                  <span className="voice-tag">{words.testing}</span>
                  <InfoTip id="dictate-switch-note" about={words.name} />
                </>
              }
              line={words.line}
            >
              <button
                type="button"
                className="b-switch"
                role="switch"
                aria-checked={on}
                aria-labelledby="dictate-switch-label"
                aria-describedby="dictate-switch-note"
                // The Mac app's guard takes a press only on this id (preload/dictate.ts).
                data-testid="dictate-switch"
                onClick={() => choice.set(!on)}
              />
            </SettingsRow>
            <InfoCard id="dictate-switch-note">{words.note}</InfoCard>
          </SettingsCard>
        </SettingsGroup>
      </SettingsPage>
    </div>
  );
}
