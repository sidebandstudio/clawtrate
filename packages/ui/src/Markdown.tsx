import { Component, lazy, memo, Suspense, useEffect, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import { parseThreadLink, MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import { ReplyCodeBlock } from "./work/CodeBlock.tsx";
import { formOfSelection, plainOfSelection } from "./rich-copy.ts";
import { MERMAID_WORDS } from "./work/mermaid/words.ts";
import { ThreadLinkChip } from "./ThreadLink.tsx";
import {
  fileLinkPath,
  isFileLink,
  labelHasPath,
  ReplyFileLink,
  unhandedFileLink,
} from "./ReplyFiles.tsx";
import { replyMarkup, replyPageOf } from "./reply-markup.ts";
import { nestingOf } from "./work/artifact.ts";

// A diagram's reader, loaded only when a document has one (F-639).
const MermaidBlock = lazy(() => import("./work/mermaid/MermaidBlock.tsx"));

/** What of a fenced block's node is read: its code element's class and text. */
type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown; dataDiagram?: unknown; href?: unknown; dataAfter?: unknown };
  data?: { meta?: string };
  children?: Node[];
};

/**
 * Number a document's `mermaid` blocks in order, so each knows whether it is past the diagrams a
 * document draws (`MAX_MERMAID_DIAGRAMS`).
 */
export function numberDiagrams() {
  return (tree: Node) => {
    let count = 0;
    const visit = (node: Node) => {
      const classes = node.properties?.className;
      if (node.tagName === "code" && Array.isArray(classes) && classes.includes("language-mermaid"))
        node.properties = { ...node.properties, dataDiagram: count++ };
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}
/** Opening marks that touch a code span before it, and closing marks after it: a few at most. */
const OPENING = /["'([{«‹“‘「『（［｛【〔〈《]{1,3}$/u;
const CLOSING = /^["'.,;:!?)\]}»›”’…。，、；：！？）］｝】〕〉》」』]{1,4}/u;
/** What may hold a code span alone and is then the unit kept whole, with its marks. */
const HOLDERS = new Set(["strong", "em", "a"]);

/** Inline code, or a strong, emphasis or link holding only that. */
const codeAlone = (node: Node): boolean =>
  node.tagName === "code" ||
  (HOLDERS.has(node.tagName ?? "") && node.children?.length === 1 && codeAlone(node.children[0]!));

/**
 * Keep each inline code span whole: it (or the strong, emphasis or link holding only it) and the
 * punctuation touching it, such as a "(" before or a "." after, go in one run laid out as a box
 * (`.md-code-run`). A span that fits on a line moves to the next whole, never split at its hyphen;
 * only one longer than the line wraps, inside the box. Letters, digits and other text stay out.
 */
export function keepCodeWhole() {
  return (tree: Node) => {
    const visit = (node: Node) => {
      if (node.tagName === "pre" || node.children === undefined) return;
      const kids = node.children;
      kids.forEach((kid, at) => {
        if (!codeAlone(kid)) {
          if (
            kid.tagName === "a" &&
            typeof kid.properties?.href === "string" &&
            isFileLink(kid.properties.href) &&
            !labelHasPath(textOf(kid), fileLinkPath(kid.properties.href))
          ) {
            const after = kids[at + 1];
            const close = after?.type === "text" ? CLOSING.exec(after.value ?? "")?.[0] : undefined;
            if (close) {
              after!.value = after!.value!.slice(close.length);
              kid.properties = { ...kid.properties, dataAfter: close };
            }
          }
          return visit(kid);
        }
        const before = kids[at - 1];
        const after = kids[at + 1];
        const open = before?.type === "text" ? OPENING.exec(before.value ?? "")?.[0] : undefined;
        const close = after?.type === "text" ? CLOSING.exec(after.value ?? "")?.[0] : undefined;
        if (open) before!.value = before!.value!.slice(0, -open.length);
        if (close) after!.value = after!.value!.slice(close.length);
        kids[at] = {
          type: "element",
          tagName: "span",
          properties: { className: ["md-code-run"] },
          children: [
            ...(open ? [{ type: "text", value: open }] : []),
            kid,
            ...(close ? [{ type: "text", value: close }] : []),
          ],
        };
      });
    };
    visit(tree);
  };
}

/**
 * A diagram's block that couldn't be drawn at all (its reader's chunk didn't load, or it threw):
 * its source and one sentence, in its own place, never the message or panel around it.
 */
export class DiagramBoundary extends Component<
  { children: ReactNode; source: string },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="md-diagram-refused">
        <p className="md-diagram-why">{MERMAID_WORDS.why.failed}</p>
        <ReplyCodeBlock text={this.props.source} language="mermaid" />
      </div>
    );
  }
}

const textOf = (node: Node): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

const componentsFor = (reply: boolean): Components => ({
  // A thread's link is the thread (`ThreadLink.tsx`). Other links leave the app; hosts open them
  // in the system browser.
  a: ({ href, children, node }) => {
    const link = href ? parseThreadLink(href) : null;
    const label = node ? textOf(node as Node) : "";
    if (link) return <ThreadLinkChip link={link} title={label} />;
    if (!href) return <>{children}</>;
    const after =
      typeof (node as Node | undefined)?.properties?.dataAfter === "string"
        ? ((node as Node).properties!.dataAfter as string)
        : "";
    if (isFileLink(href))
      return reply ? (
        <ReplyFileLink url={href} label={label} after={after}>
          {children}
        </ReplyFileLink>
      ) : (
        unhandedFileLink(href, label, children, after)
      );
    // The desktop host opens only http and https (`openExternally`), so any other address is
    // words to copy: a scheme's address follows the link's words when they don't already say it.
    if (!/^https?:\/\//i.test(href)) {
      const address = !/^[a-z][\w+.-]*:/i.test(href) ? "" : href.replace(/^mailto:/i, "");
      const shownLabel = label.replace(/^mailto:/i, "");
      return address && address !== shownLabel ? (
        <>
          {children} ({address})
        </>
      ) : (
        <>{children}</>
      );
    }
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
  // A table may be wider than the bubble's text: it takes the room beside the
  // message, and scrolls inside itself when even that is not enough.
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
  // A fenced block: named by its language and highlighted, or plain text with no name; never
  // numbered, cut when long, with Copy (#1370). Markdown's Preview is drawn as a reply is.
  pre: ({ node, children }) => {
    const code = (node as Node | undefined)?.children?.find((child) => child.type === "element");
    if (code?.tagName !== "code") return <pre>{children}</pre>;
    const classes = code.properties?.className;
    const named = Array.isArray(classes)
      ? classes.find(
          (name): name is string => typeof name === "string" && name.startsWith("language-"),
        )
      : undefined;
    if (!named) return <ReplyCodeBlock text={textOf(code)} language={null} />;
    // A diagram: drawn by the app's own reader, off the page's thread (F-639).
    if (named === "language-mermaid") {
      const index = code.properties?.dataDiagram;
      const source = textOf(code);
      return (
        <DiagramBoundary source={source}>
          <Suspense
            fallback={
              <p className="md-diagram-drawing" role="status">
                {MERMAID_WORDS.drawing}
              </p>
            }
          >
            <MermaidBlock source={source} index={typeof index === "number" ? index : 0} />
          </Suspense>
        </DiagramBoundary>
      );
    }
    const language = named.slice("language-".length);
    const text = textOf(code);
    const page = reply
      ? replyPageOf(language, text.endsWith("\n") ? text.slice(0, -1) : text, code.data?.meta)
      : undefined;
    return <ReplyCodeBlock text={text} language={language} preview={previewOf} page={page} />;
  },
  // Transcripts are untrusted; never load remote images from them.
  img: ({ alt }) => <span>{alt ? `[image: ${alt}]` : "[image]"}</span>,
});

const plainComponents = componentsFor(false);
const replyComponents = componentsFor(true);

/** Markdown's Preview in a reply's block: the source drawn as a reply's words are. */
const previewOf = (source: string) => <Markdown text={source} />;

/**
 * A selection copied from rendered Markdown, wholly inside one: its plain text as the browser
 * would give it, and beside it the selected part's clean form (`rich-copy.ts`), never the page's
 * own markup with its colours, fonts and classes. Heard on the document, since the browser sends
 * a copy to the focused element, which needn't be the Markdown that is selected; so it does
 * nothing anywhere else: a selection reaching past the Markdown, Markdown not shown (a closed
 * pane's, a hidden view's), and any copy while a field has focus or is the copy's target, are
 * the browser's own.
 */
function copyClean(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData) return;
  if (editable(event.target) || editable(document.activeElement)) return;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const at = range.commonAncestorContainer;
  // This component's own Markdown: the Word and presentation readers draw with `.md` too.
  const md = (at instanceof Element ? at : at.parentElement)?.closest("[data-markdown]");
  if (!md || !md.checkVisibility()) return;
  let plain: string;
  let html: string | null;
  try {
    plain = plainOfSelection(selection);
    html = formOfSelection(range, plain, md);
  } catch {
    // Anything here failing leaves the copy the browser's own.
    return;
  }
  event.preventDefault();
  event.clipboardData.setData("text/plain", plain);
  if (html !== null) event.clipboardData.setData("text/html", html);
}

/** A field a person types in: its own copy is the browser's. */
const editable = (node: EventTarget | null) =>
  node instanceof Element &&
  node.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !==
    null;

let listening = false;
/** The one listener for copies of rendered Markdown, set when the first is drawn. */
function useCleanCopy() {
  useEffect(() => {
    if (listening) return;
    listening = true;
    document.addEventListener("copy", copyClean);
  }, []);
}

/** Only the custom anchor sees a local path. It never becomes an href or an image source. */
const keepLinks = (url: string, key: string) =>
  key === "href" && (parseThreadLink(url) || isFileLink(url)) ? url : defaultUrlTransform(url);

/** A parser that gives back `tree`, a text's Markdown parsed already, off the page's thread. */
function parsedAlready(this: { parser?: unknown }, tree: Root) {
  this.parser = () => tree;
}

const PLAIN_REMARK_PLUGINS = [remarkGfm];
const REPLY_REMARK_PLUGINS = [remarkGfm, replyMarkup];
const REHYPE_PLUGINS = [numberDiagrams, keepCodeWhole];

/**
 * Model output rendered as GitHub-flavored markdown. Raw HTML is not rendered. With `tree`, the
 * text's own Markdown parsed off the page's thread (`markdown-preview.ts`), it is drawn from that
 * tree and the text is not parsed again.
 */
export const Markdown = memo(function Markdown({
  text,
  tree,
  reply = false,
}: {
  text: string;
  reply?: boolean;
  tree?: Root | undefined;
}) {
  useCleanCopy();
  if (!tree && nestingOf(text) > MAX_MARKDOWN_NESTING)
    return (
      <div className="md" data-markdown="">
        <pre className="md-plain">{text}</pre>
      </div>
    );
  return (
    <div
      className="md"
      data-markdown=""
      data-reply={reply ? (text.length >= 280 ? "long" : "short") : undefined}
    >
      <ReactMarkdown
        remarkPlugins={
          tree ? [[parsedAlready, tree]] : reply ? REPLY_REMARK_PLUGINS : PLAIN_REMARK_PLUGINS
        }
        rehypePlugins={REHYPE_PLUGINS}
        components={reply ? replyComponents : plainComponents}
        urlTransform={keepLinks}
        skipHtml
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
