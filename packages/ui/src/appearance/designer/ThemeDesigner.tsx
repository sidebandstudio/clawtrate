// The theme designer, at the top of Settings › Appearance: a theme described in words, asked of one
// of the person's own agents, and put in use across the app at once, with Refine, New and Undo.
// Without the question call, Appearance still offers the local wallpaper picker.

import { signInTarget } from "../../setup/SignInButton.tsx";
import { requestAgentsPage } from "../../setup/agents-page.ts";
import { requestProvidersPage } from "../../bots/providers-page.ts";
import { runsComputer } from "../../access.ts";
import { themePanel, useEditingTheme } from "../theme-panel.ts";
import { ImageChoice } from "./ImageChoice.tsx";
import { imagePlan, imagePreference, rememberImages } from "./image-plan.ts";
import { painterFor, artworkChoice } from "./illustration.ts";
import { readAskCapabilities, type AskableSubscriptions } from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import { useBridge, useClawtrateState } from "../../bridge.tsx";
import { haptic } from "../../haptics.ts";
import { ArrowUpIcon, CheckIcon, ChevronIcon, ClockIcon, UndoIcon } from "../../icons.tsx";
import { Menu, type MenuEntry } from "../../Menu.tsx";
import { CloseSettings } from "../../settings-close.ts";
import { useUndoOffer } from "../../undo-shortcut.ts";
import { AdjustTheme } from "../AdjustTheme.tsx";
import { ownPicture } from "../scene.ts";
import {
  askableKey,
  askableOf,
  choiceOf,
  forgetDroppedLevel,
  readAskableSubscriptions,
  rememberChoice,
  scaleOf,
  type Askable,
  type Choice,
} from "./choices.ts";
import { DesignerHeader } from "./DesignerHeader.tsx";
import { EffortScale, HIGHER_COSTS } from "./EffortScale.tsx";
import type { HostPick, ThemeDesignerHost } from "./host.ts";
import { designerProgress, STOPPED_LINE, type DesignerProgress } from "./progress.ts";
import { PaletteInspection } from "./PaletteInspection.tsx";
import { useReferences } from "./References.tsx";
import {
  canSuggest,
  designerSession,
  picturePrompt,
  selectedTheme,
  turnsFor,
  QUESTION_MAX_CHARS,
  undoable,
  savedDuringEdit,
  type AskOutcome,
  type DesignerSession,
} from "./session.ts";
import "./designer.css";

/** Under the box: what a question costs; with what a higher level costs while a scale shows. */
export const COST_LINE = "Uses your plan, like any message.";
export const costLine = (scale: boolean) => (scale ? `${COST_LINE} ${HIGHER_COSTS}` : COST_LINE);
/** Where no agent of the person's can be asked yet. */
export const NO_AGENT_LINE = "Designing a theme needs Claude Code or Codex.";
/**
 * Where a chat's `/theme` brought its words: the subscription it remembered, by name where one is
 * known, can't be asked.
 */
export const unavailableLine = (name?: string) =>
  name === undefined
    ? "Choose where to design this."
    : `${name} isn't available now, so choose where to design this.`;
const PLACEHOLDER = "Describe a color palette…";

/** Setup waits behind Settings. A named subscription opens inside Settings instead. */
function StudioSetup({ subscription }: { subscription?: string }) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const close = useContext(CloseSettings);
  const target = (current: typeof state) => {
    const { connection, engineAgents } = current;
    if (
      !connection.engine ||
      connection.status !== "connected" ||
      !connection.canManage ||
      !connection.canOperate ||
      connection.saved !== undefined ||
      !runsComputer(connection) ||
      connection.gatewayId !== state.connection.gatewayId ||
      connection.target !== state.connection.target
    )
      return null;
    if (subscription) return signInTarget(current, subscription);
    return engineAgents?.some(({ agent }) => agent === "claude" || agent === "codex")
      ? { agent: null }
      : null;
  };
  const shown = target(state);
  if (!shown || (shown.agent !== undefined && !close)) return null;
  const open = () => {
    const next = target(bridge.getState());
    if (!next || next.agent !== shown.agent) return;
    if (next.agent === undefined) {
      if (shown.agent === undefined && next.account === shown.account)
        requestProvidersPage(next.account);
    } else if (close && requestAgentsPage(next.agent)) close();
  };
  return (
    <button className="button" type="button" data-size="sm" onClick={open}>
      {subscription ? "Sign in" : "Set up"}
    </button>
  );
}

function Spark() {
  return (
    <svg className="td-spark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 2c.7 5 3 7.3 8 8-5 .7-7.3 3-8 8-.7-5-3-7.3-8-8 5-.7 7.3-3 8-8Z" />
      <path d="M18.5 14.5c.3 2 1 2.7 3 3-2 .3-2.7 1-3 3-.3-2-1-2.7-3-3 2-.3 2.7-1 3-3Z" />
    </svg>
  );
}

function DieMark() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="16" height="16" rx="4" transform="rotate(-9 12 12)" />
      <path d="M8.5 9h.01M12 12h.01M15.5 15h.01" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function StopMark() {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  );
}

/** A theme new to the saved ones, asked for on the card: confirmed. One changed in place is not. */
async function confirmNew(asked: Promise<AskOutcome>): Promise<AskOutcome> {
  const outcome = await asked;
  if ("kept" in outcome && (!("copied" in outcome.kept) || outcome.kept.copied === true))
    haptic("confirm");
  return outcome;
}

/** Send on the card: the header is told whether the question makes a new theme or refines one. */
export const askFromCard = (
  session: DesignerSession,
  progress: DesignerProgress,
  host: ThemeDesignerHost,
  choice: Choice,
) =>
  progress.asking(session.refining(host) ? "refine" : "new", () =>
    confirmNew(session.ask(host, choice)),
  );

/** Only Stop ends a Studio question. Escape is free to leave Settings. */
export function stopFromCard(session: DesignerSession, progress: DesignerProgress) {
  session.stop();
  progress.stopped();
}

export function toggleExtended(session: DesignerSession, host: ThemeDesignerHost, next: boolean) {
  if (session.get().asking) stopFromCard(session, designerProgress(session));
  const result = host.chooseExtended?.(next);
  if (host.extended?.() === next) haptic("align");
  return result?.line ?? "";
}

function useSession(session: DesignerSession) {
  return useSyncExternalStore(session.subscribe, session.get, session.get);
}

const NO_PICKS: readonly HostPick[] = [];
const NO_SUBSCRIBE = () => () => {};

/** The picks in the gallery and the mode switch that Undo can step back through. */
function usePicks(host: ThemeDesignerHost): readonly HostPick[] {
  const picks = () => host.picks?.() ?? NO_PICKS;
  return useSyncExternalStore(host.subscribe ?? NO_SUBSCRIBE, picks, picks);
}

/** A theme the designer made, as its Undo names it: a refinement saved over one, or a new one. */
const keptChange = (kept: { updated?: true }) => (kept.updated ? "theme edit" : "new theme");

/** The subscriptions the engine says can be asked, read when the card is shown. */
function useAskable() {
  const bridge = useBridge();
  const key = askableKey(useClawtrateState());
  const [read, setRead] = useState<{ key: string; listed: AskableSubscriptions | null } | null>(
    null,
  );
  useEffect(() => {
    let alive = true;
    void readAskableSubscriptions(bridge).then((listed) => {
      if (alive) setRead({ key, listed });
    });
    return () => {
      alive = false;
    };
  }, [bridge, key]);
  return read?.key === key ? read.listed : undefined;
}

function pickerLabels(askable: readonly Askable[], choice: Choice) {
  const subscription = askable.find((each) => each.subscription === choice.subscription);
  const model = subscription?.models.find((each) => each.id === choice.model);
  return { agent: subscription?.name ?? "", model: model?.name ?? choice.model };
}

function Picker({
  askable,
  choice,
  disabled,
  onChoose,
}: {
  askable: readonly Askable[];
  choice: Choice;
  disabled: boolean;
  onChoose: (choice: Choice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const { agent, model } = pickerLabels(askable, choice);
  const entries: MenuEntry[] = askable.flatMap((each) => [
    { kind: "label", text: each.name } as const,
    ...each.models.map((listed): MenuEntry => ({
      kind: "radio",
      label: listed.name,
      checked: each.subscription === choice.subscription && listed.id === choice.model,
      onSelect: () => onChoose({ subscription: each.subscription, model: listed.id }),
    })),
  ]);
  return (
    <div className="td-pick">
      <button
        type="button"
        className="td-model"
        ref={setTrigger}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Choose theme model: ${agent}, ${model}`}
        title={agent}
        onClick={() => setOpen(!open)}
      >
        <span className="td-agent">{agent}</span>
        <span>{model}</span>
        <ChevronIcon />
      </button>
      {open && (
        <Menu
          label="Choose theme model"
          className="td-menu"
          entries={entries}
          trigger={trigger}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) trigger?.focus();
          }}
        />
      )}
    </div>
  );
}

/** The card, once the engine has said which subscriptions can be asked; none where it can't. */
export function ThemeDesigner({ host }: { host: ThemeDesignerHost }) {
  const listed = useAskable();
  const session = designerSession(useBridge());
  // Leaving Appearance ends the line a `/theme` left. A trial unmount and mount in the same commit
  // (React's strict mode) is not leaving.
  const leaving = useRef<{ back: boolean } | null>(null);
  useEffect(() => {
    if (leaving.current) leaving.current.back = true;
    return () => {
      const left = { back: false };
      leaving.current = left;
      queueMicrotask(() => {
        if (!left.back) session.settle();
      });
    };
  }, [session]);
  if (listed === undefined) return null;
  return listed ? (
    <DesignerCard host={host} listed={listed} />
  ) : host.wallpaper ? (
    <LocalWallpaper host={host} />
  ) : (
    <ExtendedSwitch host={host} session={session} standalone />
  );
}

function LocalWallpaper({ host }: { host: ThemeDesignerHost }) {
  const session = designerSession(useBridge());
  const studio = useSession(session);
  const refs = useReferences(session, studio, host);
  const last = usePicks(host).length ? undefined : undoable(studio).at(-1);
  // Cmd/Ctrl+Z runs the Undo shown here (#3355).
  useUndoOffer(last ? () => session.undo() : null, last);
  return (
    <div className="td-card">
      <form className="td-composer" ref={refs.anchor} onSubmit={(event) => event.preventDefault()}>
        {refs.previews}
        <div className="td-ask-line">
          <span className="td-photo-notice">Drop a picture for a local wallpaper.</span>
          {refs.add}
          {last && (
            <button
              className="td-link"
              type="button"
              aria-label={`Undo ${keptChange(last)}`}
              title={`Undo ${keptChange(last)}`}
              onClick={() => session.undo()}
            >
              Undo
            </button>
          )}
        </div>
      </form>
      <ExtendedSwitch host={host} session={session} standalone />
    </div>
  );
}

function ExtendedSwitch({
  host,
  session,
  standalone = false,
  controls,
}: {
  host: ThemeDesignerHost;
  session: DesignerSession;
  standalone?: boolean;
  controls?: ReactNode;
}) {
  const extended = host.extended ?? (() => false);
  const on = useSyncExternalStore(host.subscribe ?? NO_SUBSCRIBE, extended, extended);
  // Adjust frames a picture, so a colors-only theme has nothing for it to adjust.
  const pictured = () => {
    const theme = host.source?.();
    return !theme || ownPicture(theme);
  };
  const adjustable = useSyncExternalStore(host.subscribe ?? NO_SUBSCRIBE, pictured, pictured);
  const picks = usePicks(host);
  const [line, setLine] = useState("");
  // Standalone, the switch's own Undo of a layout pick, which Cmd/Ctrl+Z runs too (#3355).
  const undoPick =
    standalone && (picks.at(-1)?.kind === "extended" || picks.at(-1)?.kind === "adjust")
      ? () => setLine(host.undoPick?.()?.line ?? "")
      : null;
  useUndoOffer(undoPick, picks.at(-1));
  const [adjusting, setAdjusting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const studio = useSession(session);
  const fresh = studio.asking ? designerProgress(session).get().making === "new" : studio.fresh;
  if (!host.chooseExtended) return null;
  return (
    <>
      <div className="td-extended">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-describedby={controls ? undefined : "td-extended-help"}
          onClick={() => setLine(toggleExtended(session, host, !on))}
        >
          <span className="td-track" aria-hidden="true" />
          Extended theme
        </button>
        {controls ?? (
          <span id="td-extended-help">{on ? "Wallpaper, chat and sidebars" : "Colors only"}</span>
        )}
        {on && adjustable && !fresh && (
          <button
            type="button"
            className="td-adjust"
            ref={trigger}
            aria-haspopup="dialog"
            disabled={studio.asking}
            onClick={() => {
              if (!themePanel.allowsChoice()) return;
              setLine("");
              setAdjusting(true);
            }}
          >
            Adjust
            <ChevronIcon />
          </button>
        )}
        {adjusting && (
          <AdjustTheme
            close={(message) => {
              setAdjusting(false);
              setLine(message ?? "");
              requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
            }}
          />
        )}
        {undoPick && (
          <button
            type="button"
            className="td-link"
            aria-label={`Undo ${host.undoes?.()}`}
            title={`Undo ${host.undoes?.()}`}
            onClick={undoPick}
          >
            <UndoIcon />
            Undo
          </button>
        )}
      </div>
      {line && (
        <p role="alert" className="td-none">
          {line}
        </p>
      )}
    </>
  );
}

export function DesignerCard({
  host,
  listed,
}: {
  host: ThemeDesignerHost;
  listed: AskableSubscriptions;
}) {
  const bridge = useBridge();
  const { accounts, connection } = useClawtrateState();
  const session = designerSession(bridge);
  const studio = useSession(session);
  const progress = designerProgress(session);
  const stopped = useSyncExternalStore(
    progress.subscribe,
    () => progress.get().stopped,
    () => progress.get().stopped,
  );
  const picks = usePicks(host);
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () =>
      session.showStudio(
        () =>
          typeof document === "undefined" ||
          (document.hasFocus() &&
            document.visibilityState === "visible" &&
            !!field.current?.getClientRects().length),
      ),
    [session],
  );
  const selected = () => selectedTheme(host);
  const target = useSyncExternalStore(host.subscribe ?? NO_SUBSCRIBE, selected, selected);
  const turns = turnsFor(studio, target);
  const [history, setHistory] = useState(false);
  const expanded = history && turns.length > 1;
  useEffect(() => {
    setHistory(false);
  }, [target, studio.fresh, studio.asking]);
  const [picked, setPicked] = useState<Choice | null>(null);

  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    let width = 0;
    const fit = () => {
      if (width === box.clientWidth) return;
      width = box.clientWidth;
      box.style.height = "auto";
      box.style.height = `${Math.min(128, box.scrollHeight)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [studio.question, studio.references, listed]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [studio.turns, studio.failure, expanded, target, studio.fresh]);

  const askable = askableOf(accounts, listed);
  const choice = choiceOf(askable, picked ?? undefined);
  const scale = choice && scaleOf(askable, choice);
  // A question carries the level the scale stands at as it is sent.
  const designer = choice && (scale ? { ...choice, effort: scale.level } : choice);
  // A level kept for a model that no longer lists it is forgotten.
  useEffect(() => forgetDroppedLevel(askableOf(accounts, listed)), [accounts, listed]);
  const close = useContext(CloseSettings);
  // Refining: the theme in use, by its name, which the next question changes.
  const refiningName = session.refining(host) ? host.current().name : undefined;
  // Undo steps back through the last thing done here: a pick made after a theme was made comes
  // off first, since making a theme clears the picks before it. Its name says what it takes back.
  const lastKept = undoable(studio).at(-1);
  // A gallery-only save leaves earlier picks in the history.
  const lastPick = lastKept?.aside?.after === picks.at(-1) ? undefined : picks.at(-1);
  const undoTitle = lastPick
    ? `Undo ${host.undoes?.()}`
    : lastKept !== undefined
      ? `Undo ${keptChange(lastKept)}`
      : null;
  /** The card's Undo: the last pick off first, else the last theme made here. */
  const undoHere = () => {
    if (!lastPick) return session.undo();
    const done = host.undoPick?.();
    haptic("return");
    if (done) session.tell(done.line);
  };
  // Cmd/Ctrl+Z runs it while it is shown and can be pressed (#3355).
  useUndoOffer(undoTitle !== null && !studio.asking ? undoHere : null, lastPick ?? lastKept);
  const shown = turns.at(-1);
  const replaced = studio.fresh ? studio.replaced : null;
  /** Kept with its subscription's name, and the level only where its model lists it. */
  const keep = (next: Choice) => {
    const name = askable.find((each) => each.subscription === next.subscription)?.name;
    const { subscription, model, effort } = next;
    const offered = effort !== undefined && scaleOf(askable, next)?.level === effort;
    const kept = { subscription, model, ...(offered ? { effort } : {}) };
    rememberChoice(name === undefined ? kept : { ...kept, name });
    setPicked(kept);
  };
  // Another subscription or model: a level the person chose for the model in force (the choice
  // carries one only then) stays where the next model lists it; elsewhere, and where the scale
  // only started at a default, the next model starts at its own default. A level kept for a model
  // the card no longer shows is never brought back.
  const choose = (next: Choice) => {
    const effort = choice?.effort;
    keep(effort === undefined ? next : { ...next, effort });
    session.settle();
  };
  const setLevel = (effort: string) => {
    if (choice) keep({ subscription: choice.subscription, model: choice.model, effort });
  };
  // What a question can send: a moving wallpaper's reference is only ever local (#3353).
  const count = studio.references.filter((reference) => !reference.moving).length;
  const [preference, prefer] = useState(imagePreference);
  const [needsPlan, showPlanHelp] = useState(false);
  const imageSubscription = choice?.recipient === "Codex" ? choice.subscription : "codex";
  const [replace, allowReplace] = useState<{ target: string; wallpaper: string }>();
  const extended = useSyncExternalStore(
    host.subscribe ?? NO_SUBSCRIBE,
    host.extended ?? (() => false),
    host.extended ?? (() => false),
  );
  const picture = refiningName ? host.picture?.() : undefined;
  const local = picture && !picture.generated ? picture.id : undefined;
  useEffect(() => allowReplace(undefined), [local, target, extended]);
  const painter = designer && painterFor(askable, designer);
  const labels = designer && pickerLabels(askable, designer);
  const plan =
    labels &&
    imagePlan({
      extended,
      available: !!host.prepareArtwork && !!readAskCapabilities(listed.asks)?.codex?.illustration,
      model: `${labels.agent} ${labels.model}`,
      preference: painter ? preference : "no",
      references: count,
      ...(picture ? { base: picture.generated ? "illustration" : { wallpaper: picture.id } } : {}),
      ...(replace?.target === target ? { replace: replace.wallpaper } : {}),
    });
  const artwork = artworkChoice(painter ?? undefined, plan ?? undefined, picture?.id, target);
  const refs = useReferences(session, studio, host, choice?.recipient, !!artwork?.edit);
  const undoDraft = () => {
    session.undoReuse();
    field.current?.focus({ preventScroll: true });
  };
  const draftBusy = studio.asking || refs.reading;
  useUndoOffer(replaced && !draftBusy ? undoDraft : null, replaced ?? undefined);
  const asked = designer && artwork ? { ...designer, artwork } : designer;
  // While the theme panel has an edit open, Studio's send waits for it (#3384).
  const editingTheme = useEditingTheme();
  const ready =
    editingTheme === null &&
    !refs.reading &&
    !refs.unsupported &&
    (count > 0 || studio.question.trim() !== "");
  const send = () => {
    if (!asked || studio.asking || !ready) return;
    void askFromCard(session, progress, host, asked);
  };
  const surprise = () => {
    // Surprise me asks too: it waits for an open edit, as send does (#3384).
    if (!asked || !canSuggest(studio) || refs.reading || editingTheme !== null) return;
    haptic("align");
    const suggestion = asked.artwork
      ? { ...asked, artwork: { ...painter!, references: false } }
      : asked;
    void progress.asking("new", () => confirmNew(session.surprise(host, suggestion)));
  };
  useLayoutEffect(() => {
    if (!studio.asking) return;
    const card = field.current?.closest(".td-card");
    const body = card?.closest(".b-section-body");
    if (card && body && card.getBoundingClientRect().top < body.getBoundingClientRect().top)
      card.scrollIntoView({
        block: card.clientHeight > body.clientHeight ? "end" : "start",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
  }, [studio.asking]);
  const stop = () => stopFromCard(session, progress);
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // A held key asks for nothing (#5578).
      if (!event.repeat) send();
    }
  };

  return (
    <section
      className="td-card"
      aria-labelledby="td-title"
      data-asking={studio.asking || undefined}
    >
      <DesignerHeader
        host={host}
        designer={studio}
        record={progress}
        images={!!choice?.recipient}
      />
      <div className="td-top">
        <Spark />
        <h4 id="td-title">Studio</h4>
        <div className="td-tools">
          {choice && turns.length > 1 && (
            <button
              type="button"
              className="td-link td-history"
              title="Conversation history"
              aria-label="Conversation history"
              aria-pressed={expanded}
              onClick={() => setHistory(!expanded)}
            >
              <ClockIcon />
            </button>
          )}
          {undoTitle !== null && (
            <button
              type="button"
              className="td-link"
              disabled={studio.asking}
              aria-label={undoTitle}
              title={undoTitle}
              onClick={undoHere}
            >
              <UndoIcon />
              Undo
            </button>
          )}
          {choice && (
            <div className="td-intent" role="group" aria-label="Theme action">
              <button
                type="button"
                className="td-link"
                title={"Update " + host.current().name}
                aria-pressed={!!refiningName}
                disabled={studio.asking || refs.reading}
                onClick={() => {
                  if (!refiningName) session.refine(host);
                  haptic("align");
                  field.current?.focus();
                }}
              >
                Refine
              </button>
              <button
                type="button"
                className="td-link"
                title="Create a separate theme"
                aria-pressed={!refiningName}
                disabled={studio.asking || refs.reading}
                onClick={() => {
                  if (refiningName) session.startNew(host);
                  haptic("align");
                  field.current?.focus();
                }}
              >
                New
              </button>
            </div>
          )}
        </div>
      </div>
      {askable.length === 0 || choice === null ? (
        <>
          <p className="td-none">
            {NO_AGENT_LINE} <StudioSetup />
          </p>
          {host.wallpaper && (
            <form
              className="td-composer"
              ref={refs.anchor}
              onSubmit={(event) => event.preventDefault()}
            >
              {refs.previews}
              <div className="td-ask-line">
                <span className="td-photo-notice">Drop a picture for a local wallpaper.</span>
                {refs.add}
              </div>
            </form>
          )}
        </>
      ) : (
        <>
          {(shown ||
            studio.failure ||
            studio.note ||
            studio.unavailable ||
            stopped ||
            replaced) && (
            <div className="td-thread" role="log" aria-label="Theme conversation" ref={log}>
              {(expanded ? turns : turns.slice(-1)).map((turn) => (
                <div className="td-turn" key={turn.id}>
                  <p className="td-you">{turn.text}</p>
                  <p className="td-reply">
                    <CheckIcon />
                    <span>{turn.reply}</span>
                    {close && turn === shown && (
                      <button type="button" className="td-link td-show" onClick={close}>
                        View in chat
                        <ChevronIcon />
                      </button>
                    )}
                  </p>
                  <PaletteInspection
                    turn={turn}
                    disabled={studio.asking || refs.reading}
                    reuse={() => {
                      session.reuse(host, turn);
                      haptic("align");
                      field.current?.focus({ preventScroll: true });
                    }}
                  />
                </div>
              ))}
              {studio.failure && (
                <p role="alert" className="td-error">
                  {studio.failure}
                  {studio.signIn &&
                    studio.signInOn != null &&
                    studio.signInOn === connection.gatewayId && (
                      <>
                        {" "}
                        <StudioSetup subscription={studio.signIn} />
                      </>
                    )}
                </p>
              )}
              {replaced && (
                <p role="status" className="td-none td-replaced">
                  <span>Copied the prompt into New, replacing your draft.</span>
                  <button
                    type="button"
                    className="td-link"
                    aria-label="Undo replacing your draft"
                    disabled={draftBusy}
                    onClick={undoDraft}
                  >
                    Undo
                  </button>
                </p>
              )}
              {studio.note && (
                <p role="status" className="td-none">
                  {studio.note}
                </p>
              )}
              {studio.unavailable && (
                <p role="status" className="td-none">
                  {unavailableLine(studio.unavailable.name)}
                </p>
              )}
              {stopped && (
                <p role="status" className="td-none">
                  {STOPPED_LINE}
                </p>
              )}
            </div>
          )}
          <form
            className="td-composer"
            data-keeps-words=""
            ref={refs.anchor}
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            {refs.previews}
            <div className="td-ask-line">
              <textarea
                aria-label="Describe a theme"
                aria-description={refiningName ? "Updates " + refiningName : "Creates a new theme"}
                ref={field}
                rows={1}
                value={studio.question}
                maxLength={QUESTION_MAX_CHARS}
                readOnly={studio.asking}
                placeholder={
                  count
                    ? count === 1
                      ? "Use this reference or add directions…"
                      : "Use these references or add directions…"
                    : refiningName !== undefined
                      ? `Refine ${refiningName}${extended ? "" : " colors"}…`
                      : extended
                        ? "Describe a theme…"
                        : PLACEHOLDER
                }
                onChange={(event) => session.type(event.target.value)}
                onKeyDown={onKey}
              />
              {refs.add}
            </div>
            <div className="td-bar">
              <Picker
                askable={askable}
                choice={choice}
                disabled={studio.asking}
                onChoose={choose}
              />
              {scale && (
                <EffortScale
                  levels={scale.levels}
                  level={scale.level}
                  disabled={studio.asking}
                  onChange={setLevel}
                />
              )}
              <button
                type="button"
                className="td-link td-surprise"
                aria-label="Surprise me"
                title="Generate a surprise theme"
                disabled={!canSuggest(studio) || refs.reading || editingTheme !== null}
                onClick={surprise}
              >
                <DieMark />
                <span>Surprise me</span>
              </button>
              {studio.asking ? (
                <button
                  key="stop"
                  type="button"
                  className="td-send"
                  aria-label="Stop creating theme"
                  onClick={stop}
                >
                  <StopMark />
                </button>
              ) : (
                <button
                  key="send"
                  type="submit"
                  className="td-send"
                  aria-label="Apply and save theme"
                  title={
                    count && !studio.question.trim()
                      ? picturePrompt(!!refiningName, count)
                      : refiningName
                        ? "Update " + refiningName
                        : "Create and save a new theme"
                  }
                  disabled={!ready}
                >
                  <ArrowUpIcon />
                </button>
              )}
            </div>
          </form>
          <p className="td-cost" aria-live="polite">
            {editingTheme === null
              ? costLine(scale !== null)
              : lastKept?.aside && lastKept.aside.panel === themePanel.get().open?.serial
                ? savedDuringEdit(lastKept.name, editingTheme)
                : `Finish editing ${editingTheme} first.`}
          </p>
        </>
      )}
      <ExtendedSwitch
        host={host}
        session={session}
        controls={
          plan ? (
            <ImageChoice
              plan={plan}
              busy={studio.asking}
              choose={(value) => {
                const missing = value === "yes" && !painter;
                showPlanHelp(missing);
                if (missing) return;
                rememberImages(value);
                prefer(value);
                allowReplace(value === "yes" && local ? { target, wallpaper: local } : undefined);
              }}
            />
          ) : undefined
        }
      />
      {plan && (
        <div className="td-image-billing" aria-live="polite">
          {needsPlan && !painter ? (
            <>
              GPT Image needs a paid ChatGPT plan. <StudioSetup subscription={imageSubscription} />
            </>
          ) : (
            plan.line
          )}
        </div>
      )}
    </section>
  );
}
