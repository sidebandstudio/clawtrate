// A Word document a bot handed over, in the reader (F-650): read off the page's thread once its
// bytes are in, then drawn with the line over it for what it doesn't show and the sentence for a
// cut document, inside the rendered report's outline. A read answered after the reader moved on
// (another file, task or gateway) is dropped, as every other read is.

import { memo } from "react";
import type { ArtifactPhase } from "../ArtifactReader.tsx";
import { MarkdownOutline } from "../MarkdownOutline.tsx";
import type { DocxDocument } from "./docx.ts";
import { DocxView } from "./DocxView.tsx";
import { DOCX_WORDS } from "./words.ts";
import { readInWorker, WANTED_CHECK_MS, type OfficeWorker } from "./worker.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

/** What the page needs of a worker: so a test can stand one in. */
export type DocxWorker = OfficeWorker<DocxDocument>;

/** How often a read under way checks that the reader still wants it, in milliseconds. */
export const DOCX_WANTED_CHECK_MS = WANTED_CHECK_MS;

const newWorker = (): DocxWorker =>
  new Worker(new URL("./docx-worker.ts", import.meta.url), { type: "module", name: "docx" });

/** The document read in a worker of its own, ended on every path (`readInWorker`). */
export const readDocxOffThread = (
  data: Uint8Array,
  wanted: () => boolean = () => true,
  make: () => DocxWorker = newWorker,
): Promise<DocxDocument> => readInWorker(data, wanted, make);

/**
 * The phase of a Word document once read: with its tree, or, when it can't be read at all or in
 * time, as a file with no preview and the sentence that says so. Null when the answer came after
 * the reader moved on: nothing is shown from it.
 */
export async function readDocxPhase(
  phase: Content,
  read: (data: Uint8Array, wanted: () => boolean) => Promise<DocxDocument>,
  current: () => boolean,
): Promise<Content | null> {
  let next: Content;
  try {
    next = { ...phase, docx: await read(phase.data, current) };
  } catch {
    next = { ...phase, body: "none", why: DOCX_WORDS.unreadable };
  }
  return current() ? next : null;
}

/** The document is unchanged while the chat beside it streams a reply. */
export const DocxBody = memo(function DocxBody({
  doc,
  drawn,
}: {
  doc: DocxDocument;
  drawn: string;
}) {
  const left = DOCX_WORDS.left(doc.left);
  return (
    <>
      {left && (
        <p className="reader-why artifact-cut" data-testid="docx-left">
          {left}
        </p>
      )}
      {doc.cut && (
        <p className="reader-why artifact-cut" data-testid="artifact-cut">
          {DOCX_WORDS.cut}
        </p>
      )}
      {doc.comments && (
        <p className="docx-comment-count">
          {doc.comments === 1 ? "1 comment" : `${doc.comments} comments`} · Select a number to read
          it.
        </p>
      )}
      <MarkdownOutline text={drawn}>
        <DocxView doc={doc} />
      </MarkdownOutline>
    </>
  );
});
