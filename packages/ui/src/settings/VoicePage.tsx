// Settings › Voice: the switch that shows Dictate's microphone, on a host where Dictate is the
// person's choice (the packaged Mac app), and the language it and calls listen for; the voice and
// speed a call reads replies with, where the device can hold a call; and where speech goes. Speech
// becomes text on this device, or at a speech service the person added a key for (SpeechSheet.tsx).
// Nothing it hears goes to the engine or a bot.

import {
  isSpeechService,
  SPEECH_SERVICES,
  type SpeechLanguages,
  type SpeechServiceId,
  type SpeechServices,
  type SpeechSource,
  type VoicePlayback,
  type VoiceSource,
} from "@clawtrate/core";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useSpokenReplies } from "../call-offered.ts";
import { DICTATION_WORDS } from "../dictation.ts";
import { useDictatingNow, useSpeechOn } from "../Dictation.tsx";
import {
  ChatIcon,
  CloseIcon,
  CloudIcon,
  GlobeIcon,
  KeyIcon,
  MicIcon,
  MicOffIcon,
  PlayIcon,
  ShieldIcon,
  SpeedIcon,
  StopIcon,
  WaveIcon,
} from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { LaptopIcon } from "../setup/machine-icons.tsx";
import { chooseLanguage, offersLanguage, useLanguages } from "../speech-languages.ts";
import { useSpeechServices } from "../speech-services.ts";
import { SPEEDS, voiceSettings } from "../voice-settings.ts";
import {
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
} from "./parts.tsx";
import { askedKey } from "./asked-key.ts";
import { SpeechSheet, speechWithName } from "./SpeechSheet.tsx";
import "./VoicePage.css";

/** The words of this page that no other screen says. */
export const VOICE_PAGE_WORDS = {
  dictation: "Dictation",
  transcribe: "Transcribe with",
  audioTo: (name: string) => `Dictated audio goes to ${name}.`,
  disabled: "Disabled on this Mac.",
  language: "Language",
  detect: "Detect automatically",
  languageFor: "For Dictate and calls.",
  languageForCalls: "For calls.",
  /** With no language chosen, a service finds out itself while calls listen on this Mac. */
  languageApart: (name: string) => `For calls. ${name} detects the language you dictate in.`,
  ownLanguage: "This Mac’s language",
  unreadLanguages: "Couldn’t read this Mac’s languages.",
  replies: "Spoken replies",
  voice: "Voice",
  ownVoice: "System voice",
  missing: (name: string) => `${name} (not on this Mac)`,
  unread: "Couldn’t read this Mac’s voices. Replies use the system voice.",
  sample: "I found three nearby sales and added them to your report.",
  play: "Play sample",
  stop: "Stop sample",
  dictating: "Stop dictating to play the sample.",
  speed: "Speed",
  speedOf: (pace: number) => `${pace}×`,
  privacy: "Privacy",
  privacyAndBilling: "Privacy and billing",
  own: "Use your own API",
  ownLine: "Choose where dictated audio goes.",
  ownOff: "Off",
  goes: "Where speech goes",
  stays: "Speech stays on this device.",
  here: "On this Mac",
  audioAt: (name: string) => `Audio → ${name} API`,
  calls: "Calls",
  bot: "Your bot",
  botGets: "Only text goes to the bot.",
  close: "Close",
  done: "Done",
} as const;
const W = VOICE_PAGE_WORDS;

export function VoicePage({
  announce,
  openedAtRef,
}: {
  announce: (text: string) => void;
  /** The row Settings was opened at. The Language row comes later, and takes the focus itself, once. */
  openedAtRef?: RefObject<string | null>;
}) {
  const { speech, voice, callSpeech } = useBridge();
  const { connection } = useClawtrateState();
  const dictates = speech?.choice !== undefined;
  const speaks = useSpokenReplies(connection);
  const services = useSpeechServices(dictates ? speech.services : undefined);
  const service = isSpeechService(services?.dictation)
    ? SPEECH_SERVICES[services.dictation].name
    : null;
  const [showing, setShowing] = useState(false);
  const [choosing, setChoosing] = useState<"list" | "own" | SpeechServiceId | null>(() => {
    const id = openedAtRef?.current?.match(/^speech-service-(.+)$/u)?.[1];
    return isSpeechService(id) && speech?.services?.now()?.offered.includes(id) ? id : null;
  });
  /** A bot's chat opened Settings on a service's own sheet. */
  const [asked, setAsked] = useState<ReturnType<typeof askedKey>>(null);
  useEffect(() => {
    if (openedAtRef?.current?.startsWith("speech-service-")) openedAtRef.current = null;
    const at = askedKey(openedAtRef?.current);
    if (!at) return;
    openedAtRef!.current = null;
    setAsked(at);
  }, [openedAtRef]);
  if (!dictates && !speaks) return null;
  return (
    <div className="voice-page" data-testid="voice-page">
      <SettingsPage>
        {dictates && (
          <DictationGroup
            speech={speech}
            services={services}
            service={service}
            onTranscribe={() => setChoosing("list")}
            calls={connection.calls === true && callSpeech !== undefined}
            announce={announce}
            openedAtRef={openedAtRef}
          />
        )}
        {speaks && <RepliesGroup source={voice!} />}
        <SettingsGroup heading={services?.offered.length ? W.privacyAndBilling : W.privacy}>
          <SettingsCard>
            {services && services.offered.length > 0 && (
              <SettingsOpenRow
                icon={<KeyIcon />}
                title={W.own}
                line={W.ownLine}
                value={service ?? W.ownOff}
                testId="voice-own-api"
                onOpen={() => setChoosing("own")}
              />
            )}
            <SettingsOpenRow
              icon={<ShieldIcon />}
              title={W.goes}
              line={service ? W.audioTo(service) : W.stays}
              testId="voice-goes"
              onOpen={() => setShowing(true)}
            />
          </SettingsCard>
        </SettingsGroup>
      </SettingsPage>
      {showing && (
        <WhereSpeechGoes
          dictation={
            !dictates
              ? null
              : service
                ? W.audioAt(service)
                : speechWithName(services?.dictation ?? "device")
          }
          by={service ? "service" : services?.dictation === "off" ? "off" : "here"}
          calls={speaks && service !== null}
          speaks={speaks}
          onClose={() => setShowing(false)}
        />
      )}
      {(asked ?? choosing) && services && (
        <SpeechSheet
          host={speech!.services!}
          now={services}
          from={asked?.service ?? choosing!}
          asked={asked?.id}
          announce={announce}
          onClose={() => {
            setChoosing(null);
            setAsked(null);
          }}
        />
      )}
    </div>
  );
}

/** A language in its own words, with its region where `tags` has more than one of it: "Deutsch". */
export function languageName(tag: string, tags: readonly string[]): string {
  const base = (each: string) => each.split("-")[0]!;
  const several = tags.some((other) => other !== tag && base(other) === base(tag));
  const names = new Intl.DisplayNames([tag], {
    type: "language",
    languageDisplay: "standard",
    style: "short",
  });
  const name = names.of(several ? tag : base(tag)) ?? tag;
  return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
}

/** The language Dictate and calls listen for. */
function LanguageRow({
  read: { chosen, here },
  service,
  off,
  calls,
  openedAtRef,
  onChoose,
}: {
  read: SpeechLanguages;
  /** The service that listens, or null for this device: with no language chosen, it finds out itself. */
  service: string | null;
  /** Dictate listens to nothing: the language is for calls alone. */
  off: boolean;
  /** Calls are offered here too. */
  calls: boolean;
  openedAtRef: RefObject<string | null> | undefined;
  onChoose: (language: string | null) => void;
}) {
  const id = useId();
  const gone = chosen !== null && here !== null && !here.includes(chosen);
  const tags = [...(here ?? []), ...(chosen !== null && !here?.includes(chosen) ? [chosen] : [])];
  const offered = (here ?? [])
    .map((tag) => ({ tag, name: languageName(tag, tags) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // Settings has put focus on the page's title where this row wasn't there yet.
  useEffect(() => {
    if (openedAtRef?.current !== "voice-language") return;
    openedAtRef.current = null;
    if (document.activeElement?.id === "b-section-title") document.getElementById(id)?.focus();
  }, [openedAtRef, id]);
  return (
    <SettingsRow
      icon={<GlobeIcon />}
      title={W.language}
      line={
        !calls
          ? undefined
          : off
            ? W.languageForCalls
            : service && chosen === null
              ? W.languageApart(service)
              : W.languageFor
      }
    >
      <Select
        label={W.language}
        labelShown={false}
        field={{ id, className: "voice-select" }}
        testId="voice-language"
        value={chosen ?? ""}
        choices={[
          { value: "", label: service && !calls ? W.detect : W.ownLanguage },
          ...(chosen !== null && !here?.includes(chosen)
            ? [
                {
                  value: chosen,
                  label: gone ? W.missing(languageName(chosen, tags)) : languageName(chosen, tags),
                  lang: chosen,
                  disabled: gone,
                },
              ]
            : []),
          ...offered.map(({ tag, name }) => ({ value: tag, label: name, lang: tag })),
        ]}
        onChoose={(next) => onChoose(next || null)}
      />
    </SettingsRow>
  );
}

function DictationGroup({
  speech,
  services,
  service,
  onTranscribe,
  calls,
  announce,
  openedAtRef,
}: {
  speech: SpeechSource;
  /** What turns speech into text, where that is a choice. */
  services: SpeechServices | null;
  /** The service that does, by name, or null for this device or none. */
  service: string | null;
  onTranscribe: () => void;
  /** Calls are offered here too: they listen for the same language. */
  calls: boolean;
  announce: (text: string) => void;
  openedAtRef: RefObject<string | null> | undefined;
}) {
  const on = useSpeechOn(speech);
  const { languages } = speech;
  const language = useLanguages(languages, true);
  // Only where there is another language to pick, and once shown until the page closes: going back
  // to the Mac's own can leave nothing else, and the row has the focus then.
  const [offered, setOffered] = useState(false);
  if (!offered && offersLanguage(language)) setOffered(true);
  const off = services?.dictation === "off";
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
        {services && (
          <SettingsOpenRow
            icon={<MicIcon />}
            title={W.transcribe}
            line={service ? W.audioTo(service) : off ? W.disabled : undefined}
            value={speechWithName(services.dictation)}
            testId="voice-transcribe"
            onOpen={onTranscribe}
          />
        )}
        {language && offered && (!off || calls) && (
          <LanguageRow
            read={language}
            service={service}
            off={off}
            calls={calls}
            openedAtRef={openedAtRef}
            onChoose={(next) => void chooseLanguage(languages!, next)}
          />
        )}
        {!off && (
          <>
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
            <InfoCard id="dictate-switch-note">
              {service ? words.noteWith(service) : words.note}
            </InfoCard>
          </>
        )}
      </SettingsCard>
      {offered && !off && language?.here === null && (
        <p className="b-field-error" role="alert">
          {W.unreadLanguages}
        </p>
      )}
    </SettingsGroup>
  );
}

/** How a call's replies are read on this device: the voice, a sample of it, and the speed. */
function RepliesGroup({ source }: { source: VoiceSource }) {
  const kept = voiceSettings(source);
  // What is kept, and this device's voices, read as the page opens. Null names: not read yet.
  const [chosen, setChosen] = useState(kept.get);
  const [names, setNames] = useState<readonly string[] | null>(null);
  const [unread, setUnread] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const dictating = useDictatingNow();
  const reason = useId();
  const [playing, setPlaying] = useState(false);
  const playback = useRef<VoicePlayback | null>(null);
  useEffect(() => {
    let live = true;
    voiceSettings(source)
      .names()
      .then(
        (read) => live && setNames(read),
        () => live && setUnread(true),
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
  // The voice the menu shows is the one that reads: until the list is read, none can be tried.
  const voice = chosen.voice !== null && names?.includes(chosen.voice) ? chosen.voice : null;
  const waiting = chosen.voice !== null && names === null && !unread;
  const play = () => {
    setFailed(null);
    setPlaying(true);
    let over = false;
    const mine = source.sample!(W.sample, { ...chosen, voice }, (event) => {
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
          <Select
            label={W.voice}
            labelShown={false}
            field={{ className: "voice-select" }}
            testId="voice-choice"
            value={unread ? "" : (chosen.voice ?? "")}
            choices={[
              { value: "", label: W.ownVoice },
              ...(chosen.voice !== null && !unread && (gone || names === null)
                ? [
                    {
                      value: chosen.voice,
                      label: gone ? W.missing(chosen.voice) : chosen.voice,
                      disabled: gone,
                    },
                  ]
                : []),
              ...(names ?? []).map((name) => ({ value: name, label: name })),
            ]}
            onChoose={(name) => {
              stop();
              kept.chooseVoice(name || null);
              setChosen(kept.get());
            }}
          />
        </SettingsRow>
        {source.sample && (
          <div className="voice-sample">
            <button
              type="button"
              aria-label={playing ? W.stop : W.play}
              title={playing ? W.stop : W.play}
              aria-describedby={dictating ? reason : undefined}
              disabled={!playing && (dictating || waiting)}
              data-testid="voice-sample"
              onClick={playing ? stop : play}
            >
              {playing ? <StopIcon /> : <PlayIcon />}
            </button>
            <p>
              {W.sample}
              {dictating && <small id={reason}>{W.dictating}</small>}
            </p>
          </div>
        )}
        <SettingsRow icon={<SpeedIcon />} title={W.speed}>
          <Select
            label={W.speed}
            labelShown={false}
            field={{ className: "voice-select" }}
            testId="voice-speed"
            value={String(chosen.pace)}
            choices={SPEEDS.map((pace) => ({ value: String(pace), label: W.speedOf(pace) }))}
            onChoose={(pace) => {
              stop();
              kept.chooseSpeed(Number(pace));
              setChosen(kept.get());
            }}
          />
        </SettingsRow>
      </SettingsCard>
      {[unread ? W.unread : null, failed].map(
        (text, at) =>
          text && (
            <p key={at} className="b-field-error" role="alert">
              {text}
            </p>
          ),
      )}
    </SettingsGroup>
  );
}

/** Where each thing the page offers is done, and what a bot is given. */
function WhereSpeechGoes({
  dictation,
  by,
  calls,
  speaks,
  onClose,
}: {
  /** Where Dictate's speech becomes text, or null where there is no Dictate. */
  dictation: string | null;
  /** What does it: this Mac, a service somewhere else, or nothing. */
  by: "here" | "service" | "off";
  /** Say that calls stay here, where Dictate doesn't. */
  calls: boolean;
  speaks: boolean;
  onClose: () => void;
}) {
  const title = useId();
  return (
    <Dialog kind="confirm" labelledBy={title} onClose={onClose} testId="where-speech-goes">
      <div className="b-confirm voice-sheet goes-sheet">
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
          {dictation && (
            <SettingsRow
              icon={
                by === "service" ? <CloudIcon /> : by === "off" ? <MicOffIcon /> : <LaptopIcon />
              }
              title={W.dictation}
              line={dictation}
            />
          )}
          {calls && <SettingsRow icon={<LaptopIcon />} title={W.calls} line={W.here} />}
          {speaks && <SettingsRow icon={<LaptopIcon />} title={W.replies} line={W.here} />}
          <SettingsRow icon={<ChatIcon />} title={W.bot} line={W.botGets} />
        </SettingsCard>
        <div className="b-actions">
          <button type="button" className="button" data-variant="primary" onClick={onClose}>
            {W.done}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
