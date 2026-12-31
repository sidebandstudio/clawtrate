import type { HelloStamp } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { Markdown } from "../Markdown.tsx";
import { MessageBoundary } from "../MessageBoundary.tsx";
import { SEARCH_WORDS } from "./rules.ts";

export type SavedRead = {
  messageId: string;
  title: string;
  why: string;
  /** Its first words, as the list read them, and where the rest begins. */
  start: string;
  from?: number;
};

/**
 * A saved answer read in Search, where its chat can't show it. It opens no chat, marks nothing read
 * and keeps nothing: a file it names is its words alone. What it has read stays while the engine is
 * away, and the rest is read once it is back.
 */
export function SavedReader({
  messageId,
  title,
  why,
  start,
  from: rest,
  stamp,
  away,
  wide,
  onBack,
}: SavedRead & {
  stamp: HelloStamp;
  /** The computer it is on, by name, while that isn't connected. */
  away: string | null;
  /** Without it the field has a Back of its own. */
  wide: boolean;
  onBack: () => void;
}) {
  const bridge = useBridge();
  const own = useRef<HTMLElement>(null);
  const [part, setPart] = useState<{ text: string; from?: number; busy: boolean; line?: string }>({
    text: start,
    busy: rest !== undefined,
    ...(rest !== undefined && { from: rest }),
  });
  // The keys that scroll go to it, and it is read out by its title.
  useEffect(() => own.current?.focus(), []);
  useEffect(() => {
    if (!part.busy || away !== null) return;
    let current = true;
    const { text, from } = part;
    bridge
      .invoke({
        type: "readSavedAnswers",
        stamp,
        messageId,
        ...(from !== undefined && { offset: from }),
      })
      .then(
        ({ answers: [found] }) => {
          if (!current) return;
          if (!found) return setPart({ text: "", busy: false, line: SEARCH_WORDS.answerGone });
          const { nextOffset } = found;
          setPart({
            text: text + found.text,
            busy: false,
            ...(nextOffset !== undefined && { from: nextOffset }),
          });
        },
        () => current && setPart({ ...part, busy: false, line: SEARCH_WORDS.answerFailed }),
      );
    return () => {
      current = false;
    };
  }, [bridge, stamp, messageId, part, away]);
  const { text, from, busy, line } = part;
  const failed = line === SEARCH_WORDS.answerFailed;
  return (
    <article ref={own} className="s-body s-read" tabIndex={-1} aria-labelledby="s-read-title">
      {wide && (
        <button
          type="button"
          className="button"
          data-variant="quiet"
          data-size="sm"
          onClick={onBack}
        >
          Back
        </button>
      )}
      <h2 id="s-read-title">{title}</h2>
      <p className="s-status">{why}</p>
      <MessageBoundary shows={text}>
        <Markdown text={text} />
      </MessageBoundary>
      <p className="s-status" role="status">
        {away !== null && from !== undefined
          ? SEARCH_WORDS.answerAway(away)
          : busy
            ? SEARCH_WORDS.answerLoading
            : line}
      </p>
      {!busy && away === null && (failed || from !== undefined) && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => {
            own.current?.focus({ preventScroll: true });
            setPart({ text, busy: true, ...(from !== undefined && { from }) });
          }}
        >
          {failed ? SEARCH_WORDS.tryAgain : SEARCH_WORDS.moreOfAnswer}
        </button>
      )}
    </article>
  );
}
