// The way from a step to its file and back (work-pane.md, section 10). The
// shell provides it; a step in the conversation asks it for its links with
// `<StepFileLinks call=… />`, and the Work pane uses `showInChat`.

import type { CallSteps } from "@clawtrate/core";
import { createContext, useContext } from "react";
import type { ExchangeRequest } from "../cards/exchange.ts";
import { actionKey, readView, viewKeys, writeView } from "../actions/view-state.ts";
import type { ArtifactRequest } from "./ArtifactReader.tsx";

/** A step of the task, by its run and its id: another run can use the same id. */
export type StepRef = { runId: string; stepId: string };

export const isSameStep = (one: StepRef | null | undefined, other: StepRef): boolean =>
  one?.runId === other.runId && one.stepId === other.stepId;

/** What "Open file" asks the pane to show. */
export type FileRequest = {
  path: string;
  /** "workspace": a file of the bot's folder, found by search, not one of the task's. */
  source: "task" | "workspace";
  /** The step it came from: a write opens on its change, a read on the source. */
  step: StepRef | null;
  view: "changes" | "source" | null;
  /** Grows with every request, so the same file asked twice opens twice. */
  nonce: number;
};

/** A call by its id, and its run's when that is known. */
export type CallRef = { id: string; runId?: string | undefined };

/** A call's step that named files, and their paths, as the engine read them. */
export type StepFiles = { step: StepRef; paths: string[]; change: boolean };

/** The files a call's own step named; null for none. */
export function stepFiles(calls: CallSteps, call: CallRef): StepFiles | null {
  const { step, run } = calls.get(call.id, call.runId) ?? {};
  if (!run || !step?.files?.paths.length) return null;
  return {
    step: { runId: run.id, stepId: step.id },
    paths: step.files.paths,
    change: step.toolName?.toLowerCase() !== "read",
  };
}

export type WorkLinks = {
  filesOf(call: CallRef): StepFiles | null;
  openFile(path: string, from: { step: StepRef; change: boolean }): void;
  /** The file "Show in chat" left from, while the pane is not open on it. */
  back: { path: string; step: StepRef } | null;
  goBack(): void;
  /** A file a bot handed over, opened in the pane (section 13). */
  openArtifact?(request: Omit<ArtifactRequest, "nonce" | "openedOn">): void;
  /** Every message between the open task's bot and another, in the pane's place (#4326). */
  openExchange?(request: ExchangeRequest): void;
};

let choices = 0;
/**
 * The person chose something to open beside the conversation. What it answers says whether that is
 * still their newest choice: one that has to be looked for first never opens over a newer (#4223).
 */
export function choose(): () => boolean {
  const mine = (choices += 1);
  return () => mine === choices;
}

export const WorkLinksContext = createContext<WorkLinks | null>(null);

const nameOf = (path: string) => path.split("/").pop() ?? path;

/**
 * "Open file" after a file step's path, and "Back to <file>" on the step "Show
 * in chat" reached. Nothing for a step that named no file.
 */
export function StepFileLinks({ call }: { call: CallRef }) {
  const links = useContext(WorkLinksContext);
  const files = links?.filesOf(call);
  if (!links || !files) return null;
  const { step, paths, change } = files;
  return (
    <p className="step-file-links">
      {paths.map((path) => (
        <span key={path} className="step-file-link">
          <code>{path}</code>
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`Open ${nameOf(path)} in the Work pane`}
            onClick={() => links.openFile(path, { step, change })}
          >
            Open file
          </button>
          {isSameStep(links.back?.step, step) && links.back?.path === path && (
            <button type="button" className="link-button" onClick={links.goBack}>
              Back to {nameOf(path)}
            </button>
          )}
        </span>
      ))}
    </p>
  );
}

/** The element drawn for a call, or with `data-first` for the fold it is first in; of its run, when known. */
export const callSelector = (
  { id, runId }: CallRef,
  by: "data-call" | "data-first" = "data-call",
): string =>
  `[${by}="${CSS.escape(id)}"]${runId === undefined ? "" : `[data-call-run="${CSS.escape(runId)}"]`}`;

/** Where a call is in the conversation: its card, or its row in a fold. */
const stepElement = (call: CallRef): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.transcript ${callSelector(call)}`);

/**
 * Bring a call into view the way section 10 says: open its fold and the call
 * itself through the conversation's view state, on its Readable view so
 * "Back to <file>" is there, then scroll its line just under the protected
 * band, fill it for 1.6 s and move focus to its summary. False when the
 * conversation does not show the call.
 */
export function revealStep(taskKey: string, call: CallRef, stillHere = () => true): boolean {
  if (!stillHere()) return false;
  const key = actionKey(call);
  // The fold it is in, by its first member's key: the fold's element names the same.
  const fold = readView(taskKey, viewKeys.member(key));
  const foldElement = () =>
    typeof fold === "string"
      ? ([...document.querySelectorAll<HTMLElement>(".transcript [data-first]")].find(
          (each) => actionKey({ id: each.dataset.first!, runId: each.dataset.callRun }) === fold,
        ) ?? null)
      : null;
  if (stepElement(call) === null && foldElement() === null) return false;
  if (typeof fold === "string") writeView(taskKey, viewKeys.fold(fold), true);
  // The step is in its run's block (#4730): open the line that holds it.
  const holder = stepElement(call) ?? foldElement();
  const line = holder?.closest<HTMLElement>(".run-line[data-run], .status-panel[data-live-run]");
  const runId = line?.dataset.run ?? line?.dataset.liveRun;
  if (runId) {
    writeView(taskKey, viewKeys.run(runId), true);
    writeView(taskKey, viewKeys.changes(runId), true);
  }
  writeView(taskKey, viewKeys.call(key), true);
  writeView(taskKey, viewKeys.view(key), "readable");
  // Once the fold and the row are drawn open.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      // The drawer or fold may have closed onto a different task with the same call.
      if (!stillHere()) return;
      const step = stepElement(call);
      if (!step) return;
      const scroller = step.closest<HTMLElement>(".transcript");
      if (scroller) {
        const band = 100;
        const top = step.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scroller.scrollTop += top - band;
      }
      step.dataset.flash = "true";
      const clear = () => delete step.dataset.flash;
      step.addEventListener("animationend", clear, { once: true });
      step.addEventListener("focusout", clear, { once: true });
      (step.querySelector<HTMLElement>(":scope > summary") ?? step).focus({ preventScroll: true });
    }),
  );
  return true;
}
