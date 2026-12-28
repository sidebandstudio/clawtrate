import { cutTo, type Transcript } from "@clawtrate/core";
import { firstLineOf } from "../cards/model.ts";
import { openFoldsAround } from "../folds.ts";
import { scrollToMessage } from "../reading-line.ts";
import { foundElement } from "../search/found.tsx";
import { itemText } from "../message-words.ts";

/** How much of a request a change is named by. */
const REQUEST_CHARS = 100;

/**
 * The request a file's change belongs to: the message that started its run, by the ids the record
 * holds. `itemId` is that message where it is loaded. A run only drawn by a message (`anchorKeyed`
 * unset) names none.
 */
export function changeRequest(
  transcript: Pick<Transcript, "runs" | "items"> | undefined,
  runId: string,
): { words: string; itemId: string | null } {
  const run = transcript?.runs.find((each) => each.id === runId);
  const started = run?.anchorKeyed ? run.anchorItemId : null;
  if (started === null)
    return { words: "The message this run answered isn't known.", itemId: null };
  const item = transcript?.items.find((each) => each.id === started);
  if (!item) return { words: "The message this run answered isn't loaded here.", itemId: null };
  const line = firstLineOf(itemText(item));
  const cut = cutTo(line, REQUEST_CHARS);
  return {
    words: line
      ? `Run for “${cut === line ? line : `${cut.trimEnd()}…`}”`
      : "Run for a message without text",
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
  if (!main || !transcript || transcript.sessionKey !== taskKey) return null;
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
