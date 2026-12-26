// Where a bot asked for a speech service that Dictate doesn't use yet (#5132): one line at the end of
// its chat, with the way to that service's page in Settings › Voice. Only the app the person asked
// from has it, until Dictate uses the service or the person closes it. The button opens the page and
// does nothing there.
import { SPEECH_SERVICES } from "@clawtrate/core";
import { useContext } from "react";
import { useBridge } from "./bridge.tsx";
import { CloseIcon } from "./icons.tsx";
import { OpenSettings } from "./settings-close.ts";
import { askedRow } from "./settings/asked-key.ts";
import { useSpeechServices } from "./speech-services.ts";

export const VOICE_KEY_WORDS = {
  label: "Speech key",
  paste: (name: string) => `In Voice settings, paste your ${name} API key and press Use ${name}.`,
  /** One is there, and Dictate doesn't use it. */
  saved: (name: string) => `Your ${name} key is saved. In Voice settings, press Use ${name}.`,
  open: "Open Voice settings",
} as const;
const W = VOICE_KEY_WORDS;

export function VoiceKeyLines({ taskId }: { taskId: string }) {
  const openSettings = useContext(OpenSettings);
  const host = useBridge().speech?.services;
  const { asks = [], keys = [] } = useSpeechServices(host) ?? {};
  if (!openSettings) return null;
  return asks
    .filter((ask) => ask.taskId === taskId)
    .map((ask) => (
      <section
        key={ask.id}
        className="c-composer-note name-line engine-note"
        data-tone="neutral"
        aria-label={W.label}
        data-testid="voice-key-line"
      >
        <p className="name-line-words" role="status">
          {(keys.includes(ask.service) ? W.saved : W.paste)(SPEECH_SERVICES[ask.service].name)}
        </p>
        <div className="name-line-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => openSettings("voice", false, askedRow(ask))}
          >
            {W.open}
          </button>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Close"
            onClick={() => host?.closeAsked?.(ask.id)}
          >
            <CloseIcon />
          </button>
        </div>
      </section>
    ));
}
