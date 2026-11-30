// Code as the conversation shows it (#1370): highlighted by its language, with line
// numbers past a few lines, Copy, and a long piece cut with "Show all N lines". The
// highlighting is lowlight's (highlight.js's grammars, shipped in the app): it reads the
// text into a tree on the device, asks nothing of the network and evaluates nothing.
// The tree is drawn as React elements, never as HTML.

import { common, createLowlight } from "lowlight";
import { Fragment, useMemo, useRef, useState } from "react";
import { copyText, selectContents } from "../clipboard.ts";
import { CopyIcon } from "../icons.tsx";

const lowlight = createLowlight(common);

/** Lines shown before "Show all N lines". */
export const CODE_CUT_LINES = 15;
/** Line numbers show only on a block longer than this many lines. */
export const CODE_NUMBERED_PAST = 3;

/** A language by a file's extension; a type the gateway gave decides only when the name doesn't. */
const BY_EXTENSION: Record<string, string> = {
  py: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  json: "json",
  css: "css",
  scss: "scss",
  less: "less",
  xml: "xml",
  svg: "xml",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  yml: "yaml",
  yaml: "yaml",
  sql: "sql",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  pl: "perl",
  lua: "lua",
  r: "r",
  toml: "ini",
  ini: "ini",
  diff: "diff",
  patch: "diff",
  graphql: "graphql",
  mk: "makefile",
};
const BY_TYPE: Record<string, string> = {
  "text/x-python": "python",
  "text/javascript": "javascript",
  "application/javascript": "javascript",
  "application/json": "json",
  "text/css": "css",
  "text/x-shellscript": "bash",
  "application/x-sh": "bash",
  "text/x-sh": "bash",
  "application/x-yaml": "yaml",
  "text/yaml": "yaml",
  "application/sql": "sql",
  "text/x-go": "go",
  "text/x-rust": "rust",
  "text/x-java": "java",
  "text/x-c": "c",
  "text/x-c++": "cpp",
  "text/x-ruby": "ruby",
  "application/xml": "xml",
  "text/xml": "xml",
};

/** The language a handed-over file is code in, by its name or type; null when it isn't code. */
export function codeLanguage(name: string, mimeType: string | null): string | null {
  const extension = /\.([a-z0-9+]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (extension && BY_EXTENSION[extension]) return BY_EXTENSION[extension];
  if (name.toLowerCase() === "makefile" || name.toLowerCase() === "dockerfile")
    return name.toLowerCase();
  const type = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return BY_TYPE[type] ?? null;
}

type Token = { text: string; className: string };
/** What of lowlight's tree is read: its text, and its elements' classes. */
type Node =
  | { type: "text"; value: string }
  | { type: "element"; properties?: { className?: unknown }; children: Node[] }
  | { type: string };

/** The text as lines of tokens, each with the highlighting classes it is drawn with. */
export function codeLines(text: string, language: string | null): Token[][] {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  const tree =
    language && lowlight.registered(language) ? lowlight.highlight(language, body) : null;
  const lines: Token[][] = [[]];
  const add = (value: string, className: string) => {
    const parts = value.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1]!.push({ text: part, className });
    });
  };
  const walk = (nodes: readonly Node[], className: string) => {
    for (const node of nodes) {
      if (node.type === "text" && "value" in node) add(node.value, className);
      else if (node.type === "element" && "children" in node) {
        const own = node.properties?.className;
        const classes = Array.isArray(own) ? own.join(" ") : "";
        walk(node.children, [className, classes].filter(Boolean).join(" "));
      }
    }
  };
  if (tree) walk(tree.children as readonly Node[], "");
  else add(body, "");
  return lines;
}

/** A line's tokens, each in its highlighting's class. */
function Tokens({ tokens }: { tokens: Token[] }) {
  return tokens.map((token, index) =>
    token.className ? (
      <span key={index} className={token.className}>
        {token.text}
      </span>
    ) : (
      <Fragment key={index}>{token.text}</Fragment>
    ),
  );
}

/** One line of code: its number (not selected with the text) when shown, then its tokens. */
function CodeLine({ tokens, number }: { tokens: Token[]; number: number | null }) {
  return (
    <span className="code-line">
      {number !== null && (
        <span className="ln" aria-hidden="true">
          {number}
        </span>
      )}
      <span className="lc">{tokens.length === 0 ? " " : <Tokens tokens={tokens} />}</span>
      {"\n"}
    </span>
  );
}

/** Code with its highlighting, numbers past a few lines, Copy, and "Show all N lines". */
export function CodeBlock({
  text,
  language,
  name,
}: {
  text: string;
  language: string | null;
  /** The file's name, for Copy's name and what it says; null for a block in a reply. */
  name: string | null;
}) {
  const lines = useMemo(() => codeLines(text, language), [text, language]);
  const [all, setAll] = useState(false);
  const [said, setSaid] = useState("");
  const pre = useRef<HTMLPreElement>(null);
  const numbered = lines.length > CODE_NUMBERED_PAST;
  const cut = !all && lines.length > CODE_CUT_LINES;
  const shown = cut ? lines.slice(0, CODE_CUT_LINES) : lines;
  const copy = async () => {
    if ((await copyText(text)) === "copied") setSaid(name ? `Copied ${name}` : "Copied");
    else {
      setAll(true);
      if (pre.current) selectContents(pre.current);
      setSaid("Couldn't copy. The text is selected.");
    }
  };
  return (
    <div className="code-block" data-testid="code-block">
      <pre ref={pre} className="code-view" data-numbered={numbered} tabIndex={0}>
        {shown.map((tokens, index) => (
          <CodeLine key={index} tokens={tokens} number={numbered ? index + 1 : null} />
        ))}
      </pre>
      <div className="code-block-foot">
        {cut && (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setAll(true);
              pre.current?.focus();
            }}
          >
            {`Show all ${lines.length} lines`}
          </button>
        )}
        <button
          type="button"
          className="link-button code-copy"
          aria-label={name ? `Copy the text of ${name}` : "Copy the code"}
          onClick={() => void copy()}
        >
          Copy
        </button>
        <span className="code-block-said" role="status">
          {said}
        </span>
      </div>
    </div>
  );
}

/**
 * A fenced block in a reply: drawn as the reply's code always was, highlighted when the block
 * names its language, numbered past a few lines, cut when long, and with Copy on hover or focus.
 */
export function ReplyCodeBlock({ text, language }: { text: string; language: string | null }) {
  const lines = useMemo(() => codeLines(text, language), [text, language]);
  const [all, setAll] = useState(false);
  const [said, setSaid] = useState("");
  const pre = useRef<HTMLPreElement>(null);
  const numbered = lines.length > CODE_NUMBERED_PAST;
  const cut = !all && lines.length > CODE_CUT_LINES;
  const shown = cut ? lines.slice(0, CODE_CUT_LINES) : lines;
  const copy = async () => {
    if ((await copyText(text)) === "copied") setSaid("Copied");
    else {
      setAll(true);
      if (pre.current) selectContents(pre.current);
      setSaid("Couldn't copy. The text is selected.");
    }
  };
  return (
    <div className="reply-code" data-testid="reply-code">
      <pre ref={pre} data-numbered={numbered} tabIndex={-1}>
        <code>
          {numbered
            ? shown.map((tokens, index) => (
                <CodeLine key={index} tokens={tokens} number={index + 1} />
              ))
            : shown.map((tokens, index) => (
                <Fragment key={index}>
                  {index > 0 && "\n"}
                  <Tokens tokens={tokens} />
                </Fragment>
              ))}
        </code>
      </pre>
      {cut && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setAll(true);
            pre.current?.focus();
          }}
        >
          {`Show all ${lines.length} lines`}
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
      <span className="visually-hidden" role="status">
        {said}
      </span>
    </div>
  );
}
