// The reading view's one bar (an open file in the whole window): the chat's title pill in the
// middle, the creature, the bot's name and the file's title, which for a file handed over opens its
// facts, Show in chat and the steps to the previous and next file; and at the right only what acts
// on the file: the page count, Find, the zoom, Download and Close. Its words are not text to select
// (rule 7).

import { useRef, useState, type ReactNode } from "react";
import { CloseIcon } from "../icons.tsx";
import { Menu, type MenuEntry } from "../Menu.tsx";
import type { ReaderPlace } from "./reader-steps.ts";
import type { Step } from "./ReaderSteps.tsx";

/** The keys that step to the previous and next file in the reading view, as the menu shows them. */
export const STEP_KEYS: Record<Step, string> = { previous: "⌥⌘←", next: "⌥⌘→" };

/** The step a key asks for in the reading view: ⌥⌘← and ⌥⌘→; null for any other key. */
export function stepKey(event: {
  key: string;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}): Step | null {
  if (!event.altKey || !(event.metaKey || event.ctrlKey) || event.shiftKey) return null;
  return event.key === "ArrowLeft" ? "previous" : event.key === "ArrowRight" ? "next" : null;
}

/**
 * The title pill's menu: the file's facts under its title, Show in chat, and the previous and next
 * file with their keys; those two left out with a single file.
 */
export function pillMenu({
  title,
  facts,
  onShowInChat,
  steps,
}: {
  title: string;
  facts: ReadonlyArray<[string, string]>;
  onShowInChat: () => void;
  steps: { place: ReaderPlace; onStep: (step: Step) => void } | null;
}): MenuEntry[] {
  return [
    // Its facts under its title, which names it already.
    {
      kind: "head",
      title,
      lines: facts
        .filter(([label]) => label !== "Name")
        .map(([label, value]) => `${label}: ${value}`),
    },
    { kind: "item", label: "Show in chat", onSelect: onShowInChat },
    ...(steps
      ? (["previous", "next"] as const).map((step): MenuEntry => ({
          kind: "item",
          label: step === "previous" ? "Previous file" : "Next file",
          hint: STEP_KEYS[step],
          disabled: (step === "previous" ? steps.place.previous : steps.place.next) === null,
          onSelect: () => steps.onStep(step),
        }))
      : []),
  ];
}

export function ReadingBar({
  creature,
  bot,
  title,
  pill,
  slot,
  find,
  zoom,
  download,
  onClose,
}: {
  /** The bot's creature, drawn at the pill's size. */
  creature: ReactNode;
  bot: string;
  /** The file's title, as the reader names it. */
  title: string;
  /** What the title opens; null for a file no message handed over, whose title opens nothing. */
  pill: {
    /** What the reader's "i" says of the file: its rows, label and value. */
    facts: ReadonlyArray<[string, string]>;
    onShowInChat: () => void;
    /** Where the file stands among the task's files, and the step; none with a single file. */
    steps: { place: ReaderPlace; onStep: (step: Step) => void } | null;
  } | null;
  /** Where the viewer puts its page count (a kind with pages). */
  slot: ((node: HTMLElement | null) => void) | null;
  find: ReactNode;
  zoom: ReactNode;
  download: ReactNode;
  onClose: () => void;
}) {
  const left = slot !== null || find !== null;
  return (
    <div className="reading-bar" data-testid="reading-bar">
      <div className="reading-pill">
        {pill ? (
          <TitlePill creature={creature} bot={bot} title={title} {...pill} />
        ) : (
          <div className="title-pill" title={title} data-testid="reading-pill">
            {creature}
            <bdi className="title-pill-name">{bot}</bdi>
            <span className="title-pill-task">{title}</span>
          </div>
        )}
      </div>
      <div className="reading-tools">
        {slot && <span className="pdf-where-slot reading-count-slot" ref={slot} />}
        {find}
        {zoom && (
          <>
            {left && <span className="reading-divider" aria-hidden="true" />}
            <span className="reading-zoom">{zoom}</span>
          </>
        )}
        {(left || zoom) && <span className="reading-divider" aria-hidden="true" />}
        {download}
        <button
          type="button"
          className="icon-button reading-close"
          aria-label="Close"
          title="Close (Esc)"
          onClick={onClose}
          data-testid="reading-close"
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}

/** A handed-over file's title: it opens the file's facts and what goes from it. */
function TitlePill({
  creature,
  bot,
  title,
  facts,
  onShowInChat,
  steps,
}: {
  creature: ReactNode;
  bot: string;
  title: string;
  facts: ReadonlyArray<[string, string]>;
  onShowInChat: () => void;
  steps: { place: ReaderPlace; onStep: (step: Step) => void } | null;
}) {
  const pill = useRef<HTMLButtonElement>(null);
  /** The pill, while its menu is open: where the menu hangs, and the trigger it leaves to. */
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const entries = pillMenu({
    title,
    facts,
    onShowInChat: () => {
      setMenu(null);
      onShowInChat();
    },
    steps: steps && {
      place: steps.place,
      onStep: (step) => {
        setMenu(null);
        steps.onStep(step);
      },
    },
  });
  return (
    <>
      <button
        type="button"
        ref={pill}
        className="title-pill"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        aria-label={`${bot}, ${title}`}
        title={title}
        onClick={(event) => {
          const trigger = event.currentTarget;
          setMenu((open) => (open ? null : trigger));
        }}
        data-testid="reading-pill"
      >
        {creature}
        <bdi className="title-pill-name">{bot}</bdi>
        <span className="title-pill-task">{title}</span>
      </button>
      {menu && (
        <Menu
          label={title}
          entries={entries}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) pill.current?.focus();
          }}
          trigger={menu}
          className="b-menu reading-menu"
          fitWindow
          style={{
            position: "fixed",
            left: Math.max(8, rectOf(menu).left + rectOf(menu).width / 2 - 140),
            top: rectOf(menu).bottom + 6,
            width: 280,
          }}
        />
      )}
    </>
  );
}

const rectOf = (element: HTMLElement) => element.getBoundingClientRect();

/** ⌘A or Ctrl+A: select all. */
export const selectAllKey = (event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}): boolean => (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "a";

/** A field the person types in, where select-all is the field's own. */
export const editable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

/**
 * Select-all in the reading view: the file's own text and nothing of the bar, the strip or the
 * composer. Take the text layers of a PDF, or just the lines or changed rows of a comparison.
 */
export function selectPageText(body: HTMLElement | null): void {
  const selection = window.getSelection();
  if (!body || !selection) return;
  const layers = body.querySelectorAll(".pdf-text");
  const range = document.createRange();
  if (layers.length > 0) {
    range.setStartBefore(layers[0]!);
    range.setEndAfter(layers[layers.length - 1]!);
  } else {
    const content =
      body.querySelector(
        ".code-view, .reader-preview, .compare-lines, .reader-compare .artifact-table",
      ) ?? body;
    range.selectNodeContents(content);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}
