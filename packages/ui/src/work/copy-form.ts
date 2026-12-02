// The clean form the head's Copy puts beside a Markdown file's text (#1370, F-641), built in a
// worker of its own as soon as the file is open, never on the page's thread: parsing some files
// takes seconds. A press of Copy never waits on it: it takes the form if it is ready for exactly
// the text it copies, and the text alone if it is not, or if the worker failed or passed its
// deadline (`MAX_COPY_FORM_MS`). One form is kept, the open file's; nothing for any other.

import { MAX_COPY_FORM_MS } from "@clawtrate/core";
import { useCallback, useEffect, useRef } from "react";
import { MAX_RICH_COPY_CHARS } from "../rich-copy.ts";
import { readInWorker, type OfficeWorker } from "./docx/worker.ts";

const newWorker = (): OfficeWorker<string | null> =>
  new Worker(new URL("./copy-form-worker.ts", import.meta.url), {
    type: "module",
    name: "copy-form",
  });

/** A Markdown text's clean form, built in a worker within `MAX_COPY_FORM_MS`; null otherwise. */
export function buildInWorker(
  text: string,
  wanted: () => boolean,
  make: () => OfficeWorker<string | null> = newWorker,
): Promise<string | null> {
  if (text.length > MAX_RICH_COPY_CHARS) return Promise.resolve(null);
  return readInWorker(new TextEncoder().encode(text), wanted, make, MAX_COPY_FORM_MS).then(
    (html) => (typeof html === "string" ? html : null),
    () => null,
  );
}

/** A form built, and the text it was built from. */
export type KeptForm = { text: string; html: string | null };

/**
 * What a press of Copy puts beside `copied`: the form kept, when it was built from exactly that
 * text; otherwise none. It compares; it never builds.
 */
export const formFor = (kept: KeptForm | null, copied: string): string | null =>
  kept?.text === copied ? kept.html : null;

/**
 * The open Markdown file's clean form, built from `text` once it is open (null: none wanted):
 * the returned function gives it for the text a press copies, when it is ready for exactly that
 * text, and null otherwise. A new text, or none, drops the form kept and ends a build under way.
 */
export function useCopyForm(text: string | null): (copied: string) => string | null {
  const kept = useRef<KeptForm | null>(null);
  useEffect(() => {
    kept.current = null;
    if (text === null) return;
    let live = true;
    void buildInWorker(text, () => live).then((html) => {
      if (live) kept.current = { text, html };
    });
    return () => {
      live = false;
      kept.current = null;
    };
  }, [text]);
  return useCallback((copied) => formFor(kept.current, copied), []);
}
