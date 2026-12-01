// A Word document a bot handed over, in the reader (F-650): read off the page's thread once its
// bytes are in, then drawn with the line over it for what it doesn't show and the sentence for a
// cut document, inside the rendered report's outline. A read answered after the reader moved on
// (another file, task or gateway) is dropped, as every other read is.

import { MAX_DOCX_READ_MS } from "@clawtrate/core";
import type { ArtifactPhase } from "../ArtifactReader.tsx";
import { MarkdownOutline } from "../MarkdownOutline.tsx";
import type { DocxDocument } from "./docx.ts";
import { DocxView } from "./DocxView.tsx";
import { DOCX_WORDS } from "./words.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

/** What the page needs of a worker: so a test can stand one in. */
export type DocxWorker = {
  onmessage: ((event: MessageEvent<{ ok: boolean; doc?: DocxDocument }>) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: Uint8Array): void;
  terminate(): void;
};

/** How often a read under way checks that the reader still wants it, in milliseconds. */
export const DOCX_WANTED_CHECK_MS = 250;

const newWorker = (): DocxWorker =>
  new Worker(new URL("./docx-worker.ts", import.meta.url), { type: "module", name: "docx" });

/**
 * The document read in a worker of its own. However the read ends, the worker is ended and the
 * read settled once: its answer; an error posting to it, delivering its answer or in it; no
 * answer within `MAX_DOCX_READ_MS`; or the reader no longer wanting it (`wanted`, checked every
 * `DOCX_WANTED_CHECK_MS`), when it moved to another file, task or gateway, or closed.
 */
export function readDocxOffThread(
  data: Uint8Array,
  wanted: () => boolean = () => true,
  make: () => DocxWorker = newWorker,
): Promise<DocxDocument> {
  return new Promise((resolve, reject) => {
    let worker: DocxWorker | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let watch: ReturnType<typeof setInterval> | undefined;
    const end = (outcome: { doc: DocxDocument } | { why: string }) => {
      if (!worker) return;
      const ended = worker;
      worker = null;
      clearTimeout(deadline);
      clearInterval(watch);
      ended.onmessage = ended.onmessageerror = ended.onerror = null;
      ended.terminate();
      if ("doc" in outcome) resolve(outcome.doc);
      else reject(new Error(outcome.why));
    };
    try {
      worker = make();
    } catch (error) {
      // Every host the app runs in has workers; one that doesn't shows the file without a preview.
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    worker.onmessage = (event) => {
      if (event.data?.ok && event.data.doc) end({ doc: event.data.doc });
      else end({ why: "unreadable" });
    };
    worker.onmessageerror = () => end({ why: "message" });
    worker.onerror = () => end({ why: "worker" });
    deadline = setTimeout(() => end({ why: "deadline" }), MAX_DOCX_READ_MS);
    watch = setInterval(() => {
      if (!wanted()) end({ why: "not wanted" });
    }, DOCX_WANTED_CHECK_MS);
    try {
      worker.postMessage(data.slice());
    } catch {
      end({ why: "post" });
    }
  });
}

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
