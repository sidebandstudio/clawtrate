import { MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import type { Nodes } from "mdast";
import { useEffect, useState } from "react";
import { Markdown } from "../Markdown.tsx";
import { nestingOf } from "../work/artifact.ts";
import { readMarkdownPreview, type MarkdownPreview } from "../work/markdown-preview.ts";
import { parseMarkdownTree } from "../work/markdown-tree.ts";

/** A short excerpt of the first paragraph, never the text put into an edit. */
export function personalityExcerpt(text: string): string | null {
  const sample = text.slice(0, 1024);
  if (nestingOf(sample) > MAX_MARKDOWN_NESTING) return null;
  const words = (node: Nodes): string => {
    if (node.type === "text" || node.type === "inlineCode") return node.value;
    if (node.type === "break") return " ";
    return "children" in node ? node.children.map(words).join("") : "";
  };
  try {
    const paragraph = parseMarkdownTree(sample).children.find((node) => node.type === "paragraph");
    if (!paragraph) return null;
    const plain = Array.from(words(paragraph).replace(/\s+/g, " ").trim());
    return plain.length > 160 ? plain.slice(0, 159).join("").trimEnd() + "…" : plain.join("");
  } catch {
    return null;
  }
}

/**
 * `text` parsed for its preview, with the same limits and worker as the file reader: null while it
 * is prepared, then its tree or the reason there is none.
 */
export function useMarkdownPreview(text: string): MarkdownPreview | null {
  const [preview, setPreview] = useState<{ text: string; result: MarkdownPreview } | null>(null);
  useEffect(() => {
    let current = true;
    // Whatever stops the parse, the sheet closed meanwhile included, ends here: never unhandled.
    readMarkdownPreview(text, () => current)
      .catch((): MarkdownPreview => ({ why: "failed" }))
      .then((result) => {
        if (current && result) setPreview({ text, result });
      });
    return () => {
      current = false;
    };
  }, [text]);
  return preview?.text === text ? preview.result : null;
}

/** Parse the full draft on demand, with the same limits and worker as the file reader. */
export function Personality({ text, id }: { text: string; id: string }) {
  const result = useMarkdownPreview(text);
  return (
    <div
      className="instructions-preview"
      id={id}
      role="region"
      aria-label="Personality preview"
      tabIndex={0}
    >
      {!result ? (
        <span role="status">Preparing preview…</span>
      ) : "tree" in result ? (
        <Markdown text={text} tree={result.tree} />
      ) : (
        <span role="status">Couldn’t show the preview. Choose Source to read the text.</span>
      )}
    </div>
  );
}
