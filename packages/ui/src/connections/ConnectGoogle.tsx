// The cards that connect a Google account and take it away: Add an app, Connect Google (also
// signing in again, and adding a permission), and the question before Disconnect. The browser and
// the engine's confirmation are the desktop host's; a card gets only how it ended.

import type {
  GoogleAccount,
  GoogleGroup,
  GoogleOffer,
  GoogleRemoval,
  GoogleRemovalQuestion,
  GoogleSignIn,
  GoogleSignInAsk,
  HelloStamp,
} from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { AgentMark } from "../cards/parts.tsx";
import { SearchIcon } from "../icons.tsx";
import { SettingsCard, SettingsOpenRow, SettingsRow } from "../settings/parts.tsx";
import { Sheet } from "./AccountPage.tsx";
import {
  accessAfter,
  addingName,
  againLine,
  alreadyConnected,
  CHATGPT_SETTINGS,
  CLAUDE_SETTINGS,
  CONNECT_WORDS,
  canSignIn,
  cantAdd,
  connectedLine,
  goesTo,
  goesWithout,
  GROUP_NAME,
  GROUP_OF,
  groupLine,
  heldGroups,
  leftOut,
  offerChanged,
  offeredLine,
  removalQuestion,
  signInEnded,
  throughServer,
  waitingLine,
  withoutAgain,
  type SignInEnd,
} from "./connect-words.ts";
import { CalendarMark, GmailMark, GoogleMark } from "./parts.tsx";
import { SendAskOffered } from "./SendRow.tsx";
import { SERVICE_NAMES, SERVICE_WORDS } from "./service-words.ts";
import type { ServiceApp } from "./ServiceLinks.tsx";
import { ServiceMark } from "./service-marks.tsx";
import { GetT3Code } from "./T3Code.tsx";
import { ABILITY_ORDER, ABILITY_WORDS, ACCESS_WORDS, T3_WORDS } from "./words.ts";

/** How long a finished sign-in waits for its account to be listed as the engine now has it. */
const LISTED_MS = 5000;
/**
 * How long a press is made again, and how often, while the engine's connection was replaced under
 * it: right after a restart the card is a moment behind.
 */
const MOVED_MS = 5000;
const MOVED_AGAIN_MS = 200;

/** What a sign-in card is for: a new account, one account again, or one permission added to it. */
export type SignInFor =
  /** `asked`: what it was opened for, chosen from the start. */
  | { kind: "connect"; asked?: readonly GoogleGroup[] }
  /** `asked`: what a new connection asked for, when it turned out to be this listed account. */
  | { kind: "reconnect"; accountId: string; asked?: readonly GoogleGroup[] }
  | { kind: "add"; accountId: string; group: GoogleGroup };

/** For a card left open as the engine stops offering Google: it says so, and can be closed. */
export const NO_OFFER: GoogleOffer = { groups: [], disconnect: false };

/** What a card has been given and what the person chose of it. */
type Choices = {
  /** What was offered as these were last made. */
  seen: readonly GoogleGroup[];
  /** Each is a choice; else the only one there is. */
  choosing: boolean;
  chosen: readonly GoogleGroup[];
  /** What the person left out: it stays out until they choose it again. */
  left: readonly GoogleGroup[];
};
/** By what each card was opened for: one taken away as the engine restarts comes back as it was. */
const choicesOf = new WeakMap<SignInFor, Choices>();

const MARKS: Record<GoogleGroup, ReactNode> = { mail: <GmailMark />, calendar: <CalendarMark /> };

/**
 * Add an app: each app that can be connected here, and a field to find one by its name or what it
 * is for, once there is more than Google.
 */
export function AddAppDialog({
  offer,
  connected,
  services,
  t3MissingOn,
  onGoogle,
  onService,
  onClose,
}: {
  /** None where no Google account can be connected. */
  offer: GoogleOffer | undefined;
  /** A Google account is listed already. */
  connected: boolean;
  services: readonly ServiceApp[];
  /** T3 Code isn't on this computer, which its bots run on: how it is added is said. */
  t3MissingOn: string | null;
  onGoogle: () => void;
  onService: (app: ServiceApp) => void;
  onClose: () => void;
}) {
  const [find, setFind] = useState("");
  const term = find.trim().toLowerCase();
  const found = (...words: string[]) => words.some((each) => each.toLowerCase().includes(term));
  const google =
    offer && found(ACCESS_WORDS.google, offeredLine(offer.groups)) ? (
      <SettingsOpenRow
        icon={<GoogleMark size={21} />}
        tile
        title={ACCESS_WORDS.google}
        line={offeredLine(offer.groups)}
        value={connected ? CONNECT_WORDS.addAccount : CONNECT_WORDS.connect}
        onOpen={onGoogle}
      />
    ) : null;
  const others = services.filter(({ service }) =>
    found(SERVICE_NAMES[service], SERVICE_WORDS.offer[service]),
  );
  const t3Code = t3MissingOn !== null && found(T3_WORDS.name) && (
    <SettingsRow
      icon={<AgentMark />}
      tile
      title={T3_WORDS.name}
      line={T3_WORDS.install(t3MissingOn)}
      testId="t3-code-missing"
    >
      <GetT3Code onGet={onClose} />
    </SettingsRow>
  );
  return (
    <Sheet title={CONNECT_WORDS.addAnApp} testId="connections-add" onClose={onClose}>
      {services.length > 0 && (
        <div className="cx-find">
          <SearchIcon />
          <input
            className="input"
            type="search"
            aria-label={CONNECT_WORDS.findApp}
            placeholder={CONNECT_WORDS.findApp}
            autoComplete="off"
            spellCheck={false}
            // On a touch screen the keyboard would cover the apps before one is looked for.
            data-b-focus={globalThis.matchMedia?.("(pointer: coarse)").matches ? undefined : ""}
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        </div>
      )}
      {(google || t3Code || others.length > 0) && (
        <SettingsCard>
          {google}
          {others.map((app) => (
            <SettingsOpenRow
              key={app.service}
              icon={<ServiceMark service={app.service} size={20} />}
              tile
              title={SERVICE_NAMES[app.service]}
              line={
                <>
                  {SERVICE_WORDS.offer[app.service]}
                  {app.note && <span className="cx-second">{app.note}</span>}
                </>
              }
              value={app.linked ? CONNECT_WORDS.manage : CONNECT_WORDS.connect}
              onOpen={() => onService(app)}
            />
          ))}
          {t3Code}
        </SettingsCard>
      )}
      {services.length > 0 && (
        <p className="cx-none-found" role="status">
          {!google && !t3Code && others.length === 0 && CONNECT_WORDS.noApp(find.trim())}
        </p>
      )}
    </Sheet>
  );
}

/** Google's own button, in its own colours (logos/SOURCES.md). */
function GoogleButton({ ready, onPress }: { ready: boolean; onPress: () => void }) {
  return (
    <button
      // Back from the browser's wait, whose Cancel held the keyboard and went.
      ref={focusNow}
      type="button"
      className="button cx-google"
      aria-disabled={!ready || undefined}
      onClick={() => {
        if (ready) onPress();
      }}
    >
      <GoogleMark size={18} />
      {CONNECT_WORDS.continueGoogle}
    </button>
  );
}

type Step =
  | { step: "choose" }
  /** The browser is open, or the account that came of it isn't listed yet. */
  | {
      step: "waiting";
      ask: GoogleSignInAsk;
      /** The account it is for, as the press found it. */
      was: GoogleAccount | undefined;
      /** Cancel was pressed: how it ended is still the sign-in's own answer. */
      ending: boolean;
      made?: Extract<GoogleSignIn, { connectionId: string }>;
    }
  | {
      step: "ended";
      ask: GoogleSignInAsk;
      kind: SignInEnd;
    };

export function SignInDialog({
  of,
  offer,
  accounts,
  reviewed,
  stamp,
  fallbackFocus,
  onDone,
  onAgain,
  onShow,
  onClose,
}: {
  of: SignInFor;
  offer: GoogleOffer;
  accounts: readonly GoogleAccount[];
  reviewed: number;
  stamp: HelloStamp;
  fallbackFocus: RefObject<HTMLElement | null>;
  /** The account that came of it, listed, and what to say of it. */
  onDone: (accountId: string, said: string | null) => void;
  /** It is an account listed already that needs signing in again, and what was asked for. */
  onAgain: (accountId: string, asked: readonly GoogleGroup[]) => void;
  /** Shows the list, for an account that is in it already. */
  onShow: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const passes = throughServer(useClawtrateState().serviceLinks?.offered ?? []);
  // An Ask recorded for a bot is one it can send on, also where this app doesn't offer the choice.
  const offersSend = useContext(SendAskOffered);
  const sends = offersSend || accounts.some(({ bots }) => bots.some(({ send }) => send === "ask"));
  const id = useId();
  const account =
    of.kind === "connect" ? undefined : accounts.find((each) => each.id === of.accountId);
  const [step, setStep] = useState<Step>({ step: "choose" });
  // Nothing is chosen for a new account but what it was opened for. Signing in again starts from what the account holds and what
  // was just asked for. The only one there is as the card opens is nothing to choose.
  const holds = (group: GoogleGroup) =>
    account !== undefined && heldGroups(account).includes(group);
  const [choices, setChoices] = useState<Choices>(
    () =>
      choicesOf.get(of) ?? {
        seen: offer.groups,
        choosing: offer.groups.length > 1,
        chosen: offer.groups.filter(
          (group) =>
            offer.groups.length === 1 ||
            (of.kind !== "add" && (holds(group) || of.asked?.includes(group))),
        ),
        left: [],
      },
  );
  useEffect(() => void choicesOf.set(of, choices), [of, choices]);
  const { seen, choosing, chosen } = choices;
  const choose = (group: GoogleGroup, on: boolean) =>
    setChoices((now) => {
      const but = (groups: readonly GoogleGroup[]) => groups.filter((each) => each !== group);
      return on
        ? { ...now, chosen: [...but(now.chosen), group], left: but(now.left) }
        : { ...now, chosen: but(now.chosen), left: [...but(now.left), group] };
    });
  /** What changed since the last press, until the next. */
  const [changed, setChanged] = useState<string | null>(null);
  if (seen.join() !== offer.groups.join()) {
    // From here each is a choice. One that goes is never swapped for another. One that comes is
    // chosen only where the account holds it, and never once the person has left it out.
    setChoices({
      seen: offer.groups,
      choosing: true,
      chosen: offer.groups.filter((group) =>
        choosing && seen.includes(group)
          ? chosen.includes(group)
          : of.kind === "reconnect" && holds(group) && !choices.left.includes(group),
      ),
      left: choices.left,
    });
    setChanged(offerChanged(seen, offer.groups));
  }

  // The sign-in under way, for the card's end: closed any other way than by its buttons, the card
  // ends it too.
  const under = useRef<HelloStamp | null>(null);
  const end = (at: HelloStamp) =>
    void bridge.invoke({ type: "googleSignInCancel", stamp: at }).catch(() => {});
  const endLast = useRef(end);
  useEffect(() => {
    endLast.current = end;
  });
  /** Cancel was pressed, or the card went: the press isn't made again. */
  const stopped = useRef(false);
  useEffect(
    () => () => {
      stopped.current = true;
      if (under.current) endLast.current(under.current);
    },
    [],
  );
  /** The connection drawn now, what it offers, and how often that has changed. */
  const drawn = useRef(stamp);
  const offered = useRef(offer.groups);
  const turns = useRef(0);
  useEffect(() => {
    drawn.current = stamp;
    if (offered.current.join() !== offer.groups.join()) turns.current += 1;
    offered.current = offer.groups;
  });

  /**
   * Asks for the sign-in, again on the connection drawn next while the one before was replaced, but
   * never once what it was chosen from has changed, nor for a permission that isn't offered.
   */
  const asked = async (
    ask: GoogleSignInAsk,
  ): Promise<Exclude<GoogleSignIn, { kind: "moved" }> | { kind: "changed" }> => {
    const at = turns.current;
    const until = Date.now() + MOVED_MS;
    for (;;) {
      under.current = drawn.current;
      const result = await bridge
        .invoke({ type: "googleSignIn", stamp: under.current, ask })
        .catch((): GoogleSignIn => ({ kind: "failed" }));
      if (result.kind !== "moved") return result;
      await new Promise((done) => setTimeout(done, MOVED_AGAIN_MS));
      if (stopped.current) return { kind: "cancelled" };
      if (ask.kind === "add" ? !offered.current.includes(ask.group) : turns.current !== at)
        return { kind: "changed" };
      if (Date.now() > until) return { kind: "failed" };
    }
  };
  const begin = async (ask: GoogleSignInAsk) => {
    if (under.current) return;
    stopped.current = false;
    setChanged(null);
    const pressed = { step: "waiting" as const, ask, was: account };
    setStep({ ...pressed, ending: false });
    const result = await asked(ask);
    under.current = null;
    setStep((now) => {
      if ("connectionId" in result) return { ...pressed, ending: true, made: result };
      if (result.kind === "changed") return { step: "choose" };
      // The person's own Cancel: back to the choice, with nothing to say.
      return result.kind === "cancelled" && now.step === "waiting" && now.ending
        ? { step: "choose" }
        : { step: "ended", ask, kind: result.kind };
    });
  };
  const cancel = () => {
    if (step.step !== "waiting" || step.ending || !under.current) return;
    stopped.current = true;
    setStep({ ...step, ending: true });
    end(under.current);
  };

  // The account that came of it, once the list here has reached the one that has it so. The answer
  // comes before that list does, and a list grows with everything the engine records: one that only
  // moved on since the press may still have the account as it was.
  const made = step.step === "waiting" ? step.made : undefined;
  const landed = made && accounts.find((each) => each.id === made.connectionId);
  const settled = useRef(false);
  const settle = (late: boolean) => {
    if (step.step !== "waiting" || !made || settled.current) return;
    if (!landed || reviewed < made.reviewed) {
      if (late) setStep({ step: "ended", ask: step.ask, kind: "unknown" });
      return;
    }
    settled.current = true;
    if (
      made.kind === "already-connected" &&
      (landed.state !== "connected" || landed.revokePending) &&
      canSignIn(landed, offer)
    )
      onAgain(landed.id, step.ask.kind === "add" ? [step.ask.group] : step.ask.groups);
    else onDone(landed.id, saidOf(landed, made.kind, step.ask, step.was));
  };
  const settleNow = useRef(settle);
  useEffect(() => {
    settleNow.current = settle;
  });
  // After the commit that brought the list: what it opens is drawn at once.
  useEffect(() => queueMicrotask(() => settleNow.current(false)), [made, landed, reviewed]);
  useEffect(() => {
    if (!made) return;
    const timer = setTimeout(() => settleNow.current(true), LISTED_MS);
    return () => clearTimeout(timer);
  }, [made]);

  // The card's own words stay those it opened with, while the account changes under it.
  const [{ title, line }] = useState(() =>
    of.kind === "connect" || !account
      ? { title: CONNECT_WORDS.connectGoogle, line: CONNECT_WORDS.startsOff }
      : of.kind === "reconnect"
        ? {
            title: CONNECT_WORDS.signInTo(account.address),
            line: of.asked
              ? `${CONNECT_WORDS.listedAgain} ${accessAfter(account)}`
              : accessAfter(account),
          }
        : {
            title: `Add ${addingName(account, of.group)} to ${account.address}?`,
            line: againLine(account),
          },
  );
  const chooses = of.kind !== "add" && choosing;
  /** Nothing can be asked of Google here now, and why. */
  const shut =
    of.kind === "add"
      ? cantAdd(account, of.group, offer)
      : offer.groups.length === 0
        ? CONNECT_WORDS.noneNow
        : null;
  const groups = offer.groups.filter((group) => chosen.includes(group));
  const ask: GoogleSignInAsk =
    of.kind === "connect"
      ? { kind: "connect", groups }
      : of.kind === "reconnect"
        ? { kind: "reconnect", connectionId: of.accountId, groups }
        : { kind: "add", connectionId: of.accountId, group: of.group };
  const again = of.kind === "reconnect" && account !== undefined;
  const lost = again ? leftOut(account, offer) : null;
  const goes = again ? goesWithout(account, offer, groups) : null;

  let body: ReactNode;
  if (step.step === "waiting")
    body = (
      <>
        <p className="cx-waiting" role="status">
          <i className="cx-spin" aria-hidden="true" />
          {CONNECT_WORDS.waiting}
        </p>
        <div className="b-actions cx-foot">
          <button
            key="cancel"
            type="button"
            className="button"
            data-b-focus=""
            aria-disabled={step.ending || undefined}
            ref={focusNow}
            onClick={cancel}
          >
            {CONNECT_WORDS.cancel}
          </button>
        </div>
      </>
    );
  else if (step.step === "ended") {
    const ended = signInEnded(step.kind, step.ask);
    // What it asked for may be gone: the same request isn't made again, and what is there now is
    // chosen first.
    const news = shut ?? (of.kind === "add" ? null : changed);
    const since = ended.again || step.kind === "group-unavailable" ? news : null;
    const again = ended.again && since === null;
    const review = since !== null && shut === null;
    const more = again || review || ended.listed;
    body = (
      <>
        <p className="cx-ended" role="alert" data-testid="sign-in-ended">
          {since === null ? ended.text : withoutAgain(ended.text)}
        </p>
        {since && <Changed text={since} />}
        <div className="b-actions cx-foot">
          <button
            type="button"
            className="button"
            data-variant={more ? "quiet" : undefined}
            ref={more ? undefined : focusNow}
            onClick={onClose}
          >
            {CONNECT_WORDS.close}
          </button>
          {review && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              ref={focusNow}
              onClick={() => setStep({ step: "choose" })}
            >
              {CONNECT_WORDS.reviewChoices}
            </button>
          )}
          {again && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              ref={focusNow}
              onClick={() => void begin(step.ask)}
            >
              {CONNECT_WORDS.tryAgain}
            </button>
          )}
          {ended.listed && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              ref={focusNow}
              onClick={onShow}
            >
              {CONNECT_WORDS.showAccounts}
            </button>
          )}
        </div>
      </>
    );
  } else if (shut)
    body = (
      <>
        <Changed text={shut} />
        <div className="b-actions cx-foot">
          <button type="button" className="button" ref={focusNow} onClick={onClose}>
            {CONNECT_WORDS.close}
          </button>
        </div>
      </>
    );
  else
    body = (
      <>
        {of.kind !== "add" && changed && <Changed text={changed} />}
        <p className="cx-card-line">{line}</p>
        {of.kind !== "add" && (
          <div
            className="cx-choices"
            role={chooses ? "group" : undefined}
            aria-label={chooses ? CONNECT_WORDS.choose : undefined}
          >
            {offer.groups.map((group) => (
              <GroupChoice
                key={group}
                group={group}
                sends={sends}
                id={`${id}-${group}`}
                chosen={chooses ? chosen.includes(group) : null}
                onChange={(on) => choose(group, on)}
              />
            ))}
          </div>
        )}
        {lost && <p className="cx-card-line">{lost}</p>}
        <div role="status">{goes && <p className="cx-card-line">{goes}</p>}</div>
        <p className="cx-card-line">{goesTo(offer.groups)}</p>
        <p className="cx-card-line">
          {CONNECT_WORDS.training}
          <span className="cx-training">
            <a href={CLAUDE_SETTINGS} target="_blank" rel="noreferrer noopener">
              {CONNECT_WORDS.claudeSettings}
            </a>
            <a href={CHATGPT_SETTINGS} target="_blank" rel="noreferrer noopener">
              {CONNECT_WORDS.chatgptSettings}
            </a>
          </span>
        </p>
        {passes && <p className="cx-card-line">{passes}</p>}
        <div className="b-actions cx-foot">
          <button type="button" className="button" data-variant="quiet" onClick={onClose}>
            {CONNECT_WORDS.cancel}
          </button>
          <GoogleButton
            // Another offer is another button: a press begun on the last one asks for nothing.
            key={offer.groups.join()}
            ready={of.kind === "add" || groups.length > 0}
            onPress={() => void begin(ask)}
          />
        </div>
      </>
    );

  return (
    <Sheet
      title={title}
      testId="connections-sign-in"
      fallbackFocus={fallbackFocus}
      onClose={step.step === "waiting" ? cancel : onClose}
    >
      {body}
    </Sheet>
  );
}

/** What can be connected here changed while the card was open. */
const Changed = ({ text }: { text: string }) => (
  <p className="cx-card-line cx-changed" role="alert" data-testid="sign-in-changed">
    {text}
  </p>
);

/** The keyboard goes to the step's own button as the step before it goes. */
function focusNow(button: HTMLButtonElement | null) {
  const now = document.activeElement;
  if (button && (now === null || now === document.body || now.tagName === "DIALOG")) button.focus();
}

/** What to say of the account a sign-in ended at, from what the engine lists of it. */
function saidOf(
  account: GoogleAccount,
  kind: "connected" | "already-connected",
  ask: GoogleSignInAsk,
  was: GoogleAccount | undefined,
): string | null {
  // Its own page says what it needs: signed in here before, it may not work now.
  if (account.state !== "connected" || !account.confirmed || account.revokePending) return null;
  if (kind === "already-connected") return alreadyConnected(account.address);
  if (ask.kind !== "add") return connectedLine(account, ask.groups);
  const name = was ? addingName(was, ask.group) : GROUP_NAME[ask.group];
  // Google can give just one of the two Gmail permissions.
  const requested = ABILITY_ORDER.filter(
    (ability) => GROUP_OF[ability] === ask.group && !was?.offered.includes(ability),
  );
  const added = requested.find((ability) => account.offered.includes(ability));
  if (!added) return CONNECT_WORDS.notAdded(name);
  const missing = requested.find((ability) => !account.offered.includes(ability));
  return missing
    ? `Only ${ABILITY_WORDS[added].name} was added. ${ABILITY_WORDS[missing].name} still needs permission.`
    : CONNECT_WORDS.added(name);
}

/** One group: its own mark, its name and what Google is asked for; chosen, or the only one. */
function GroupChoice({
  group,
  sends,
  id,
  chosen,
  onChange,
}: {
  group: GoogleGroup;
  /** A bot can send once an email is approved. */
  sends: boolean;
  id: string;
  /** Null when it is the only one there is: nothing to choose. */
  chosen: boolean | null;
  onChange: (on: boolean) => void;
}) {
  const inside = (
    <>
      {MARKS[group]}
      <span className="cx-choice-words">
        <span id={`${id}-name`}>{GROUP_NAME[group]}</span>
        <small id={`${id}-line`}>{groupLine(group, sends)}</small>
      </span>
    </>
  );
  if (chosen === null) return <div className="cx-choice cx-only">{inside}</div>;
  return (
    <label className="cx-choice">
      {inside}
      <input
        type="checkbox"
        className="cx-tick"
        checked={chosen}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-line`}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

type Question = Extract<GoogleRemovalQuestion, { kind: "ask" }>;

/**
 * The question before Disconnect, as the engine asked it. "Only on this computer" is another
 * action, so the engine is asked its own question for it, on the account as it was reviewed here.
 */
export function DisconnectConfirm({
  account,
  question,
  reviewed,
  stamp,
  fallbackFocus,
  onEnded,
}: {
  account: GoogleAccount;
  question: Question;
  reviewed: number;
  stamp: HelloStamp;
  fallbackFocus: RefObject<HTMLElement | null>;
  onEnded: (kind: GoogleRemoval["kind"]) => void;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState<"everywhere" | "here" | null>(null);
  // Its words stay those it was asked with, while the account changes under it.
  const [words] = useState(() => removalQuestion(account));
  const waits = waitingLine(question);
  // Where the card is too tall for the window, the question is read before its answers: the
  // keyboard starts on the title, not on Cancel at the card's far end.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const words = title.current;
    const card = words?.parentElement;
    if (words && card && card.scrollHeight > card.clientHeight) {
      words.focus();
      card.scrollTop = 0;
    }
  }, []);
  const answer = (id: string, yes: boolean) =>
    bridge.invoke({ type: "googleRemovalAnswer", id, yes });
  const run = async (which: "everywhere" | "here") => {
    if (busy) return;
    setBusy(which);
    try {
      let { id } = question;
      if (which === "here") {
        const asked = await bridge.invoke({
          type: "googleRemovalAsk",
          stamp,
          connectionId: account.id,
          action: "forget",
          reviewed,
        });
        if (asked.kind !== "ask") return onEnded("failed");
        id = asked.id;
      }
      onEnded((await answer(id, true)).kind);
    } catch {
      onEnded("unknown");
    }
  };
  const cancel = () => {
    if (busy) return;
    void answer(question.id, false).catch(() => {});
    onEnded("cancelled");
  };
  return (
    <Dialog
      kind="confirm"
      role="alertdialog"
      labelledBy="cx-disconnect-title"
      describedBy={waits ? "cx-disconnect-text cx-disconnect-waits" : "cx-disconnect-text"}
      fallbackFocus={fallbackFocus}
      onClose={cancel}
      testId="connections-disconnect"
    >
      <div className="b-confirm cx-disconnect">
        <h2 id="cx-disconnect-title" ref={title} tabIndex={-1}>
          {words.title}
        </h2>
        <p id="cx-disconnect-text">{words.text}</p>
        {waits && (
          <p id="cx-disconnect-waits" className="cx-waits">
            {waits}
          </p>
        )}
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-b-focus=""
            aria-disabled={busy !== null || undefined}
            onClick={cancel}
          >
            {CONNECT_WORDS.cancel}
          </button>
          <button
            type="button"
            className="button"
            aria-disabled={busy !== null || undefined}
            onClick={() => void run("here")}
          >
            {busy === "here" ? CONNECT_WORDS.removing : CONNECT_WORDS.onlyHere}
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={busy !== null || undefined}
            onClick={() => void run("everywhere")}
          >
            {busy === "everywhere" ? words.busy : words.action}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
