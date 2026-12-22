// Settings › Voice: the switch that shows Dictate's microphone, on a host where Dictate is the
// person's choice (the packaged Mac app); the voice and speed a call reads replies with, where the
// device can hold a call; and where speech goes. Speech becomes text on this device; nothing it
// hears goes to the engine or a bot.

import type { SpeechSource, VoicePlayback, VoiceSource } from "@clawtrate/core";
import { useEffect, useId, useRef, useState } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge } from "../bridge.tsx";
import { useOffered } from "../call-offered.ts";
import { DICTATION_WORDS } from "../dictation.ts";
import { useSpeechOn } from "../Dictation.tsx";
import {
  ChevronIcon,
  CloseIcon,
  MachineIcon,
  MicIcon,
  PlayIcon,
  ReplyIcon,
  ShieldIcon,
  SpeedIcon,
  StopIcon,
  WaveIcon,
} from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { SPEEDS, voiceSettings } from "../voice-settings.ts";
import {
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
} from "./parts.tsx";
import "./VoicePage.css";

/** The words of this page that no other screen says. */
export const VOICE_PAGE_WORDS = {
  dictation: "Dictation",
  replies: "Spoken replies",
  voice: "Voice",
  ownVoice: "System voice",
  missing: (voice: string) => `${voice} (not on this Mac)`,
  unread: "This Mac’s voices couldn’t be read.",
  sample: "I found three nearby sales and added them to your report.",
  play: "Play sample",
  stop: "Stop sample",
  speed: "Speed",
  speedOf: (pace: number) => `${pace}×`,
  privacy: "Privacy",
  goes: "Where speech goes",
  stays: "Speech stays on this device.",
  here: "On this Mac",
  bot: "Your bot",
  botGets: "Only text goes to the bot.",
  close: "Close",
} as const;
const W = VOICE_PAGE_WORDS;

export function VoicePage({ announce }: { announce: (text: string) => void }) {
  const { speech, callSpeech, voice } = useBridge();
  const offered = useOffered(callSpeech);
  const dictates = speech?.choice !== undefined;
  const speaks = callSpeech !== undefined && voice?.voices !== undefined && offered;
  const [showing, setShowing] = useState(false);
  if (!dictates && !speaks) return null;
  return (
    <div className="voice-page" data-testid="voice-page">
      <SettingsPage>
        {dictates && <DictationGroup speech={speech} announce={announce} />}
        {speaks && <RepliesGroup source={voice} />}
        <SettingsGroup heading={W.privacy}>
          <SettingsCard>
            <SettingsOpenRow
              icon={<ShieldIcon />}
              title={W.goes}
              line={W.stays}
              testId="voice-goes"
              onOpen={() => setShowing(true)}
            />
          </SettingsCard>
        </SettingsGroup>
      </SettingsPage>
      {showing && (
        <WhereSpeechGoes dictates={dictates} speaks={speaks} onClose={() => setShowing(false)} />
      )}
    </div>
  );
}

function DictationGroup({
  speech,
  announce,
}: {
  speech: SpeechSource;
  announce: (text: string) => void;
}) {
  const on = useSpeechOn(speech);
  const choice = speech.choice;
  const words = DICTATION_WORDS.choice;
  // Said once the host has answered: what the switch then shows, not what was asked for.
  useEffect(
    () => choice?.subscribe(() => announce(choice.on() ? words.on : words.off)),
    [choice, announce, words],
  );
  return (
    <SettingsGroup heading={W.dictation}>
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
            onClick={() => choice?.set(!on)}
          />
        </SettingsRow>
        <InfoCard id="dictate-switch-note">{words.note}</InfoCard>
      </SettingsCard>
    </SettingsGroup>
  );
}

/** How a call's replies are read on this device: the voice, a sample of it, and the speed. */
function RepliesGroup({ source }: { source: VoiceSource }) {
  const kept = voiceSettings(source);
  // What is kept, and this device's voices, read as the page opens. Null names: not read yet.
  const [chosen, setChosen] = useState(kept.get);
  const [names, setNames] = useState<readonly string[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const playback = useRef<VoicePlayback | null>(null);
  useEffect(() => {
    let live = true;
    voiceSettings(source)
      .names()
      .then(
        (read) => live && setNames(read),
        () => live && setFailed(W.unread),
      );
    return () => {
      live = false;
      playback.current?.stop();
      playback.current = null;
    };
  }, [source]);
  const stop = () => {
    const was = playback.current;
    playback.current = null;
    was?.stop();
    setPlaying(false);
  };
  const play = () => {
    setFailed(null);
    setPlaying(true);
    let over = false;
    const mine = source.sample!(W.sample, kept.inUse(), (event) => {
      if (event.kind !== "done" && event.kind !== "failed") return;
      over = true;
      // One stopped for another choice says nothing about the next.
      if (playback.current !== null && playback.current !== mine) return;
      playback.current = null;
      setPlaying(false);
      if (event.kind === "failed") setFailed(event.message);
    });
    if (!over) playback.current = mine;
  };
  const gone = chosen.voice !== null && names !== null && !names.includes(chosen.voice);
  return (
    <SettingsGroup heading={W.replies}>
      <SettingsCard testId="voice-replies">
        <SettingsRow icon={<WaveIcon />} title={W.voice}>
          <span className="voice-select">
            <select
              aria-label={W.voice}
              data-testid="voice-choice"
              value={chosen.voice ?? ""}
              onChange={(event) => {
                stop();
                kept.chooseVoice(event.target.value || null);
                setChosen(kept.get());
              }}
            >
              <option value="">{W.ownVoice}</option>
              {chosen.voice !== null && (gone || names === null) && (
                <option value={chosen.voice} disabled={gone}>
                  {gone ? W.missing(chosen.voice) : chosen.voice}
                </option>
              )}
              {names?.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <ChevronIcon />
          </span>
        </SettingsRow>
        {source.sample && (
          <div className="voice-sample">
            <button
              type="button"
              aria-label={playing ? W.stop : W.play}
              title={playing ? W.stop : W.play}
              data-testid="voice-sample"
              onClick={playing ? stop : play}
            >
              {playing ? <StopIcon /> : <PlayIcon />}
            </button>
            <p>{W.sample}</p>
          </div>
        )}
        <SettingsRow icon={<SpeedIcon />} title={W.speed}>
          <span className="voice-select">
            <select
              aria-label={W.speed}
              data-testid="voice-speed"
              value={chosen.pace}
              onChange={(event) => {
                stop();
                kept.chooseSpeed(Number(event.target.value));
                setChosen(kept.get());
              }}
            >
              {SPEEDS.map((pace) => (
                <option key={pace} value={pace}>
                  {W.speedOf(pace)}
                </option>
              ))}
            </select>
            <ChevronIcon />
          </span>
        </SettingsRow>
      </SettingsCard>
      {failed && (
        <p className="b-field-error" role="alert">
          {failed}
        </p>
      )}
    </SettingsGroup>
  );
}

/** What stays on this device and what a bot is given, for each thing the page offers. */
function WhereSpeechGoes({
  dictates,
  speaks,
  onClose,
}: {
  dictates: boolean;
  speaks: boolean;
  onClose: () => void;
}) {
  const title = useId();
  return (
    <Dialog kind="confirm" labelledBy={title} onClose={onClose} testId="where-speech-goes">
      <div className="b-confirm voice-sheet">
        <div className="voice-sheet-head">
          <h2 id={title} tabIndex={-1}>
            {W.goes}
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label={W.close}
            title={W.close}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <SettingsCard>
          {dictates && <SettingsRow icon={<MachineIcon />} title={W.dictation} line={W.here} />}
          {speaks && <SettingsRow icon={<MachineIcon />} title={W.replies} line={W.here} />}
          <SettingsRow icon={<ReplyIcon />} title={W.bot} line={W.botGets} />
        </SettingsCard>
      </div>
    </Dialog>
  );
}
