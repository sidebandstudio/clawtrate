// A Word document a bot handed over, in the reader (F-650): read off the page's thread once its
// bytes are in, then drawn with the line over it for what it doesn't show and the sentence for a
// cut document, inside the rendered report's outline. A read answered after the reader moved on
// (another file, task or gateway) is dropped, as every other read is.

import type { ArtifactPhase } from "../ArtifactReader.tsx";
import { MarkdownOutline } from "../MarkdownOutline.tsx";
import type { DocxDocument } from "./docx.ts";
import { DocxView } from "./DocxView.tsx";
import { DOCX_WORDS } from "./words.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

/** The document read in a worker of its own, ended once it answers. */
export function readDocxOffThread(data: Uint8Array): Promise<DocxDocument> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./docx-worker.ts", import.meta.url), {
        type: "module",
        name: "docx",
      });
    } catch (error) {
      // Every host the app runs in has workers; one that doesn't shows the file without a preview.
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    worker.onmessage = (event: MessageEvent<{ ok: boolean; doc?: DocxDocument }>) => {
      worker.terminate();
      if (event.data.ok && event.data.doc) resolve(event.data.doc);
      else reject(new Error("unreadable"));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("worker"));
    };
    worker.postMessage(data.slice());
  });
}

/**
 * The phase of a Word document once read: with its tree, or, when it can't be read at all, as a
 * file with no preview and the sentence that says so. Null when the answer came after the reader
 * moved on: nothing is shown from it.
 */
export async function readDocxPhase(
  phase: Content,
  read: (data: Uint8Array) => Promise<DocxDocument>,
  current: () => boolean,
): Promise<Content | null> {
  let next: Content;
  try {
    next = { ...phase, docx: await read(phase.data) };
  } catch {
    next = { ...phase, body: "none", why: DOCX_WORDS.unreadable };
  }
  return current() ? next : null;
}

/** The document drawn, under its one line of what it leaves out, and its cut. */
export function DocxBody({ doc, drawn }: { doc: DocxDocument; drawn: string }) {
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
      <MarkdownOutline text={drawn}>
        <DocxView doc={doc} />
      </MarkdownOutline>
    </>
  );
}
