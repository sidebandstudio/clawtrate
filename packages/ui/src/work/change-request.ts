import { cutTo, type FileSource, type Transcript } from "@clawtrate/core";
import { firstLineOf } from "../cards/model.ts";
import { openFoldsAround } from "../folds.ts";
import { scrollToMessage } from "../reading-line.ts";
import { foundElement } from "../search/found.tsx";
import { itemText } from "../message-words.ts";

/** How much of a request a change is named by. */
const REQUEST_CHARS = 100;

/**
 * The message that opened the run, or the last follow-up recorded before this call. A steer
 * follows a particular call in this run. Neither its time nor the order calls finished in
 * establishes which came first, and being earlier doesn't say what caused the change.
 */
export function changeRequest(
  transcript: Transcript | undefined,
  taskKey: string,
  { runId, stepId }: FileSource,
): { words: string; itemId: string | null } {
  const unloaded = { words: "The message this run answered isn't loaded here.", itemId: null };
  if (transcript?.sessionKey !== taskKey || transcript.status !== "ready") return unloaded;
  const run = transcript.runs.find((each) => each.id === runId);
  if (!run?.anchorKeyed || run.anchorItemId === null)
    return { words: "The message this run answered isn't known.", itemId: null };
  const change = run.steps.findIndex((step) => step.id === stepId);
  if (change < 0) return unloaded;
  let item = transcript.items.find((each) => each.id === run.anchorItemId);
  for (const next of transcript.items) {
    if (next.role !== "user" || !next.steered || next.steerWaiting || next.intoRun !== runId)
      continue;
    if (next.beforeFirstCall) {
      item = next;
      continue;
    }
    // An older record can lack a count entirely, or the call it names may be missing.
    const after = run.steps.findIndex((step) => step.toolCallId === next.followsCall);
    if (after < 0)
      return { words: "The order of these messages and changes isn't known.", itemId: null };
    if (after < change) item = next;
  }
  if (!item) return unloaded;
  const line = firstLineOf(itemText(item));
  const cut = cutTo(line, REQUEST_CHARS);
  const label = item.id === run.anchorItemId ? "Run for" : "After";
  return {
    words: line
      ? `${label} “${cut === line ? line : `${cut.trimEnd()}…`}”`
      : `${label} a message without text`,
    itemId: item.id,
  };
}

/** The drawer can take two frames to close. Never land on a different task in the meantime. */
export function requestRow(
  main: Element | null,
  transcript: Transcript | undefined,
  taskKey: string | null,
  itemId: string,
): HTMLElement | null {
  if (!main || transcript?.status !== "ready" || transcript.sessionKey !== taskKey) return null;
  if (!transcript.items.some((item) => item.id === itemId)) return null;
  const unit = foundElement(main, transcript, itemId);
  if (!unit) return null;
  openFoldsAround(unit);
  const row = unit.querySelector<HTMLElement>(".msg") ?? unit;
  // A message without words is drawn as its files alone, which take no focus.
  if (!row.hasAttribute("tabindex")) row.tabIndex = -1;
  return row;
}

/** A request or a file sent in the chat. The file has its own button to focus. */
export function revealFileRow(row: HTMLElement | null): boolean {
  if (!row?.closest(".transcript")) return false;
  scrollToMessage(row, "center");
  row.dataset.flash = "true";
  const clear = () => delete row.dataset.flash;
  row.addEventListener("animationend", clear, { once: true });
  row.addEventListener("focusout", clear, { once: true });
  (row.querySelector<HTMLElement>(".bot-file-open") ?? row).focus({ preventScroll: true });
  return true;
}
