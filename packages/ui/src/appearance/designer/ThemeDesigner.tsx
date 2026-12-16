// The theme designer, at the top of Settings › Appearance: a theme described in words, asked of one
// of the person's own agents, and put in use across the app at once, with Refine, New and Undo.
// An engine without the question call (an older one) shows no card at all.

import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { useBridge, useClawtrateState } from "../../bridge.tsx";
import { ArrowUpIcon, CheckIcon, ChevronIcon, EditIcon, PlusIcon, UndoIcon } from "../../icons.tsx";
import { Menu, type MenuEntry } from "../../Menu.tsx";
import { CloseSettings } from "../../settings-close.ts";
import { askableOf, choiceOf, rememberChoice, type Askable, type Choice } from "./choices.ts";
import type { HostPick, ThemeDesignerHost } from "./host.ts";
import { designerSession, QUESTION_MAX_CHARS, undoable, type DesignerSession } from "./session.ts";
import "./designer.css";

/** Under the box: what a question costs. */
export const COST_LINE = "Uses your plan, like any message.";
/** Where no agent of the person's can be asked yet. */
export const NO_AGENT_LINE =
  "Designing a theme needs Claude Code or Codex. Set one up under Providers.";
const PLACEHOLDER = "Describe a theme, like “midnight blue with soft gold accents”";
const NEW_PLACEHOLDER = "Describe a new theme…";

/** What `agent.ask.subscriptions` said: none yet, the ids, or that this engine can't ask. */
type Asked = { status: "reading" } | { status: "ready"; ids: string[] } | { status: "none" };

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

/** The subscriptions the engine says can be asked, read when the card is shown. */
function useAskable(): Asked {
  const bridge = useBridge();
  const [asked, setAsked] = useState<Asked>({ status: "reading" });
  useEffect(() => {
    let alive = true;
    bridge.invoke({ type: "listAskableSubscriptions" }).then(
      ({ subscriptions }) => alive && setAsked({ status: "ready", ids: subscriptions }),
      // An engine without the call, or no engine: no designer.
      () => alive && setAsked({ status: "none" }),
    );
    return () => {
      alive = false;
    };
  }, [bridge]);
  return asked;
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
  const subscription = askable.find((each) => each.subscription === choice.subscription);
  const model = subscription?.models.find((each) => each.id === choice.model);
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
        aria-label={`Choose theme model: ${subscription?.name ?? ""}, ${model?.name ?? ""}`}
        title={subscription?.name}
        onClick={() => setOpen(!open)}
      >
        <span className="td-agent">{subscription?.name}</span>
        <span>{model?.name}</span>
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
  const asked = useAskable();
  return asked.status === "ready" ? <DesignerCard host={host} askableIds={asked.ids} /> : null;
}

export function DesignerCard({
  host,
  askableIds,
}: {
  host: ThemeDesignerHost;
  /** The subscriptions `agent.ask.subscriptions` named. */
  askableIds: readonly string[];
}) {
  const bridge = useBridge();
  const { accounts } = useClawtrateState();
  const session = designerSession(bridge);
  const studio = useSession(session);
  const picks = usePicks(host);
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<Choice | null>(null);

  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(128, box.scrollHeight)}px`;
  }, [studio.question]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [studio.turns]);

  const askable = askableOf(accounts, askableIds);
  const choice = picked ?? choiceOf(askable);
  const close = useContext(CloseSettings);
  // Refining: the theme in use, by its name, which the next question changes.
  const refiningName = session.refining(host) ? host.current().name : undefined;
  // A theme this designer made is in use: made now, or kept from before the window opened again.
  const made = studio.kept.length > 0 || host.designed?.() === true;
  // Undo steps back through the last thing done here: a pick made after a theme was made comes
  // off first, since making a theme clears the picks before it. Its tooltip says what comes back.
  const lastPick = picks.at(-1);
  const lastKept = undoable(studio).at(-1);
  const undoTitle = lastPick
    ? `Back to ${host.backTo?.() ?? ""}`.trim()
    : lastKept !== undefined
      ? `Undo ${lastKept.name}`
      : null;
  const shown = studio.turns.at(-1);
  const choose = (next: Choice) => {
    rememberChoice(next);
    setPicked(next);
  };
  const send = () => {
    if (choice && !studio.asking && studio.question.trim() !== "") void session.ask(host, choice);
  };
  const surprise = () => {
    if (choice && !studio.asking) void session.surprise(host, choice);
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    } else if (event.key === "Escape" && studio.asking) {
      event.preventDefault();
      session.stop();
    }
  };

  return (
    <section
      className="td-card"
      aria-labelledby="td-title"
      data-asking={studio.asking || undefined}
    >
      <div className="td-top">
        <Spark />
        <h4 id="td-title">Theme designer</h4>
        <div className="td-tools">
          {undoTitle !== null && (
            <button
              type="button"
              className="td-link"
              disabled={studio.asking}
              title={undoTitle}
              onClick={() => {
                if (!lastPick) return session.undo();
                const done = host.undoPick?.();
                if (done) session.tell(done.line);
              }}
            >
              <UndoIcon />
              Undo
            </button>
          )}
          {studio.fresh && made ? (
            <button
              type="button"
              className="td-link"
              title="Refine the current theme"
              onClick={() => {
                session.refine(host);
                field.current?.focus();
              }}
            >
              <EditIcon />
              Refine
            </button>
          ) : (
            (made || studio.turns.length > 0 || studio.failure !== "") && (
              <button
                type="button"
                className="td-link"
                title="Start a new theme"
                onClick={() => {
                  session.startNew(host);
                  field.current?.focus();
                }}
              >
                <PlusIcon />
                New
              </button>
            )
          )}
        </div>
      </div>
      {askable.length === 0 || choice === null ? (
        <p className="td-none">{NO_AGENT_LINE}</p>
      ) : (
        <>
          {(shown || studio.failure || studio.note) && (
            <div className="td-thread" role="log" aria-label="Theme conversation" ref={log}>
              {shown && (
                <div className="td-turn" key={shown.id}>
                  <p className="td-you">{shown.text}</p>
                  <p className="td-reply">
                    <CheckIcon />
                    <span>{shown.reply}</span>
                    {close && (
                      <button type="button" className="td-link td-show" onClick={close}>
                        View in chat
                        <ChevronIcon />
                      </button>
                    )}
                  </p>
                </div>
              )}
              {studio.failure && (
                <p role="alert" className="td-error">
                  {studio.failure}
                </p>
              )}
              {studio.note && (
                <p role="status" className="td-none">
                  {studio.note}
                </p>
              )}
            </div>
          )}
          <form
            className="td-composer"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            <textarea
              aria-label="Describe a theme"
              ref={field}
              rows={1}
              value={studio.question}
              maxLength={QUESTION_MAX_CHARS}
              readOnly={studio.asking}
              placeholder={
                refiningName !== undefined
                  ? `Refine ${refiningName}…`
                  : studio.fresh
                    ? NEW_PLACEHOLDER
                    : PLACEHOLDER
              }
              onChange={(event) => session.type(event.target.value)}
              onKeyDown={onKey}
            />
            <div className="td-bar">
              <Picker
                askable={askable}
                choice={choice}
                disabled={studio.asking}
                onChoose={choose}
              />
              <span className="td-cost">{studio.asking ? "Designing…" : COST_LINE}</span>
              <button
                type="button"
                className="td-link td-surprise"
                aria-label="Surprise me"
                title="Generate a surprise theme"
                disabled={studio.asking}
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
                  onClick={() => session.stop()}
                >
                  <StopMark />
                </button>
              ) : (
                <button
                  key="send"
                  type="submit"
                  className="td-send"
                  aria-label="Apply and save theme"
                  disabled={studio.question.trim() === ""}
                >
                  <ArrowUpIcon />
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </section>
  );
}
