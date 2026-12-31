// A draft a bot wrote for its person to send somewhere else, drawn as the thing it will be
// (`drafts.ts` reads it from the reply). The bot's words around it stay in bubbles of their own.
// Every field is the bot's text, drawn as text: never Markdown, never a link. Copy copies the
// draft exactly. Discard puts the person's discard reaction on the message, which folds the
// card to one line on every device; Bring back takes it off. Each press is that one write, and
// the card shows what the gateway then holds. A draft in a reply still streaming has Copy only.

import {
  DRAFT_DISCARD_EMOJI,
  DRAFT_WORDS,
  draftDiscarded,
  draftFoldedName,
  draftHead,
  draftLength,
  draftLengthWords,
  draftReplying,
  splitDrafts,
  type Draft,
} from "@clawtrate/core";
import { Fragment, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useBridgeIfAny } from "../bridge.tsx";
import { selectContents } from "../clipboard.ts";
import { CopyFace, useCopied } from "../copied.tsx";
import { useMessageEnv } from "../Messages.tsx";
import { useShowCommands } from "../preferences.ts";
import { DraftChoices, draftKey } from "./DraftCompare.tsx";
import { ChevronIcon, RawView } from "./parts.tsx";
import { RAW_WORDS } from "./raw-format.ts";

/**
 * A reply's text with its drafts as cards: each stretch of the bot's own words through `bubble`,
 * each draft as its card, in order. Text with no draft is `bubble(text)` alone.
 */
export function WithDrafts({
  text,
  messageId,
  bubble,
}: {
  text: string;
  /** The gateway's id of the saved row; null while the reply is still the live one. */
  messageId: string | null;
  bubble: (text: string, first: boolean) => ReactNode;
}) {
  const parts = splitDrafts(text);
  if (parts.length === 1 && parts[0]!.type === "text") return <>{bubble(text, true)}</>;
  // Each stretch of the bot's words as it stands in the message: nothing trimmed or changed.
  const first = parts.findIndex((part) => part.type === "text" && part.text.trim());
  return (
    <>
      {parts.map((part, index) =>
        part.type === "draft" ? (
          <DraftCard key={index} draft={part.draft} messageId={messageId} index={index} />
        ) : part.text.trim() ? (
          <Fragment key={index}>{bubble(part.text, index === first)}</Fragment>
        ) : null,
      )}
    </>
  );
}

export function DraftCard({
  draft,
  messageId,
  index = 0,
}: {
  draft: Draft;
  messageId: string | null;
  index?: number;
}) {
  const comparison = useContext(DraftChoices);
  const here = messageId && comparison && comparison.choices.get(draftKey(messageId, index, draft));
  const label = here ? `Draft ${here.number}` : DRAFT_WORDS.draft;
  const env = useMessageEnv();
  const bridge = useBridgeIfAny();
  const [commandsShown] = useShowCommands();
  const discarded = messageId !== null && draftDiscarded(env?.reactions?.[messageId] ?? undefined);
  /** Moved by a press here: only then does it settle into place, never on a first drawing. */
  const [moved, setMoved] = useState(false);
  const [reading, setReading] = useState(false);
  // Opened to read, it folds again whenever its discard changes, from here or another device.
  const [discardSeen, setDiscardSeen] = useState(discarded);
  if (discardSeen !== discarded) {
    setDiscardSeen(discarded);
    setReading(false);
  }
  const [pending, setPending] = useState(false);
  const { copied, copy: copyNow } = useCopied();
  const [rawOpen, setRawOpen] = useState(false);
  const rawId = useId();
  const text = useRef<HTMLDivElement>(null);
  /** What takes focus once the card has redrawn after a press, so focus is never lost. */
  const focusNext = useRef<"folded" | "head" | "action" | null>(null);
  const folded = useRef<HTMLButtonElement>(null);
  const head = useRef<HTMLButtonElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const announce = (words: string) => env?.announce(words);

  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    ({ folded, head, action })[target].current?.focus({ preventScroll: true });
  });

  const name = draftFoldedName(draft);
  const canChange = messageId !== null && env !== null && env.canOperate && bridge !== null;
  const press = (remove: boolean) => {
    if (!canChange || !bridge || pending) return;
    setPending(true);
    void bridge
      .invoke({
        type: "setReaction",
        key: env.taskKey,
        messageId,
        emoji: DRAFT_DISCARD_EMOJI,
        remove,
      })
      .then(
        () => {
          setMoved(true);
          // Brought back, it is open as any draft; discarded again later, it folds.
          setReading(false);
          focusNext.current = remove ? "action" : "folded";
          announce(remove ? `Brought back: ${name}` : `${DRAFT_WORDS.folded}: ${name}`);
        },
        (error: unknown) =>
          announce(
            `${remove ? "Couldn't bring it back" : "Couldn't discard it"}: ${error instanceof Error ? error.message : String(error)}`,
          ),
      )
      .finally(() => setPending(false));
  };
  const copy = async () => {
    if ((await copyNow(draft.body)) === "copied") {
      announce(`Copied the ${draft.kind}`);
    } else {
      if (text.current) selectContents(text.current);
      announce(RAW_WORDS.notCopiedSelected);
    }
  };

  if (discarded && !reading)
    return (
      <button
        ref={folded}
        type="button"
        className="draft-folded"
        aria-expanded={false}
        data-moved={moved || undefined}
        data-testid="draft-folded"
        onClick={() => {
          focusNext.current = "head";
          setMoved(true);
          setReading(true);
        }}
      >
        <b>{DRAFT_WORDS.folded}</b>
        <span className="draft-folded-name">{name}</span>
        <ChevronIcon className="draft-chevron" />
      </button>
    );

  const replying = draftReplying(draft);
  const length = draftLength(draft);
  const headWords = (
    <>
      <b>{label}</b>
      <span className="draft-where">{draftHead(draft)}</span>
      <span className="state" data-testid="draft-state">
        <span className="draft-dot" aria-hidden="true" />
        {discarded ? DRAFT_WORDS.discarded : DRAFT_WORDS.notSent}
      </span>
    </>
  );
  return (
    <section
      className="card draft-card"
      role="group"
      aria-label={`${label}: ${draftHead(draft)}`}
      data-kind={draft.kind}
      data-state={discarded ? "discarded" : "draft"}
      data-moved={moved || undefined}
      data-testid="draft-card"
    >
      {discarded ? (
        <button
          ref={head}
          type="button"
          className="draft-head"
          aria-expanded={true}
          onClick={() => {
            focusNext.current = "folded";
            setMoved(true);
            setReading(false);
          }}
        >
          {headWords}
        </button>
      ) : (
        <div className="draft-head">{headWords}</div>
      )}
      {draft.replyTo && (draft.replyTo.name || draft.replyTo.handle) && (
        <p className="draft-who" data-testid="draft-author">
          <b>{draft.replyTo.name ?? draft.replyTo.handle}</b>
          {draft.replyTo.name && draft.replyTo.handle && <span>{draft.replyTo.handle}</span>}
        </p>
      )}
      {draft.quote && (
        <p className="draft-quote" data-testid="draft-quote">
          {draft.quote}
        </p>
      )}
      {draft.to && (
        <dl className="draft-fields">
          <dt>{DRAFT_WORDS.to}</dt>
          <dd>{draft.to}</dd>
          {draft.subject && (
            <>
              <dt>{DRAFT_WORDS.subject}</dt>
              <dd>{draft.subject}</dd>
            </>
          )}
        </dl>
      )}
      <p className="draft-who">
        <b>{DRAFT_WORDS.you}</b>
        {replying && <span>{replying}</span>}
      </p>
      <div className="draft-text" ref={text} data-testid="draft-text">
        {draft.body}
      </div>
      <div className="draft-foot">
        {length && (
          <span className="draft-length" data-over={length.used > length.limit || undefined}>
            {draftLengthWords(length)}
          </span>
        )}
        <span className="spacer" />
        {canChange && (
          <button
            ref={action}
            type="button"
            className="link-button"
            data-tone="muted"
            disabled={pending}
            data-testid={discarded ? "draft-bring-back" : "draft-discard"}
            onClick={() => press(discarded)}
          >
            {discarded ? DRAFT_WORDS.bringBack : DRAFT_WORDS.discard}
          </button>
        )}
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="sm"
          aria-label={`${DRAFT_WORDS.copy} the ${draft.kind}`}
          data-testid="draft-copy"
          onClick={() => void copy()}
        >
          <CopyFace copied={copied}>{DRAFT_WORDS.copy}</CopyFace>
        </button>
        {here && here.number === comparison?.choices.size && comparison.button}
        {commandsShown && (
          <button
            type="button"
            className="unfold"
            aria-expanded={rawOpen}
            aria-controls={rawId}
            onClick={() => setRawOpen(!rawOpen)}
          >
            {RAW_WORDS.raw}
            <ChevronIcon className="unfold-chevron" />
          </button>
        )}
      </div>
      {commandsShown && rawOpen && (
        <div className="raw-panel" id={rawId} role="region" aria-label={RAW_WORDS.region}>
          <RawView
            raw={{
              state: "loaded",
              events: [["The draft as Clawtrate read it from the reply", draft]],
              ids: [{ label: "Message", value: messageId ?? RAW_WORDS.notReported }],
            }}
          />
        </div>
      )}
    </section>
  );
}
