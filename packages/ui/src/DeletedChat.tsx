// In place of a chat that another device deleted while it was open here, or whose bot went (#7283):
// what became of it, and what the person had not sent. Nothing of that goes into another chat by
// itself. Copy takes the words and leaves them here; only Discard lets go of them.
import type { ClawtrateBridge } from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "./bots/Dialog.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import { joinEdit, onDraftWritten } from "./Composer.tsx";
import { CopyFace, useCopied } from "./copied.tsx";
import { GONE_WORDS as W, goneLine, type GoneChat } from "./gone-chat.ts";
import { BackIcon } from "./icons.tsx";
import { editing } from "./editing.ts";
import { onFilesChanged } from "./kept-files.ts";
import { onQuotes } from "./quotes.ts";
import {
  boxOf,
  discard,
  letGoSecret,
  unsentOf,
  type Place,
  type Unsent,
} from "./unsent-message.ts";

/**
 * What the message box of `gone` holds unsent, followed also as it comes back later: a message on its
 * way that the engine refused, words still heard, and what another window writes. Null until it is
 * read, before anything of it is drawn, once what may never be shown is let go; and for no chat.
 */
export function useUnsent(
  gone: GoneChat | Place | null,
  bridge: Pick<ClawtrateBridge, "getState">,
) {
  const gatewayId = gone?.gatewayId;
  const task = gone?.task;
  const key = gone && boxOf(gone);
  const openChat = gone !== null && "bot" in gone;
  const [held, setHeld] = useState<{ key: string; unsent: Unsent } | null>(null);
  const read = useCallback(() => {
    if (gatewayId === undefined || !task) return;
    const chat = { gatewayId, task };
    const tasks = Object.values(bridge.getState().tasksByBot).flat();
    const titleOf = (at: string) => tasks.find((each) => each.key === at)?.title;
    setHeld({ key: boxOf(chat), unsent: unsentOf(chat, titleOf) });
  }, [gatewayId, task, bridge]);
  useLayoutEffect(() => {
    if (key === null) return;
    // Nothing waits in it any more: what was edited there and the draft set aside are one to read.
    while (editing(key) !== null && joinEdit(key));
    if (openChat) letGoSecret(key);
    read();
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
  }, [key, read, openChat]);
  return { unsent: held !== null && held.key === key ? held.unsent : null, read };
}
type Held = ReturnType<typeof useUnsent>;
/** Whether `unsent` is read, and is nothing. */
export const nothingUnsent = (unsent: Unsent | null): boolean =>
  unsent !== null && unsent.text === "" && unsent.files.length === 0;

export function DeletedChat({
  gone,
  held: { unsent: shown, read },
  inert = false,
  onBack,
  onAnnounce,
}: {
  gone: GoneChat | Place;
  /** What is unsent there: one reading for the shell and for this, which Discard renews. */
  held: Held;
  /** Something lies over it. */
  inert?: boolean;
  /** To the list, in one pane. */
  onBack: () => void;
  onAnnounce: (text: string) => void;
}) {
  const line = "bot" in gone ? goneLine(gone) : null;
  const section = useRef<HTMLElement>(null);
  const { copied, copy } = useCopied();
  // The shell's live region is inert while the recovered message is open in a dialog.
  const [announcer, sayHere] = useAnnouncer();
  const announce = line === null ? sayHere : onAnnounce;
  // The keyboard was in what this took the place of: it is on the line that says so, in no box.
  const onLine = () => section.current?.querySelector("h1")?.focus({ preventScroll: true });
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) onLine();
  }, []);
  const { text, files } = shown ?? { text: "", files: [] };
  const unsent = text !== "" || files.length > 0;
  const message = (
    <div className="empty">
      <div>
        <div role="status">
          {line !== null ? (
            <h1 tabIndex={-1}>{line}</h1>
          ) : (
            <h1 id="unsent-title" tabIndex={-1}>
              {W.label}
            </h1>
          )}
          {line === null ? <p>{W.wasDeleted}</p> : unsent && <p>{W.unsent}</p>}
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
        {shown && (unsent || line === null) && (
          <div className="empty-actions">
            {text !== "" && (
              <button
                type="button"
                className="button"
                data-variant="primary"
                onClick={() =>
                  void copy(text).then((result) =>
                    announce(result === "copied" ? W.copied : W.notCopied),
                  )
                }
              >
                <CopyFace copied={copied}>{W.copy}</CopyFace>
              </button>
            )}
            {line === null && (
              <button type="button" className="button" onClick={onBack}>
                Close
              </button>
            )}
            {unsent && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  discard(gone, shown);
                  read();
                  // Its button can go with the press.
                  if (line === null) onBack();
                  else onLine();
                }}
              >
                {W.discard}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
  if (line === null)
    return (
      <Dialog kind="confirm" labelledBy="unsent-title" onClose={onBack}>
        {message}
        {announcer}
      </Dialog>
    );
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
        <div className="transcript">{message}</div>
      </div>
    </section>
  );
}
