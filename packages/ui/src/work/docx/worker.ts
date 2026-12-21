// A file read in a worker of its own (F-650, F-651, F-652, F-639): a document, a spreadsheet, a
// presentation, a diagram written in Markdown, or a large wallpaper clip (#4028). The worker
// has no access to the page, the bridge or the gateway. However the read ends, the worker is
// ended and the read settled once: its answer; an error posting to it, delivering its answer or
// in it; no answer within `MAX_DOCX_READ_MS`; or the reader no longer wanting it (`wanted`,
// checked every `WANTED_CHECK_MS`), when it moved to another file, task or gateway, or closed.

import { MAX_DOCX_READ_MS } from "@clawtrate/core";

/** What the page needs of a worker: so a test can stand one in. */
export type OfficeWorker<T, Input = Uint8Array> = {
  onmessage: ((event: MessageEvent<{ ok: boolean; doc?: T }>) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: Input): void;
  terminate(): void;
};

/** How often a read under way checks that the reader still wants it, in milliseconds. */
export const WANTED_CHECK_MS = 250;

export function readInWorker<T, Input extends { slice(): Input } = Uint8Array>(
  data: Input,
  wanted: () => boolean,
  make: () => OfficeWorker<T, Input>,
  deadlineMs: number = MAX_DOCX_READ_MS,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let worker: OfficeWorker<T, Input> | null = null;
    const end = (outcome: { doc: T } | { why: string }) => {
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
      if (event.data?.ok && event.data.doc !== undefined) end({ doc: event.data.doc });
      else end({ why: "unreadable" });
    };
    worker.onmessageerror = () => end({ why: "message" });
    worker.onerror = () => end({ why: "worker" });
    // Set before anything can end the read: no handler runs before this task is done.
    const deadline = setTimeout(() => end({ why: "deadline" }), deadlineMs);
    const watch = setInterval(() => {
      if (!wanted()) end({ why: "not wanted" });
    }, WANTED_CHECK_MS);
    try {
      worker.postMessage(data.slice());
    } catch {
      end({ why: "post" });
    }
  });
}
