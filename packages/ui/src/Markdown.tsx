import {
  Component,
  createContext,
  lazy,
  memo,
  Suspense,
  useContext,
  useEffect,
  type ReactNode,
} from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type Options } from "react-markdown";
import {
  parseThreadLink,
  readsRightToLeft,
  THREAD_LINK_PREFIX,
  MAX_COPY_BUILD_MS,
  MAX_COPY_HTML_CHARS,
  MAX_MARKDOWN_NESTING,
} from "@clawtrate/core";
import { UNSPACED_MARKS } from "@clawtrate/engine/gfm";
import { endBareAddresses } from "@clawtrate/engine/bare-addresses";
import { breakTags } from "@clawtrate/engine/reply-tags";
import { questionTree } from "@clawtrate/engine/question-words";
import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import { ReplyCodeBlock } from "./work/CodeBlock.tsx";
import {
  formOfSelection,
  htmlParagraph,
  htmlQuote,
  MAX_RICH_COPY_CHARS,
  plainOfSelection,
  readInFull,
} from "./rich-copy.ts";
import { MERMAID_WORDS } from "./work/mermaid/words.ts";
import { ReplyMainChat } from "./MainChatButton.tsx";
import { MAIN_CHAT_LINK, parsePlaceAddress, parseSettingAddress } from "@clawtrate/engine/wire";
import { SettingLinkButton } from "./bots/SettingLink.tsx";
import { ThreadLinkChip } from "./ThreadLink.tsx";
import { WebLink, WithoutLinkSites } from "./LinkSites.tsx";
import { addressBeside, isFileLink } from "./link-paths.ts";
import { ReplyFileLink, unhandedFileLink } from "./ReplyFiles.tsx";
import { drawLines, LINES } from "./message-lines.ts";
import { replyMarkup, replyPageOf, typedMarkup } from "./reply-markup.ts";
import { nestingOf } from "./work/artifact.ts";

// A diagram's reader, loaded only when a document has one (F-639).
const MermaidBlock = lazy(() => import("./work/mermaid/MermaidBlock.tsx"));

/** What of a fenced block's node is read: its code element's class and text. */
type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: {
    className?: unknown;
    dataDiagram?: unknown;
    href?: unknown;
    dataAfter?: unknown;
    dataFootnoteRef?: unknown;
    dataFootnoteBackref?: unknown;
    dataReplyTag?: unknown;
    dir?: string;
    dataEachLine?: string;
  };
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

/** A hard break brings a line end of its own, which would be a second line where lines are drawn. */
export function breakOnce() {
  const visit = ({ children }: Node) =>
    children?.forEach((kid, at, all) => {
      visit(kid);
      if (kid.tagName !== "br") return;
      if (all[at + 1]?.value === "\n") all.splice(at + 1, 1);
      // "<br>" at a line's end has the line's own end after it too.
      const next = all[at + 1];
      if (next?.value) next.value = next.value.replace(/^[ \t]*(?:\r\n|\r|\n)/, "");
    });
  return (tree: Node) => {
    for (const node of tree.children ?? []) {
      const classes = node.properties?.className;
      if (Array.isArray(classes) && classes.includes(LINES)) visit(node);
    }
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
            addressBeside(kid.properties.href, textOf(kid)) !== null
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

/**
 * Each block of the text, and each in a quote, is read the way its own words are. So is each line of
 * a paragraph whose lines differ, such as a sentence and its translation. Code has no say, since an
 * Arabic sentence may begin with a command, nor has a chat's chip, which shows its own title. A
 * block of code keeps its own direction.
 */
export function readEitherWay() {
  const words = (node: Node, lines: boolean): string => {
    if (node.tagName === "br") return "\n";
    if (node.tagName === "code" || String(node.properties?.href).startsWith(THREAD_LINK_PREFIX))
      return "";
    return (
      (lines ? node.value : node.value?.replace(/\s/g, " ")) ??
      (node.children ?? []).map((kid) => words(kid, lines)).join("")
    );
  };
  const visit = ({ children }: Node, around: "ltr" | "rtl") => {
    for (const node of children ?? []) {
      if (node.type !== "element" || node.tagName === "pre") continue;
      const classes = node.properties?.className;
      const text = words(node, Array.isArray(classes) && classes.includes(LINES));
      const turned = readsRightToLeft(text);
      const dir = turned ? "rtl" : "ltr";
      if (dir !== around) node.properties = { ...node.properties, dir };
      if (node.tagName === "blockquote") visit(node, dir);
      else if (
        node.tagName === "p" &&
        text.split("\n").some((line) => /\p{L}/u.test(line) && readsRightToLeft(line) !== turned)
      )
        node.properties = { ...node.properties, dataEachLine: "" };
    }
  };
  return (tree: Node) => visit(tree, "ltr");
}

const textOf = (node: Node): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

// Chromium can put a table's scroll container in the tab order. Name it when it overflows,
// whether the window narrows or the table grows as a reply arrives.
function nameTableScroller(box: HTMLDivElement | null) {
  if (!box) return;
  const watch = new ResizeObserver(() => {
    const scrolls = box.scrollWidth > box.clientWidth;
    box.role = scrolls ? "group" : null;
    box.ariaLabel = scrolls ? "Scrollable table" : null;
  });
  watch.observe(box);
  if (box.firstElementChild) watch.observe(box.firstElementChild);
  return () => watch.disconnect();
}

const componentsFor = (reply: boolean): Components => ({
  // A thread's link is the thread (`ThreadLink.tsx`). Other links leave the app; hosts open them
  // in the system browser.
  a: ({ href, title, children, node }) => {
    // A footnote's number and its way back are the chat's own marks, not the message's words.
    const { dataFootnoteRef, dataFootnoteBackref } = (node as Node | undefined)?.properties ?? {};
    if (dataFootnoteRef !== undefined || dataFootnoteBackref !== undefined)
      return <span data-generated="">{children}</span>;
    if (href === MAIN_CHAT_LINK.href)
      return reply ? (
        <span data-counted={node ? textOf(node as Node) : ""}>
          <ReplyMainChat />
        </span>
      ) : (
        <>{children}</>
      );
    const setting = href ? (parseSettingAddress(href) ?? parsePlaceAddress(href, title)) : null;
    if (setting) return reply ? <SettingLinkButton link={setting} /> : <>{children}</>;
    const link = href ? parseThreadLink(href) : null;
    const label = node ? textOf(node as Node) : "";
    if (link) {
      const chip = <ThreadLinkChip link={link} title={label} />;
      return reply ? <span data-counted={label}>{chip}</span> : chip;
    }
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
      const address = addressBeside(href, label);
      return address ? (
        <>
          {children}
          <span data-counted=""> ({address})</span>
        </>
      ) : (
        <>{children}</>
      );
    }
    return <WebLink href={href}>{children}</WebLink>;
  },
  // A table may be wider than the bubble's text: it takes the room beside the
  // message, and scrolls inside itself when even that is not enough.
  table: ({ children, dir }) => (
    <div className="table-wrap" dir={dir} ref={nameTableScroller}>
      <table>{children}</table>
    </div>
  ),
  // A fenced block: named by its language and highlighted, or plain text with no name; never
  // numbered, cut when long, with Copy (#1370). Markdown's Preview is drawn as a reply is.
  pre: ({ node, children }) => {
    const code = (node as Node | undefined)?.children?.find((child) => child.type === "element");
    // A block of tags in a person's own message (`typedMarkup`).
    if (code?.tagName !== "code") return <pre className="md-plain">{children}</pre>;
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
    const tags = code.properties?.dataReplyTag !== undefined;
    return (
      <ReplyCodeBlock text={text} language={language} preview={previewOf} page={page} tags={tags} />
    );
  },
  // Transcripts are untrusted; never load remote images from them.
  img: ({ alt }) => <span data-counted="">{alt ? `[image: ${alt}]` : "[image]"}</span>,
});

const plainComponents = componentsFor(false);
const replyComponents = componentsFor(true);

/** Markdown's Preview in a reply's block: the source drawn as a reply's words are, its links no cards. */
const previewOf = (source: string) => (
  <WithoutLinkSites>
    <Markdown text={source} />
  </WithoutLinkSites>
);

/**
 * A selection copied from rendered Markdown, wholly inside one: its plain text as the browser
 * would give it, and beside it the selected part's clean form (`rich-copy.ts`), never the page's
 * own markup with its colours, fonts and classes. A selection across a transcript's messages is
 * the same, from each message's Markdown and each passage a sent message quoted that it reaches,
 * one after another, and nothing of the lines between them: a run's line, the context line, a
 * time, a quote's item. Heard on the document, since the browser sends a copy to the focused
 * element, which needn't be the Markdown that is selected; so it does nothing anywhere else: a
 * selection reaching past the Markdown outside a transcript, one that reaches no message, Markdown
 * not shown (a closed pane's, a hidden view's), are left to `copyWords`; any copy while a field has
 * focus or is the copy's target is the browser's own.
 */
function copyClean(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData) return;
  if (editable(event.target) || editable(document.activeElement)) return;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0).cloneRange();
  // Three clicks on the last paragraph select past its Markdown, to the next words on the page.
  const first = elementOf(range.startContainer)?.closest("[data-markdown]");
  if (first && !first.contains(range.endContainer)) {
    const past = range.cloneRange();
    past.setStart(first, first.childNodes.length);
    if (!past.toString().trim()) range.setEnd(first, first.childNodes.length);
  }
  const holder = elementOf(range.commonAncestorContainer);
  // This component's own Markdown: the Word and presentation readers draw with `.md` too.
  const md = holder?.closest("[data-markdown]");
  let copied: { plain: string; html: string | null } | null;
  try {
    if (md) {
      if (!md.checkVisibility()) return;
      copied = readInFull(range, md, () => {
        const plain = plainOfSelection(selection);
        return { plain, html: formOfSelection(range, plain, md) };
      });
    } else {
      const transcript = holder?.closest(".transcript");
      copied = transcript?.checkVisibility()
        ? readInFull(range, transcript, () => acrossMessages(selection, range, transcript))
        : null;
    }
  } catch {
    // Anything here failing leaves the copy the browser's own.
    return;
  }
  if (!copied) return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", copied.plain);
  if (copied.html !== null) event.clipboardData.setData("text/html", copied.html);
}

/** Readers that draw a document's own colours and pages, whose copies are their own. */
const DOCUMENTS = ".docx, .pptx, .pdf-viewer";

/**
 * Any other words of the app, such as a draft's or a brief's, are copied as text alone: the browser
 * would paste them in the app's colours, light text on a dark ground. Heard on the window, after
 * every copy of its own on the document.
 */
function copyWords(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData) return;
  if (editable(event.target) || editable(document.activeElement)) return;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  if (elementOf(selection.getRangeAt(0).commonAncestorContainer)?.closest(DOCUMENTS)) return;
  const words = plainOfSelection(selection);
  if (!words) return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", words);
}

/**
 * A message's own words in a transcript, drawn whole or in part, the passages a sent message
 * quoted (`QuotedText`), which sit beside its bubble, the start of a passage a message drawn in
 * part was cut inside, drawn as text (`PersonText`), and a draft's text on its card.
 */
const MESSAGE_WORDS =
  ".bubble > [data-markdown], .bubble > .cut-text > [data-markdown], .sent-quote-text, .bubble > .cut-text > .cut-quote, .draft-text";

/**
 * What a selection across a transcript gives from each message's words it reaches: each part's
 * text as `copyClean` gives a selection inside one, a blank line between them, and their clean
 * forms one after another, a quoted passage's as a quote of its text, or none when any part has
 * none or building them all runs past `MAX_COPY_BUILD_MS`. Each part is selected for the moment it
 * is read, as the browser's own text of a selection is only read from the page's selection, then
 * the selection is put back as it was, its direction kept for a keyboard that goes on extending
 * it. Null when it reaches none.
 */
function acrossMessages(selection: Selection, range: Range, transcript: Element) {
  const parts = [...transcript.querySelectorAll(MESSAGE_WORDS)].filter(
    (md) => range.intersectsNode(md) && md.checkVisibility(),
  );
  if (parts.length === 0) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const until = performance.now() + MAX_COPY_BUILD_MS;
  const plains: string[] = [];
  let html: string | null = "";
  try {
    for (const md of parts) {
      const part = range.cloneRange();
      if (!md.contains(range.startContainer)) part.setStart(md, 0);
      if (!md.contains(range.endContainer)) part.setEnd(md, md.childNodes.length);
      selection.removeAllRanges();
      selection.addRange(part);
      const plain = plainOfSelection(selection);
      // A part the selection only touches at its edge holds nothing of it.
      if (!plain) continue;
      plains.push(plain);
      if (html === null) continue;
      const form =
        performance.now() > until
          ? null
          : md.matches(".sent-quote-text")
            ? htmlQuote(plain)
            : md.matches(".cut-quote, .draft-text")
              ? htmlParagraph(plain)
              : formOfSelection(part, plain, md);
      html = form === null ? null : html + form;
    }
  } finally {
    selection.setBaseAndExtent(anchorNode!, anchorOffset, focusNode!, focusOffset);
  }
  if (plains.length === 0) return null;
  const plain = plains.join("\n\n");
  return {
    plain,
    // The last part's form gets its own budget, which can end past the whole copy's.
    html:
      html !== null &&
      performance.now() <= until &&
      html.length <= MAX_COPY_HTML_CHARS &&
      plain.length <= MAX_RICH_COPY_CHARS
        ? html
        : null,
  };
}

const elementOf = (node: globalThis.Node) => (node instanceof Element ? node : node.parentElement);

/** A field a person types in: its own copy is the browser's. */
const editable = (node: EventTarget | null) =>
  node instanceof Element &&
  node.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !==
    null;

let listening = false;
/** The listeners for copies, set when the first Markdown is drawn. */
function useCleanCopy() {
  useEffect(() => {
    if (listening) return;
    listening = true;
    document.addEventListener("copy", copyClean);
    window.addEventListener("copy", copyWords);
  }, []);
}

/** Only the custom anchor sees a local path. It never becomes an href or an image source. */
const keepLinks = (url: string, key: string) =>
  key === "href" &&
  (url === MAIN_CHAT_LINK.href ||
    parseThreadLink(url) ||
    parseSettingAddress(url) ||
    parsePlaceAddress(url) ||
    isFileLink(url) ||
    /^tel:/i.test(url))
    ? url
    : defaultUrlTransform(url);

/** A parser that gives back a file's worker result or a previously parsed reply. */
function parsedAlready(this: { parser?: unknown }, tree: Root) {
  this.parser = () => tree;
}

/** `remark-gfm` with the engine's own marks beside it (`gfm.ts`). */
function unspacedMarks(this: { data(): object }) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push(UNSPACED_MARKS);
}

const bareAddresses = () => endBareAddresses;

const fileBreaks = () => breakTags;

const PLAIN_REMARK_PLUGINS = [remarkGfm, unspacedMarks, bareAddresses, fileBreaks];
const TYPED_REMARK_PLUGINS: Options["remarkPlugins"] = [
  remarkGfm,
  unspacedMarks,
  bareAddresses,
  typedMarkup,
  [drawLines, { typed: true }],
];
const REPLY_REMARK_PLUGINS = [remarkGfm, unspacedMarks, bareAddresses, replyMarkup, drawLines];
const REHYPE_PLUGINS = [numberDiagrams, breakOnce, readEitherWay, keepCodeWhole];

// Keep recent replies for a return to the same chat. Never keep the rendered
// components: links, file cards and previews belong to the task drawing them.
const REPLY_CACHE_CHARS = 192 * 1024;
const REPLY_ENTRY_COST = 192;
export function createReplyCache() {
  const trees = new Map<string, Root>();
  let size = 0;
  const remember = () => (tree: Root, file: { value: string | Uint8Array }) => {
    const text = String(file.value);
    if (text.length > 16 * 1024 || trees.has(text)) return;
    trees.set(text, tree);
    size += text.length + REPLY_ENTRY_COST;
    while (size > REPLY_CACHE_CHARS) {
      const oldest = trees.keys().next().value!;
      trees.delete(oldest);
      size -= oldest.length + REPLY_ENTRY_COST;
    }
  };
  return {
    // Store the result after reply-specific markup has been applied, before
    // building a fresh HTML tree with the usual link and raw HTML rules.
    plugins: [...REPLY_REMARK_PLUGINS, remember],
    read(text: string) {
      const tree = trees.get(text);
      if (tree) {
        trees.delete(text);
        trees.set(text, tree);
      }
      return tree;
    },
  };
}
export const ReplyCache = createContext<ReturnType<typeof createReplyCache> | null>(null);

/**
 * Model output rendered as GitHub-flavored markdown. Raw HTML is not rendered. With `tree`, the
 * text's own Markdown parsed off the page's thread (`markdown-preview.ts`), it is drawn from that
 * tree and the text is not parsed again. The lines of a reply, and of a person's own message
 * (`typed`), are drawn as lines; a file's wrap.
 */
export const Markdown = memo(function Markdown({
  text,
  tree,
  reply = false,
  typed = false,
}: {
  text: string;
  reply?: boolean;
  typed?: boolean;
  tree?: Root | undefined;
}) {
  useCleanCopy();
  const cache = useContext(ReplyCache);
  const parsed = tree ?? (reply ? cache?.read(text) : undefined);
  if (!parsed && nestingOf(text) > MAX_MARKDOWN_NESTING)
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
          parsed
            ? [[parsedAlready, parsed], fileBreaks]
            : reply
              ? (cache?.plugins ?? REPLY_REMARK_PLUGINS)
              : typed
                ? TYPED_REMARK_PLUGINS
                : PLAIN_REMARK_PLUGINS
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

const questionComponents: Components = {
  ...replyComponents,
  p: ({ children }) => <span className="question-line">{children}</span>,
};

/**
 * A bot's question where a card asks it, inside its heading or line: its links, code and bold as a
 * reply draws them, and only what can stand inside a line (`questionTree`). `plain` is an
 * approval's text, shown as it is written.
 */
export const QuestionText = memo(function QuestionText({
  text,
  plain = false,
}: {
  text: string;
  plain?: boolean;
}) {
  const tree = plain || nestingOf(text) > MAX_MARKDOWN_NESTING ? null : questionTree(text);
  return (
    <span className="md question-text" dir={readsRightToLeft(text) ? "rtl" : undefined}>
      {tree === null ? (
        <span className="question-line">{text}</span>
      ) : (
        <ReactMarkdown
          remarkPlugins={[[parsedAlready, tree]]}
          rehypePlugins={[keepCodeWhole]}
          components={questionComponents}
          urlTransform={keepLinks}
        >
          {text}
        </ReactMarkdown>
      )}
    </span>
  );
});
