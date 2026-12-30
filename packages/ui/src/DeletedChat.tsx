// In place of a chat that another device deleted while it was open here, or whose bot went (#7283):
// what became of it, and what the person had not sent. Nothing of that goes into another chat by
// itself. Copy takes the words and leaves them here; only Discard lets go of them.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { onDraftWritten } from "./Composer.tsx";
import { CopyFace, useCopied } from "./copied.tsx";
import { GONE_WORDS as W, type GoneChat } from "./gone-chat.ts";
import { BackIcon } from "./icons.tsx";
import { onFilesChanged } from "./kept-files.ts";
import { onQuotes } from "./quotes.ts";
import { boxOf, discard, letGoSecret, unsentOf, type Unsent } from "./unsent-message.ts";

const lineOf = ({ bot, botToo, movedTo, unsure }: GoneChat): string =>
  movedTo !== undefined
    ? W.botMoved(bot.name, movedTo)
    : !botToo
      ? W.deleted
      : unsure
        ? W.botGone(bot.name)
        : W.botDeleted(bot.name);

export function DeletedChat({
  gone,
  inert = false,
  onBack,
  onAnnounce,
}: {
  gone: GoneChat;
  /** Something lies over it. */
  inert?: boolean;
  /** To the list, in one pane. */
  onBack: () => void;
  onAnnounce: (text: string) => void;
}) {
  const { gatewayId, task } = gone;
  const key = boxOf(gone);
  const line = lineOf(gone);
  // Read before it is first drawn, once what may never be shown is let go.
  const [shown, setShown] = useState<Unsent | null>(null);
  const section = useRef<HTMLElement>(null);
  const { copied, copy } = useCopied();
  const read = useCallback(() => setShown(unsentOf({ gatewayId, task })), [gatewayId, task]);
  useLayoutEffect(() => {
    letGoSecret(key);
    read();
    // Also what comes back later: a message on its way that the engine refused, words still heard,
    // and what another window writes.
    window.addEventListener("storage", read);
    const stops = [
      onDraftWritten(key, read),
      onDraftWritten(`files:${key}`, read),
      onQuotes(read),
      onFilesChanged(read),
    ];
    return () => {
      window.removeEventListener("storage", read);
      for (const stop of stops) stop();
    };
  }, [key, read]);
  // The keyboard was in what this took the place of: it is on the line that says so, in no box.
  const onLine = () => section.current?.querySelector("h1")?.focus({ preventScroll: true });
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) onLine();
  }, []);
  const { text, files } = shown ?? { text: "", files: [] };
  const unsent = text !== "" || files.length > 0;
  return (
    <section
      ref={section}
      className="conversation"
      inert={inert || undefined}
      aria-label="Conversation"
      data-testid="deleted-chat"
    >
      <header className="conversation-header">
        <div className="header-side">
          <button
            type="button"
            className="icon-button back-button"
            onClick={onBack}
            aria-label="Back to bots"
            title="Back to bots"
          >
            <BackIcon />
          </button>
        </div>
      </header>
      <div className="transcript-wrap">
        <div className="transcript">
          <div className="empty">
            <div>
              <div role="status">
                <h1 tabIndex={-1}>{line}</h1>
                {unsent && <p>{W.unsent}</p>}
              </div>
              {text !== "" && (
                <section className="empty-job" aria-label={W.label}>
                  {/* Never cut: a long one scrolls in its box, reached by keyboard too. */}
                  <p tabIndex={0} data-testid="unsent-words">
                    {text}
                  </p>
                </section>
              )}
              {files.length > 0 && (
                <section className="empty-job" aria-label={W.files}>
                  <h2>{W.files}</h2>
                  <p>{files.map(({ name }) => name).join(", ")}</p>
                  <h2>{text === "" ? W.onlyFiles : W.filesNote}</h2>
                </section>
              )}
              {shown && unsent && (
                <div className="empty-actions">
                  {text !== "" && (
                    <button
                      type="button"
                      className="button"
                      data-variant="primary"
                      onClick={() =>
                        void copy(text).then((result) =>
                          onAnnounce(result === "copied" ? W.copied : W.notCopied),
                        )
                      }
                    >
                      <CopyFace copied={copied}>{W.copy}</CopyFace>
                    </button>
                  )}
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      discard(gone, shown);
                      read();
                      // Its button can go with the press.
                      onLine();
                    }}
                  >
                    {W.discard}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
