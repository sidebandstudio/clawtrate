// Code as the app shows it (#1370): highlighted by its language, with Copy, and a long piece cut
// with "Show all N lines". The file view numbers its lines past a few; a reply's block never does,
// and is named by its language. The highlighting is the Work pane's (`highlight.ts`: lowlight over
// highlight.js's grammars, shipped in the app and loaded with the first code shown); it asks
// nothing of the network and evaluates nothing, and its pieces are drawn as React elements, never
// as HTML.

import type { SavedPlace } from "@clawtrate/core";
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useConversationAnnounce } from "../Messages.tsx";
import { CommandText } from "../CommandText.tsx";
import { selectContents } from "../clipboard.ts";
import { CopyFace, useCopied } from "../copied.tsx";
import { CopyIcon, ChevronIcon, DownloadIcon, ExpandIcon } from "../icons.tsx";
import { codeExcerpt, cutBlocks, linesOf, MAX_HIGHLIGHT_CHARS } from "./code-lines.ts";
import { useExactCopy } from "./exact-copy.ts";
import type { Line } from "./highlight.ts";
import { useBridgeIfAny } from "../bridge.tsx";
import type { ReplyPage } from "../reply-markup.ts";
import { Saved } from "../SavedPlace.tsx";
import { ReplyPageView } from "./ReplyPage.tsx";
import { downloadBytes } from "./download.ts";

/** Line numbers show only on a block longer than this many lines. */
export const CODE_NUMBERED_PAST = 3;

function useCode(text: string, language: string | null, expanded: boolean) {
  const { source, foldedCount } = useMemo(() => codeExcerpt(text, expanded), [text, expanded]);
  const lines = useLines(source, text.length > MAX_HIGHLIGHT_CHARS ? null : language);
  return { source, lines, foldedCount };
}

/** The text's lines, plain until the highlighter has coloured them. */
function useLines(text: string, language: string | null): Line[] {
  const plain = useMemo(
    () => linesOf(text).map((line) => (line ? [{ text: line, classes: [] as string[] }] : [])),
    [text],
  );
  const [coloured, setColoured] = useState<{
    text: string;
    language: string;
    lines: Line[];
  } | null>(null);
  useEffect(() => {
    if (!language) return;
    let live = true;
    void import("./highlight.ts").then(({ highlightLines }) => {
      if (live) setColoured({ text, language, lines: highlightLines(text, language) });
    });
    return () => {
      live = false;
    };
  }, [text, language]);
  return coloured?.text === text && coloured.language === language ? coloured.lines : plain;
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
  const [all, setAll] = useState(false);
  const { source, lines, foldedCount } = useCode(text, language, all);
  const [say, said] = useSay();
  const { copied, copy: copyNow } = useCopied();
  const pre = useExactCopy(source);
  const numbered = lines.length > CODE_NUMBERED_PAST;
  const copy = async () => {
    if ((await copyNow(whole)) === "copied") say(`Copied ${name}`);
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
        {lines.map((tokens, index) => (
          <CodeLine key={index} line={tokens} number={numbered ? index + 1 : null} />
        ))}
      </pre>
      <div className="code-card-foot">
        {foldedCount !== null && (
          <button
            type="button"
            className="unfold"
            aria-expanded={false}
            onClick={() => {
              setAll(true);
              pre.current?.focus();
            }}
          >
            {`Show all ${foldedCount} lines`}
            <ChevronIcon className="unfold-chevron" />
          </button>
        )}
        {whole !== "" && (
          <button
            type="button"
            className="link-button code-copy"
            aria-label={`Copy the text of ${name}`}
            onClick={() => void copy()}
          >
            <CopyFace copied={copied}>Copy</CopyFace>
          </button>
        )}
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

/** What a reply's fenced block is called: the name its head shows, by the block's language tag. */
const NAMES: Record<string, string> = {
  markdown: "Markdown",
  md: "Markdown",
  sh: "Terminal",
  bash: "Terminal",
  shell: "Terminal",
  console: "Terminal",
  python: "Python",
  py: "Python",
  json: "JSON",
  javascript: "JavaScript",
  js: "JavaScript",
  typescript: "TypeScript",
  ts: "TypeScript",
  tsx: "TSX",
  jsx: "JSX",
  html: "HTML",
  htm: "HTML",
  svg: "SVG",
  css: "CSS",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  xml: "XML",
  sql: "SQL",
  go: "Go",
  rust: "Rust",
  rs: "Rust",
  swift: "Swift",
  java: "Java",
  kotlin: "Kotlin",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  ruby: "Ruby",
  rb: "Ruby",
  php: "PHP",
  diff: "Diff",
  mermaid: "Mermaid",
};

/** Tags that name no language: text to paste somewhere, drawn with no name. */
const PLAIN = new Set(["text", "txt", "plain", "plaintext"]);

/**
 * A reply's fenced block by its language tag: no tag (or a plain-text one) is text to paste,
 * with no name; `markdown`/`md` is Markdown, with Source and Preview; a shell's tag is Terminal;
 * any other shows its language's name, or the tag as written.
 */
export function replyBlockOf(language: string | null): {
  name: string | null;
  markdown: boolean;
} {
  const tag = language?.trim().toLowerCase() ?? "";
  if (!tag || PLAIN.has(tag)) return { name: null, markdown: false };
  const known = Object.hasOwn(NAMES, tag) ? NAMES[tag] : undefined;
  return { name: known ?? language!.trim(), markdown: known === "Markdown" };
}

/**
 * A fenced block in a reply, with no line numbers and nothing cut off: text and Markdown wrap,
 * code scrolls sideways. Text with no language is just the text and
 * Copy; a block that names its language has a head with that name and Copy, and Markdown's head
 * also Source and Preview, which only changes what is seen: Copy always copies the source. A long
 * block is cut, with "Show all N lines".
 */
export function ReplyCodeBlock({
  text,
  language,
  preview,
  page,
  tags = false,
}: {
  text: string;
  language: string | null;
  page?: ReplyPage | undefined;
  /** Tags the bot wrote outside a fence (`readReplyTags`). */
  tags?: boolean;
  /** Markdown's Preview, drawn from the source; without it a Markdown block has no Preview. */
  preview?: (source: string) => React.ReactNode;
}) {
  const block = replyBlockOf(language);
  const id = useId();
  const bridge = useBridgeIfAny();
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // A streamed fence can still be open on its first render. Follow its requested view
  // once complete, unless the person has already chosen a tab.
  const [chosen, setView] = useState<"source" | "preview" | null>(null);
  const view = chosen ?? (page?.first ? "preview" : "source");
  const canPreview = page ? !page.refusal : block.markdown && preview !== undefined;
  const previewed = canPreview && view === "preview";

  const { lines, foldedCount } = useCode(
    previewed ? "" : text,
    previewed || block.name === null ? null : language,
    all,
  );
  const source = text.endsWith("\n") ? text.slice(0, -1) : text;
  const [say, said] = useSay();
  const { copied, copy: copyNow } = useCopied();
  const pre = useRef<HTMLPreElement>(null);
  /** Where Save source put it, once it has. */
  const [saved, setSaved] = useState<{ words: string; place: SavedPlace } | null>(null);

  // What a search (`newerMention`) and Find read of the message is all of it.
  useLayoutEffect(() => {
    const cut = foldedCount === null ? null : pre.current;
    if (!cut) return;
    cutBlocks.set(cut, { text, showAll: () => setAll(true) });
    return () => void cutBlocks.delete(cut);
  }, [foldedCount, text]);

  // Words wrap; code keeps each line whole and scrolls sideways, by touch, trackpad or keys.
  const wraps = block.name === null || block.markdown;
  const copy = async () => {
    // The block's own text, without the line end the fence adds: a command pasted into a terminal
    // waits for Return.
    if ((await copyNow(source)) === "copied") say("Copied");
    else {
      // The source, drawn whole first, so the selection holds all of it.
      flushSync(() => {
        setView("source");
        setAll(true);
      });
      if (pre.current) selectContents(pre.current);
      say("Couldn't copy. The text is selected.");
    }
  };
  const copyButton = (
    <button
      type="button"
      className="icon-button reply-code-copy"
      data-variant="quiet"
      aria-label={block.name === null ? "Copy the text" : "Copy the code"}
      title={block.name === null ? "Copy the text" : "Copy the code"}
      onClick={() => void copy()}
    >
      <CopyFace copied={copied}>
        <CopyIcon aria-hidden="true" />
      </CopyFace>
    </button>
  );
  return (
    // Named as a group for a reader; the name drawn is the app's, never part of a copied selection.
    <div
      className="reply-code"
      data-testid="reply-code"
      data-reply-tag={tags ? "" : undefined}
      data-page={page?.kind}
      data-plain={block.name === null || undefined}
      data-wraps={wraps || undefined}
      {...(block.name === null ? {} : { role: "group", "aria-label": block.name })}
    >
      {block.name !== null && (
        <div className="reply-code-head">
          <span className="reply-code-name" aria-hidden="true">
            {block.name}
          </span>
          {canPreview && <ViewSwitch view={view} onView={setView} panelId={id} />}
          {copyButton}
          {page && bridge && (
            <button
              type="button"
              className="icon-button reply-code-copy"
              data-variant="quiet"
              aria-label="Save source"
              title="Save source"
              onClick={() =>
                void downloadBytes(bridge, "visual." + page.kind, new TextEncoder().encode(source))
                  .then((outcome) => {
                    if (!outcome) return;
                    say(outcome.announcement);
                    setSaved(
                      outcome.ok && outcome.place
                        ? { words: outcome.announcement, place: outcome.place }
                        : null,
                    );
                  })
                  .catch(() => say("Couldn’t save the source."))
              }
            >
              <DownloadIcon aria-hidden="true" />
            </button>
          )}
          {page && previewed && (
            <button
              type="button"
              className="icon-button reply-code-copy"
              data-variant="quiet"
              title="Expand preview"
              aria-label="Expand preview"
              aria-haspopup="dialog"
              onClick={() => setExpanded(true)}
            >
              <ExpandIcon aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {saved && (
        <p className="reply-code-note">
          <Saved {...saved} announce={say} />
        </p>
      )}
      {page?.refusal && <p className="reply-code-note">{page.refusal} Showing source.</p>}
      {previewed && page ? (
        <>
          <ReplyPageView
            id={id}
            page={page}
            text={source}
            expanded={expanded}
            onClose={() => setExpanded(false)}
          />
          {/<script\b|\son[a-z]+\s*=/i.test(source) && (
            <p className="reply-code-note">
              Scripts are off in this preview. The source still includes them.
            </p>
          )}
        </>
      ) : previewed && preview ? (
        <div
          className="reply-code-preview"
          id={id}
          role="tabpanel"
          aria-labelledby={id + "-preview"}
          tabIndex={0}
        >
          {preview(text)}
        </div>
      ) : (
        <>
          <pre
            ref={pre}
            tabIndex={wraps && !canPreview ? -1 : 0}
            {...(canPreview && { id, role: "tabpanel", "aria-labelledby": id + "-source" })}
          >
            <code>
              {lines.map((tokens, index) => (
                <Fragment key={index}>
                  {index > 0 && "\n"}
                  {block.name === null ? (
                    <CommandText command={tokens[0]?.text ?? ""} />
                  ) : (
                    <Pieces line={tokens} />
                  )}
                </Fragment>
              ))}
            </code>
          </pre>
          {foldedCount !== null && (
            <button
              type="button"
              className="unfold"
              aria-expanded={false}
              onClick={() => {
                setAll(true);
                pre.current?.focus();
              }}
            >
              {`Show all ${foldedCount} lines`}
              <ChevronIcon className="unfold-chevron" />
            </button>
          )}
        </>
      )}
      {block.name === null && copyButton}
      {said !== null && (
        <span className="visually-hidden" role="status">
          {said}
        </span>
      )}
    </div>
  );
}

const VIEWS = ["source", "preview"] as const;

/** Switch the view without changing what Copy gives. */
function ViewSwitch({
  view,
  onView,
  panelId,
}: {
  panelId: string;
  view: "source" | "preview";
  onView: (view: "source" | "preview") => void;
}) {
  return (
    <div className="seg reply-code-views" role="tablist" aria-label="View">
      {VIEWS.map((each) => (
        <button
          key={each}
          type="button"
          role="tab"
          id={panelId + "-" + each}
          aria-controls={panelId}
          aria-selected={view === each}
          tabIndex={view === each ? 0 : -1}
          data-view={each}
          onClick={() => onView(each)}
          onKeyDown={(event) => {
            const next =
              event.key === "Home"
                ? "source"
                : event.key === "End"
                  ? "preview"
                  : event.key === "ArrowRight" || event.key === "ArrowLeft"
                    ? each === "source"
                      ? "preview"
                      : "source"
                    : null;
            if (!next) return;
            event.preventDefault();
            onView(next);
            event.currentTarget.parentElement
              ?.querySelector<HTMLElement>(`[data-view="${next}"]`)
              ?.focus();
          }}
        >
          {each === "source" ? "Source" : "Preview"}
        </button>
      ))}
    </div>
  );
}
