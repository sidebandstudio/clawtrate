// Settings › Voice: the sheets that choose what turns Dictate's speech into text. The list; a
// service's own sheet, where the person adds their key and says yes to what is sent; and "Use your
// own API", from which every key can be taken away. A key is read from its field once, on the press
// of the button, and the field is emptied then: it is in no state of the page's.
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
  MutedIcon,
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
  announce,
  onClose,
}: {
  host: NonNullable<SpeechSource["services"]>;
  now: SpeechServices;
  from: "list" | "own";
  announce: (text: string) => void;
  onClose: () => void;
}) {
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [place, setPlace] = useState<Place>(from);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  // The dialog gives the title focus as it opens; each later place takes it here.
  const shown = useRef(place);
  useEffect(() => {
    if (shown.current === place) return;
    shown.current = place;
    heading.current?.focus();
  }, [place]);
  const go = (next: Place) => {
    setProblem(null);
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
            {service ? W.ask(nameOf(service)) : place === "own" ? W.own : W.dictation}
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
        {service ? (
          <ServiceConsent
            key={service}
            host={host}
            service={service}
            kept={now.keys.includes(service)}
            onBack={() => go("list")}
            onUsed={() => {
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
                  icon={<MutedIcon />}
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
  kept,
  onBack,
  onUsed,
}: {
  host: NonNullable<SpeechSource["services"]>;
  service: SpeechServiceId;
  /** This Mac already keeps a key for it. */
  kept: boolean;
  onBack: () => void;
  onUsed: () => void;
}) {
  const name = nameOf(service);
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const use = async () => {
    const input = field.current!;
    const key = input.value.trim();
    input.value = "";
    setFilled(false);
    setSaving(true);
    setProblem(null);
    // Within the press: the Mac app takes the yes from nothing else (preload/speech-services.ts).
    const why = await host.use(service, key || null);
    setSaving(false);
    if (!why) return onUsed();
    setProblem(why);
    input.focus();
  };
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
          placeholder={kept ? W.replace : W.paste}
          aria-invalid={problem ? true : undefined}
          data-testid="speech-key"
          onChange={(event) => setFilled(event.target.value.trim() !== "")}
        />
      </label>
      <Problem>{problem}</Problem>
      <div className="b-actions">
        <button type="button" className="button" data-variant="quiet" onClick={onBack}>
          {W.back}
        </button>
        <button
          type="submit"
          className="button"
          data-variant="primary"
          disabled={saving || (!filled && !kept)}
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
