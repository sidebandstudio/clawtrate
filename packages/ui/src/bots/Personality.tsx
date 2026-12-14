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

/** Parse the full draft on demand, with the same limits and worker as the file reader. */
export function Personality({ text, id }: { text: string; id: string }) {
  const [preview, setPreview] = useState<{ text: string; result: MarkdownPreview } | null>(null);
  useEffect(() => {
    let current = true;
    void readMarkdownPreview(text, () => current).then((result) => {
      if (current && result) setPreview({ text, result });
    });
    return () => {
      current = false;
    };
  }, [text]);
  const result = preview?.text === text ? preview.result : null;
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
