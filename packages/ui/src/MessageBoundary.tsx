// An error while one message, card or line of a chat is drawn stays there (#1408): the rest of the
// chat goes on, and the field under it too.

import { MAX_MARKDOWN_NESTING, splitDrafts, splitQuotes } from "@clawtrate/core";
import { Component, isValidElement, type ReactNode } from "react";
import { nestingOf } from "./work/artifact.ts";

/** What stands for a message, a card or a line that couldn't be drawn. */
export const NOT_DRAWN = {
  /** Under a message's own text, as it was written. */
  message: "Couldn't show this message's formatting, so this is its plain text.",
  /** In place of anything else, as a panel that fails says it. */
  part: "Couldn't show this part",
} as const;

const partNotDrawn = () => (
  <p className="event-line" data-testid="part-not-drawn">
    {NOT_DRAWN.part}
  </p>
);

type Props = {
  children: ReactNode;
  /** What it draws: a failure stays only until this changes. */
  shows: unknown;
  /** What stands in its place, given another try; without it, one quiet line. */
  instead?: ((again: () => void) => ReactNode) | undefined;
};

export class MessageBoundary extends Component<Props, { failed: boolean; shows: unknown }> {
  override state = { failed: false, shows: this.props.shows };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: { shows: unknown }) {
    return props.shows === state.shows ? null : { failed: false, shows: props.shows };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (this.props.instead ?? partNotDrawn)(() => this.setState({ failed: false }));
  }
}

/** A row of the chat in a boundary of its own, under its own key. */
export const keptApart = (row: ReactNode): ReactNode =>
  isValidElement(row) ? (
    <MessageBoundary key={row.key} shows={row}>
      {row}
    </MessageBoundary>
  ) : (
    row
  );

/**
 * What of a message is drawn as Markdown: of a person's, the words under its quotes, and of a bot's,
 * the words around its draft cards.
 */
function inMarkdown(text: string, person: boolean): string[] {
  if (!person)
    return splitDrafts(text).flatMap((part) => (part.type === "text" ? [part.text] : []));
  const { words } = splitQuotes(text);
  // A quote cut short with its message is text too.
  return words.startsWith("> Quoting ") ? [] : [words];
}

/**
 * A message's words: as `children` draw them, or, when that fails or they nest past what is drawn,
 * the text as it was written, in the message's own bubble, and a line that says so.
 */
export function MessageWords({
  text,
  person = false,
  plain: asText = false,
  bubble,
  children,
}: {
  text: string;
  /** The options a person chose (`TranscriptBlock.plain`): drawn here as text, line by line. */
  plain?: boolean | undefined;
  /** Written by a person: its quotes stand above the words as text. */
  person?: boolean;
  bubble: (words: ReactNode) => ReactNode;
  children: ReactNode;
}) {
  if (asText) return <>{bubble(<p className="plain-words">{text}</p>)}</>;
  const plain = () => <PlainMessage text={text} bubble={bubble} />;
  if (inMarkdown(text, person).some((words) => nestingOf(words) > MAX_MARKDOWN_NESTING))
    return plain();
  return (
    <MessageBoundary shows={text} instead={plain}>
      {children}
    </MessageBoundary>
  );
}

function PlainMessage({ text, bubble }: { text: string; bubble: (words: ReactNode) => ReactNode }) {
  return (
    <>
      {bubble(
        <div className="md" data-markdown="">
          <pre className="md-plain">{text}</pre>
        </div>,
      )}
      <p className="msg-caption" data-plain="" data-testid="message-plain">
        <span>{NOT_DRAWN.message}</span>
      </p>
    </>
  );
}
