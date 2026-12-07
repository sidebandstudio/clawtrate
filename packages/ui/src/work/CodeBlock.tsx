// Code as the conversation shows it (#1370): highlighted by its language, with line
// numbers past a few lines, Copy, and a long piece cut with "Show all N lines". The
// highlighting is the Work pane's (`highlight.ts`: lowlight over highlight.js's grammars,
// shipped in the app and loaded with the first code shown); it asks nothing of the network
// and evaluates nothing, and its pieces are drawn as React elements, never as HTML.

import { Fragment, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useConversationAnnounce } from "../Messages.tsx";
import { copyText, selectContents } from "../clipboard.ts";
import { CopyIcon, ChevronIcon } from "../icons.tsx";
import type { Line } from "./highlight.ts";

/** Lines shown before "Show all N lines". */
export const CODE_CUT_LINES = 15;
/** Line numbers show only on a block longer than this many lines. */
export const CODE_NUMBERED_PAST = 3;

/** The text's lines, plain until the highlighter has coloured them. */
function useLines(text: string, language: string | null): Line[] {
  const plain = () =>
    (text.endsWith("\n") ? text.slice(0, -1) : text)
      .split("\n")
      .map((line) => (line ? [{ text: line, classes: [] as string[] }] : []));
  const [coloured, setColoured] = useState<{ text: string; lines: Line[] } | null>(null);
  useEffect(() => {
    if (!language) return;
    let live = true;
    void import("./highlight.ts").then(({ highlightLines }) => {
      if (live) setColoured({ text, lines: highlightLines(text, language) });
    });
    return () => {
      live = false;
    };
  }, [text, language]);
  return coloured?.text === text ? coloured.lines : plain();
}

/** A line's pieces, each in its highlighting's classes. */
function Pieces({ line }: { line: Line }) {
  return line.map((piece, index) =>
    piece.classes.length ? (
      <span key={index} className={piece.classes.join(" ")}>
        {piece.text}
      </span>
    ) : (
      <Fragment key={index}>{piece.text}</Fragment>
    ),
  );
}

/**
 * What Copy says: in the conversation, through its one polite live region; elsewhere, through a
 * status of the block's own (`status` is then drawn, and null otherwise).
 */
function useSay(): [(text: string) => void, string | null] {
  const announce = useConversationAnnounce();
  const [said, setSaid] = useState("");
  return announce ? [announce, null] : [setSaid, said];
}

/** One line of code: its number (not selected with the text) when shown, then its pieces. */
function CodeLine({ line, number }: { line: Line; number: number | null }) {
  return (
    <span className="code-line">
      {number !== null && (
        <span className="ln" aria-hidden="true">
          {number}
        </span>
      )}
      <span className="lc">{line.length === 0 ? " " : <Pieces line={line} />}</span>
      {"\n"}
    </span>
  );
}

/** Code with its highlighting, numbers past a few lines, Copy, and "Show all N lines". */
export function CodeBlock({
  text,
  language,
  name,
  whole = text,
  children,
}: {
  /** What is shown: the file's preview (`previewOf`), cut before any line is built. */
  text: string;
  /** What Copy gives: the whole file. */
  whole?: string;
  language: string | null;
  /** The file's name, for Copy's name and what it says. */
  name: string;
  /** More actions, at the end of the block's foot. */
  children?: React.ReactNode;
}) {
  const lines = useLines(text, language);
  const [all, setAll] = useState(false);
  const [say, said] = useSay();
  const pre = useRef<HTMLPreElement>(null);
  const numbered = lines.length > CODE_NUMBERED_PAST;
  const cut = !all && lines.length > CODE_CUT_LINES;
  const shown = cut ? lines.slice(0, CODE_CUT_LINES) : lines;
  const copy = async () => {
    if ((await copyText(whole)) === "copied") say(`Copied ${name}`);
    else {
      // Drawn whole first: a line added after the selection is made would fall outside it.
      flushSync(() => setAll(true));
      if (pre.current) selectContents(pre.current);
      say("Couldn't copy. The text is selected.");
    }
  };
  return (
    <div className="code-card" data-testid="code-block">
      <pre ref={pre} className="code-view" data-numbered={numbered} tabIndex={0}>
        {shown.map((tokens, index) => (
          <CodeLine key={index} line={tokens} number={numbered ? index + 1 : null} />
        ))}
      </pre>
      <div className="code-card-foot">
        {cut && (
          <button
            type="button"
            className="unfold"
            aria-expanded={false}
            onClick={() => {
              setAll(true);
              pre.current?.focus();
            }}
          >
            {`Show all ${lines.length} lines`}
            <ChevronIcon className="unfold-chevron" />
          </button>
        )}
        <button
          type="button"
          className="link-button code-copy"
          aria-label={`Copy the text of ${name}`}
          onClick={() => void copy()}
        >
          Copy
        </button>
        {children}
        {said !== null && (
          <span className="code-card-said" role="status">
            {said}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * A fenced block in a reply: drawn as the reply's code always was, highlighted when the block
 * names its language, numbered past a few lines, cut when long, and with Copy on hover or focus.
 */
export function ReplyCodeBlock({ text, language }: { text: string; language: string | null }) {
  const lines = useLines(text, language);
  const [all, setAll] = useState(false);
  const [say, said] = useSay();
  const pre = useRef<HTMLPreElement>(null);
  const numbered = lines.length > CODE_NUMBERED_PAST;
  const cut = !all && lines.length > CODE_CUT_LINES;
  const shown = cut ? lines.slice(0, CODE_CUT_LINES) : lines;
  const copy = async () => {
    if ((await copyText(text)) === "copied") say("Copied");
    else {
      setAll(true);
      if (pre.current) selectContents(pre.current);
      say("Couldn't copy. The text is selected.");
    }
  };
  return (
    <div className="reply-code" data-testid="reply-code">
      <pre ref={pre} data-numbered={numbered} tabIndex={-1}>
        <code>
          {numbered
            ? shown.map((tokens, index) => (
                <CodeLine key={index} line={tokens} number={index + 1} />
              ))
            : shown.map((tokens, index) => (
                <Fragment key={index}>
                  {index > 0 && "\n"}
                  <Pieces line={tokens} />
                </Fragment>
              ))}
        </code>
      </pre>
      {cut && (
        <button
          type="button"
          className="unfold"
          aria-expanded={false}
          onClick={() => {
            setAll(true);
            pre.current?.focus();
          }}
        >
          {`Show all ${lines.length} lines`}
          <ChevronIcon className="unfold-chevron" />
        </button>
      )}
      <button
        type="button"
        className="icon-button reply-code-copy"
        data-variant="quiet"
        aria-label="Copy the code"
        title="Copy the code"
        onClick={() => void copy()}
      >
        <CopyIcon aria-hidden="true" />
      </button>
      {said !== null && (
        <span className="visually-hidden" role="status">
          {said}
        </span>
      )}
    </div>
  );
}
