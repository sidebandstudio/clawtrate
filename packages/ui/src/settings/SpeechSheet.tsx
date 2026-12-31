// Settings › Voice: the sheets that choose what turns Dictate's speech into text. The list; a
// service's own sheet, where the person adds their key and says yes to what is sent; and "Use your
// own API", from which every key can be taken away. A key is read from its field once, on the press
// of the button, and the field is emptied then: it is in no state of the page's. The host tries a
// new key once before it keeps it, and leaving the sheet ends that.
import {
  SPEECH_SERVICES,
  type SpeechServiceId,
  type SpeechServices,
  type SpeechSource,
  type SpeechWith,
} from "@clawtrate/core";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Confirm, Dialog } from "../bots/Dialog.tsx";
import {
  CloseIcon,
  CloudIcon,
  DevicesIcon,
  LockIcon,
  MicIcon,
  MicOffIcon,
  WalletIcon,
} from "../icons.tsx";
import {
  SettingsCard,
  SettingsChoiceRow,
  SettingsGroup,
  SettingsOpenRow,
  SettingsRow,
} from "./parts.tsx";

const nameOf = (service: SpeechServiceId) => SPEECH_SERVICES[service].name;

/** What a service's row says of its account. */
const ACCOUNT: Record<SpeechServiceId, string> = {
  openai: "Separate API billing",
  elevenlabs: "Your own API account",
};

export const SPEECH_SHEET_WORDS = {
  dictation: "Dictation",
  here: "On this Mac",
  off: "Off",
  own: "Bring your own API",
  receives: "An API would receive your audio. Your chat subscription is separate.",
  stops:
    "If the selected service is unavailable, voice stops. Clawtrate won’t switch services on its own.",
  ask: (name: string) => `Use ${name} for dictation?`,
  sent: (name: string) => `Sent to ${name}`,
  sentLine: "Audio recorded for dictation.",
  paid: "Paid by you",
  paidLine: (name: string) => `Your ${name} API account is billed separately.`,
  key: "Key on this device",
  keyLine: "Kept encrypted on this Mac. Bots and the engine never get it.",
  fails: "If the service fails, Clawtrate stops and says why.",
  field: (name: string) => `${name} API key`,
  paste: "Paste the key",
  replace: "Saved. Paste another to replace it.",
  trying: "Trying the key…",
  tries: "Clawtrate tries the key once, with a second of silence.",
  back: "Back",
  confirm: (name: string) => `Use ${name}`,
  close: "Close",
  choose: "Choose an API for dictation.",
  send: "Send dictated audio.",
  billing: "API use has separate billing. Your bot’s paid chat plan is never used as a speech key.",
  done: "Done",
  disconnectAll: "Disconnect all speech APIs",
  disconnectTitle: "Disconnect speech APIs?",
  disconnectLine: "This removes the keys from this Mac. Dictation goes back to “On this Mac”.",
  disconnect: "Disconnect",
  disconnected: "Speech APIs disconnected",
  now: (name: string) => `Dictation · ${name}`,
} as const;
const W = SPEECH_SHEET_WORDS;

/** What does the work, as a row's value. */
export const speechWithName = (chosen: SpeechWith) =>
  chosen === "device" ? W.here : chosen === "off" ? W.off : nameOf(chosen);

/** The sheet's place: the list, "Use your own API", or one service's own sheet. */
type Place = "list" | "own" | SpeechServiceId;

export function SpeechSheet({
  host,
  now,
  from,
  asked,
  announce,
  onClose,
}: {
  host: NonNullable<SpeechSource["services"]>;
  now: SpeechServices;
  from: Place;
  /** The bot's ask it opened for, on the service's own sheet, until the person leaves that. */
  asked?: number | undefined;
  announce: (text: string) => void;
  onClose: () => void;
}) {
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [place, setPlace] = useState<Place>(from);
  const [askedHere, setAskedHere] = useState(asked);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  /** A service in use now, with something the person should know of its key. */
  const [noted, setNoted] = useState<string | null>(null);
  // The dialog gives the title focus as it opens; each later place takes it here.
  const at = noted === null ? place : "noted";
  const shown = useRef<string>(at);
  useEffect(() => {
    if (shown.current === at) return;
    shown.current = at;
    heading.current?.focus();
  }, [at]);
  const go = (next: Place) => {
    setProblem(null);
    setAskedHere(undefined);
    setPlace(next);
  };
  const leave = async (next: "device" | "off") => {
    if (next === now.dictation) return onClose();
    const why = await host.leave(next);
    if (why) return setProblem(why);
    announce(W.now(speechWithName(next)));
    onClose();
  };
  const disconnect = async () => {
    setAsking(false);
    const why = await host.disconnect();
    if (why) return setProblem(why);
    announce(W.disconnected);
    onClose();
  };
  const service = place === "list" || place === "own" ? null : place;
  return (
    <Dialog kind="confirm" labelledBy={title} onClose={onClose} testId="speech-sheet">
      <div className="b-confirm voice-sheet speech-sheet">
        <div className="voice-sheet-head">
          <h2 id={title} ref={heading} tabIndex={-1}>
            {service
              ? noted === null
                ? W.ask(nameOf(service))
                : W.now(nameOf(service))
              : place === "own"
                ? W.own
                : W.dictation}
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
        {noted !== null ? (
          <>
            <p role="alert">{noted}</p>
            <div className="b-actions">
              <button type="button" className="button" data-variant="primary" onClick={onClose}>
                {W.done}
              </button>
            </div>
          </>
        ) : service ? (
          <ServiceConsent
            key={service}
            host={host}
            service={service}
            asked={askedHere}
            kept={now.keys.includes(service)}
            onBack={() => go("list")}
            onUsed={(says) => {
              if (says !== null) return setNoted(says);
              announce(W.now(nameOf(service)));
              onClose();
            }}
          />
        ) : place === "own" ? (
          <>
            <p>{W.choose}</p>
            <SettingsCard>
              <SettingsOpenRow
                icon={<MicIcon />}
                title={W.dictation}
                line={W.send}
                value={now.dictation === "device" ? W.off : speechWithName(now.dictation)}
                testId="speech-own-dictation"
                onOpen={() => go("list")}
              />
            </SettingsCard>
            <p className="speech-billing">
              <WalletIcon />
              {W.billing}
            </p>
            <Problem>{problem}</Problem>
            <div className="b-actions">
              {now.keys.length > 0 && (
                <button
                  type="button"
                  className="button speech-disconnect"
                  data-variant="quiet"
                  data-testid="speech-disconnect"
                  onClick={() => setAsking(true)}
                >
                  {W.disconnectAll}
                </button>
              )}
              <button type="button" className="button" data-variant="primary" onClick={onClose}>
                {W.done}
              </button>
            </div>
          </>
        ) : (
          <>
            <SettingsCard>
              <SettingsChoiceRow
                icon={<DevicesIcon />}
                title={W.here}
                chosen={now.dictation === "device"}
                testId="speech-with-device"
                onChoose={() => void leave("device")}
              />
            </SettingsCard>
            {now.offered.length > 0 && (
              <SettingsGroup heading={W.own} foot={W.receives}>
                <SettingsCard>
                  {now.offered.map((each) => (
                    <SettingsChoiceRow
                      key={each}
                      icon={<CloudIcon />}
                      title={nameOf(each)}
                      line={ACCOUNT[each]}
                      chosen={now.dictation === each}
                      testId={`speech-with-${each}`}
                      // The one in use too: its sheet is where another key goes in.
                      onChoose={() => go(each)}
                    />
                  ))}
                </SettingsCard>
              </SettingsGroup>
            )}
            <SettingsGroup foot={now.offered.length > 0 ? W.stops : undefined}>
              <SettingsCard>
                <SettingsChoiceRow
                  icon={<MicOffIcon />}
                  title={W.off}
                  chosen={now.dictation === "off"}
                  testId="speech-with-off"
                  onChoose={() => void leave("off")}
                />
              </SettingsCard>
            </SettingsGroup>
            <Problem>{problem}</Problem>
          </>
        )}
      </div>
      {asking && (
        <Confirm
          title={W.disconnectTitle}
          text={W.disconnectLine}
          action={W.disconnect}
          onAction={() => void disconnect()}
          onCancel={() => setAsking(false)}
        />
      )}
    </Dialog>
  );
}

const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className="b-field-error" role="alert">
      {children}
    </p>
  ) : null;

/** What is sent and to whom, who pays, where the key stays; then the key, and one yes. */
function ServiceConsent({
  host,
  service,
  asked,
  kept,
  onBack,
  onUsed,
}: {
  host: NonNullable<SpeechSource["services"]>;
  service: SpeechServiceId;
  asked: number | undefined;
  /** This Mac already keeps a key for it. */
  kept: boolean;
  onBack: () => void;
  /** It is in use, with what there is to say of its key. */
  onUsed: (says: string | null) => void;
}) {
  const name = nameOf(service);
  const note = useId();
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [saving, setSaving] = useState(false);
  /** A pasted key is on its way: until it is answered, nothing here says it is saved. */
  const [trying, setTrying] = useState(false);
  /** One was pasted and not taken: the button no longer uses the key kept before it by itself. */
  const [turnedDown, setTurnedDown] = useState(false);
  // A refused replacement says nothing about whether the saved key can still be read.
  const [savedUseFailed, setSavedUseFailed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Back, Close or Escape: a key still being tried isn't kept, and its answer comes to nobody.
  const here = useRef(false);
  // The host may be handed over as a new copy each time: only leaving the sheet ends a try.
  const stopUse = useRef(host.stopUse);
  const onAsked = useRef(asked === undefined ? undefined : host.onAsked);
  useEffect(() => {
    here.current = true;
    const stop = stopUse.current;
    const say = onAsked.current;
    say?.(asked!);
    return () => {
      here.current = false;
      stop();
      // Not where React only runs the effect twice, as it does in development.
      if (say) queueMicrotask(() => here.current || say(null));
    };
  }, [asked]);
  const use = async () => {
    const input = field.current!;
    const key = input.value.trim();
    input.value = "";
    setFilled(false);
    setSaving(true);
    setTrying(key !== "");
    setProblem(null);
    // Within the press: the Mac app takes the yes from nothing else (preload/speech-services.ts).
    const using = host.use(service, key || null);
    // The button is off until the answer comes, and would drop the focus out of the sheet.
    input.focus();
    const { used, says } = await using;
    if (!here.current) return;
    setSaving(false);
    setTrying(false);
    if (used) return onUsed(says);
    if (key) setTurnedDown(true);
    else setSavedUseFailed(true);
    setProblem(says);
    input.focus();
  };
  /** With an empty field the button uses the key kept already. */
  const usesKept = kept && !turnedDown;
  /** Only a new key is tried, never the one kept already. */
  const tries = !problem && (filled || trying || !usesKept);
  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <SettingsCard>
        <SettingsRow icon={<MicIcon />} title={W.sent(name)} line={W.sentLine} />
        <SettingsRow icon={<WalletIcon />} title={W.paid} line={W.paidLine(name)} />
        <SettingsRow icon={<LockIcon />} title={W.key} line={W.keyLine} />
      </SettingsCard>
      <p className="sp-group-foot">{W.fails}</p>
      <label className="b-field">
        <span>{W.field(name)}</span>
        <input
          ref={field}
          className="input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          readOnly={saving}
          placeholder={trying ? W.trying : kept && !savedUseFailed ? W.replace : W.paste}
          aria-invalid={problem ? true : undefined}
          aria-describedby={tries ? note : undefined}
          data-testid="speech-key"
          onChange={(event) => {
            setFilled(event.target.value.trim() !== "");
            setProblem(null);
          }}
        />
      </label>
      <div className="b-field-note">
        <p className="sp-group-foot" id={note} data-covered={tries ? undefined : ""}>
          {W.tries}
        </p>
        <Problem>{problem}</Problem>
      </div>
      {/* The field has the focus already, so its new placeholder alone may not be read out. */}
      <p className="visually-hidden" role="status">
        {trying && W.trying}
      </p>
      <div className="b-actions">
        <button type="button" className="button" data-variant="quiet" onClick={onBack}>
          {W.back}
        </button>
        <button
          type="submit"
          className="button"
          data-variant="primary"
          disabled={saving || (!filled && !usesKept)}
          aria-busy={saving || undefined}
          // The Mac app's guard takes a yes only from a press on this id.
          data-testid="speech-use"
          onClick={() => void use()}
        >
          {W.confirm(name)}
        </button>
      </div>
    </form>
  );
}
