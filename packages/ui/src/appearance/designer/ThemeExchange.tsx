import { SignInButton } from "../../setup/SignInButton.tsx";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useBridge } from "../../bridge.tsx";
import { appearanceStore } from "../store.ts";
import { designerSession } from "./session.ts";
import { chatScope, themeChat, type ThemeExchange } from "./theme-chat.ts";

export function useThemeExchanges(engine: string | null, task: string | undefined) {
  const chat = themeChat(useBridge());
  const all = useSyncExternalStore(chat.subscribe, chat.get, chat.get);
  return useMemo(() => {
    const scope = task && chatScope(engine, task);
    return all.filter((turn) => turn.scope === scope);
  }, [all, engine, task]);
}

function ChangedReply({
  turn,
  undo,
}: {
  turn: ThemeExchange;
  undo: NonNullable<ThemeExchange["undo"]>;
}) {
  const session = designerSession(useBridge());
  const state = useSyncExternalStore(session.subscribe, session.get, session.get);
  const store = appearanceStore();
  const available = useSyncExternalStore(store.subscribe, undo.available, undo.available);
  const [line, setLine] = useState<string>();
  const canUndo = !state.asking && available;
  return (
    <div data-testid={canUndo && turn.saved ? "theme-saved" : undefined}>
      <span role="status">{turn.reply}</span>
      {canUndo && (
        <>
          {" "}
          <button
            className="button"
            data-size="sm"
            type="button"
            aria-label={undo.label}
            onClick={() => setLine(undo.run())}
          >
            Undo
          </button>
        </>
      )}
      {line && (
        <div data-testid="theme-line">
          <span role="status">{line}</span>
        </div>
      )}
    </div>
  );
}

/** Studio's words are plain text, without the actions or message ids of a bot's turns. */
export function ThemeExchangeRow({ turn }: { turn: ThemeExchange }) {
  return (
    <div className="theme-exchange" data-testid="theme-exchange">
      <div className="turn" data-role="user" data-testid="transcript-turn">
        <div className="msg" data-role="user" role="group" aria-label="You" tabIndex={-1}>
          <div className="bubble">{turn.text}</div>
        </div>
      </div>
      {turn.reply && (
        <div className="turn" data-role="assistant" data-testid="transcript-turn">
          <div className="msg" data-role="assistant" role="group" aria-label="Studio" tabIndex={-1}>
            <div className="bubble">
              {turn.undo ? (
                <ChangedReply turn={turn} undo={turn.undo} />
              ) : (
                <span role={turn.failed ? "alert" : "status"}>
                  {turn.reply}
                  {turn.signIn && <SignInButton subscription={turn.signIn} />}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
