import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ReplyCodeBlock } from "./work/CodeBlock.tsx";

/** What of a fenced block's node is read: its code element's class and text. */
type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: Node[];
};
const textOf = (node: Node): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

const components: Components = {
  // Links leave the app; hosts open them in the system browser.
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
  // A table may be wider than the bubble's text: it takes the room beside the
  // message, and scrolls inside itself when even that is not enough.
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
  // A fenced block that names its language: highlighted, numbered past a few lines, cut when
  // long, with Copy (#1370).
  pre: ({ node, children }) => {
    const code = (node as Node | undefined)?.children?.find((child) => child.type === "element");
    if (code?.tagName !== "code") return <pre>{children}</pre>;
    const classes = code.properties?.className;
    const named = Array.isArray(classes)
      ? classes.find(
          (name): name is string => typeof name === "string" && name.startsWith("language-"),
        )
      : undefined;
    // A block that names no language stays as it always was.
    if (!named) return <pre>{children}</pre>;
    return <ReplyCodeBlock text={textOf(code)} language={named.slice("language-".length)} />;
  },
  // Transcripts are untrusted; never load remote images from them.
  img: ({ alt }) => <span>{alt ? `[image: ${alt}]` : "[image]"}</span>,
};

/** Model output rendered as GitHub-flavored markdown. Raw HTML is not rendered. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
});
