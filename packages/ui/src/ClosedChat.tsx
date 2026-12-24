import type { BridgeCommand, OutgoingMessage } from "@clawtrate/core";
import { useCallback, useEffect, useRef } from "react";
import { useBridge, useClawtrateSelector } from "./bridge.tsx";
import { command, fieldEscape, keepTakenBack, reachable, ShelfRow } from "./Composer.tsx";
import { EyeIcon } from "./icons.tsx";
import { menuInSight } from "./Menu.tsx";
import type { QuotePlace } from "./quotes.ts";
import { RailNoticeLine, useActionRunner } from "./RailActions.tsx";
import { CANT_ASK_WORDS, namedAfter, TAKEN_BACK_WORDS } from "./whose.ts";

/** Stop of what runs in a chat without a composer, by its name. */
export type StopThere = {
  name: string;
  command: Extract<BridgeCommand, { type: "stopRun" | "stopBotTeam" }>;
};

/** What waits to be sent there, and where a message taken back keeps its words. */
export type WaitingThere = {
  messages: readonly OutgoingMessage[];
  /** Whose draft it goes to: the engine and the chat (`draftScopeOf`). */
  scope: string | null;
  place: QuotePlace;
  /** Nothing is written now: the connection is away or its chat not caught up. */
  offline: boolean;
};

/**
 * What stands in the composer's place with a bot that takes none of this person's messages
 * (`Bot.cantChat`): why, what still waits there, and Stop while something runs. A draft stays kept
 * for when the composer is back, and so does a message taken back.
 */
export function ClosedChat({
  bot,
  stop,
  waiting,
  onAnnounce,
}: {
  bot: string;
  /** Null while nothing runs there. */
  stop: StopThere | null;
  waiting: WaitingThere;
  onAnnounce: (text: string) => void;
}) {
  const bridge = useBridge();
  const workMachines = useClawtrateSelector((state) => state.workMachines);
  const { notice, dismiss, hold, run, tell } = useActionRunner(onAnnounce);
  const bar = useRef<HTMLElement>(null);
  // A pressed button goes as its press works: the keyboard stays on the bar.
  const toBar = () => bar.current?.focus({ preventScroll: true });
  const stops = stop?.command;
  const stopIt = useCallback(() => {
    if (!stops) return;
    toBar();
    dismiss();
    onAnnounce("Stopping");
    void run(`stop ${bot}`, () => bridge.invoke(stops));
  }, [stops, dismiss, onAnnounce, run, bot, bridge]);
  // As in the message box: ⌘. from anywhere in the window, and Escape, which there needs the field
  // and here that nothing else has the keyboard. A menu in sight takes Escape first.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !stops || !reachable(bar.current)) return;
      if (event.key === "." && command(event) && !event.shiftKey) {
        event.preventDefault();
        stopIt();
        return;
      }
      if (event.key !== "Escape") return;
      const at = event.target as Node | null;
      if (at !== document.body && !bar.current?.contains(at)) return;
      const closeShown = menuInSight();
      const menu = closeShown !== undefined;
      const escape = fieldEscape(event, { menu, sheet: false, draft: false });
      if (escape === null) return;
      event.preventDefault();
      if (escape === "menu") closeShown!();
      else stopIt();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stops, stopIt]);
  const { messages, scope, place, offline } = waiting;
  return (
    <footer className="composer" data-readonly="true">
      <div className="composer-inner">
        {messages.length > 0 && (
          <div className="composer-shelf" aria-label="Waiting to send">
            {messages.map((message, index) => (
              <ShelfRow
                key={message.id}
                message={message}
                by={namedAfter(message, messages[index - 1])}
                machines={workMachines}
                taskKey={place.taskKey}
                stopping={false}
                asking={false}
                steers={false}
                engine
                closed
                offline={offline}
                act={(action) => {
                  const result = action();
                  if (result instanceof Promise) result.catch(() => {});
                  toBar();
                }}
                onTakenBack={(back) => {
                  keepTakenBack(scope, place, message, back);
                  tell({ text: TAKEN_BACK_WORDS, tone: "info" });
                }}
                onNotice={({ title, reason }) =>
                  tell({ text: [title, reason].filter(Boolean).join(" "), tone: "danger" })
                }
              />
            ))}
          </div>
        )}
        {notice && <RailNoticeLine notice={notice} dismiss={dismiss} onHold={hold} />}
        <section
          ref={bar}
          tabIndex={-1}
          className="access-bar"
          aria-label="Who can use this bot"
          data-testid="closed-chat"
        >
          <div className="access-row">
            <EyeIcon />
            <span className="shelf-text">{CANT_ASK_WORDS}</span>
            {stop && (
              <button
                type="button"
                className="icon-button stop-button"
                aria-label={stop.name}
                title={stop.name}
                onClick={stopIt}
              />
            )}
          </div>
        </section>
      </div>
    </footer>
  );
}
