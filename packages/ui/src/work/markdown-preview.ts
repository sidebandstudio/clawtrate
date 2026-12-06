// A Markdown file's Preview parsed off the page's thread (#1632), in a worker of its own through
// `readInWorker`, the same helper the copy form and the diagrams use: one text, one tree, the
// worker ended on its answer, an error, `MAX_DOCX_READ_MS`, or the reader moving on or closing.
// Parsing a file within every bound can take seconds (a 262,019-character file of 32-level list
// lines about 15 s). A file nested past `MAX_MARKDOWN_NESTING` is never parsed.

import { MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import type { Root } from "mdast";
import type { ArtifactPhase } from "./ArtifactReader.tsx";
import { nestingOf } from "./artifact.ts";
import { readInWorker, type OfficeWorker } from "./docx/worker.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

const newWorker = (): OfficeWorker<Root> =>
  new Worker(new URL("./markdown-preview-worker.ts", import.meta.url), {
    type: "module",
    name: "markdown-preview",
  });

/** `text` parsed in a worker of its own, ended on every path (`readInWorker`). */
export const parseOffThread = (
  text: string,
  wanted: () => boolean,
  make: () => OfficeWorker<Root> = newWorker,
): Promise<Root> => readInWorker(new TextEncoder().encode(text), wanted, make);

/**
 * A handed-over Markdown file's phase with its Preview parsed: `markdown` is its tree, or null
 * when the worker failed or passed its deadline, so the reader shows its source. Null when the
 * reader moved on or closed meanwhile.
 */
export async function readMarkdownPhase(
  phase: Content,
  read: (text: string, wanted: () => boolean) => Promise<Root>,
  current: () => boolean,
): Promise<Content | null> {
  const tree = phase.preview ? await read(phase.preview.text, current).catch(() => null) : null;
  return current() ? { ...phase, markdown: tree } : null;
}

/** What a Markdown file opened from Files has for its Preview. */
export type MarkdownPreview = { tree: Root } | { why: "too-deep" | "failed" };

/**
 * A Markdown file opened from Files with its Preview parsed, or the reason it has none; null when
 * the reader moved on or closed meanwhile. Its nesting is counted first, on the page's thread, as
 * a handed-over file's is (`contentPhase`): past the bound, no worker starts.
 */
export async function readMarkdownPreview(
  text: string,
  current: () => boolean,
  read: (text: string, wanted: () => boolean) => Promise<Root> = parseOffThread,
): Promise<MarkdownPreview | null> {
  const preview: MarkdownPreview =
    nestingOf(text) > MAX_MARKDOWN_NESTING
      ? { why: "too-deep" }
      : await read(text, current).then(
          (tree) => ({ tree }),
          () => ({ why: "failed" as const }),
        );
  return current() ? preview : null;
}
