// What marking edits on an interactive page draws over it and under it (#3866): the part under the
// pointer outlined, a numbered pin on each part an edit was marked on, the note field by the part
// just pointed at, and below the page the count, the list and Apply. The page's frame reports the
// parts and where they are drawn (packages/engine/pages/display.js); nothing here reaches into it.

import { useEffect, useRef, useState } from "react";
import { CloseIcon } from "../icons.tsx";
import {
  MAX_PAGE_EDIT_CHARS,
  PAGE_EDIT_WORDS as WORDS,
  partName,
  type PageEdit,
  type PagePart,
} from "./page-edits.ts";

/** Where an element of the page is drawn, in the frame: x, y, width, height. */
export type Box = [number, number, number, number];

/** A pin's size, and the room between it and its part's top-left corner, in px. */
const PIN = 22;
const PIN_GAP = 2;
/** The room between a part and its outline, as the search ring keeps around a message (px). */
const RING = 4;

/** Over the page: the outline under the pointer, the pins, and the note being written. */
export function PageMarks({
  hover,
  pins,
  draft,
  onAdd,
  onCancel,
}: {
  hover: Box | null;
  pins: readonly { n: number; part: PagePart; box: Box }[];
  draft: { part: PagePart; box: Box } | null;
  onAdd: (text: string) => void;
  onCancel: () => void;
}) {
  return (
    <div className="page-marks">
      {hover && (
        <span
          className="page-mark-outline"
          aria-hidden="true"
          style={{ left: hover[0], top: hover[1], width: hover[2], height: hover[3] }}
        />
      )}
      {draft && (
        <span
          className="page-mark-outline"
          data-chosen
          aria-hidden="true"
          style={{
            left: draft.box[0],
            top: draft.box[1],
            width: draft.box[2],
            height: draft.box[3],
          }}
        />
      )}
      {pins.map(({ n, part, box }) => (
        <span
          key={n}
          className="page-pin"
          role="img"
          // Just outside the part's top-left corner, clear of its words.
          style={{ left: box[0] - PIN - PIN_GAP, top: box[1] - PIN - PIN_GAP }}
          aria-label={`Edit ${n}, ${partName(part)}`}
        >
          {n}
        </span>
      ))}
      {draft && <NoteField key={draft.part.id} {...draft} onAdd={onAdd} onCancel={onCancel} />}
    </div>
  );
}

function NoteField({
  part,
  box,
  onAdd,
  onCancel,
}: {
  part: PagePart;
  box: Box;
  onAdd: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  const add = () => {
    if (text.trim()) onAdd(text);
  };
  return (
    <div
      className="page-note"
      role="group"
      aria-label={partName(part)}
      // By the part, and never past the page's right edge.
      style={{
        left: `min(${Math.max(0, box[0])}px, max(0px, 100% - min(360px, 100% - 8px)))`,
        top: box[1] + box[3] + RING + 4,
      }}
    >
      <textarea
        ref={field}
        rows={2}
        value={text}
        maxLength={MAX_PAGE_EDIT_CHARS}
        placeholder={WORDS.placeholder}
        aria-label={`${WORDS.placeholder}: ${partName(part)}`}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            // Only the note goes: an expanded page stays open.
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            add();
          }
        }}
      />
      <div className="page-note-actions">
        <button
          type="button"
          className="icon-button"
          aria-label={WORDS.cancel}
          title={WORDS.cancel}
          onClick={onCancel}
        >
          <CloseIcon aria-hidden="true" />
        </button>
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="sm"
          disabled={!text.trim()}
          onClick={add}
        >
          {WORDS.add}
        </button>
      </div>
    </div>
  );
}

/**
 * Under the page, while there is something to show: what marking does or what became of the
 * edits, the count and list of edits, and Apply. While they are applied the list is held as sent.
 */
export function PageEditsBar({
  marking,
  edits,
  applying,
  status,
  canApply,
  onRemove,
  onRemoveAll,
  onApply,
}: {
  marking: boolean;
  edits: readonly PageEdit[];
  applying: boolean;
  status: string | null;
  canApply: boolean;
  onRemove: (at: number) => void;
  onRemoveAll: () => void;
  onApply: () => void;
}) {
  const count = edits.length;
  const line = applying ? WORDS.applying(count) : marking ? WORDS.hint : status;
  return (
    <div className="page-edits">
      {(line || (count > 0 && !applying)) && (
        <div className="page-edits-bar">
          <span className="page-edits-status" role="status">
            {line}
          </span>
          {count > 0 && !applying && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              disabled={!canApply}
              onClick={onApply}
            >
              {WORDS.apply(count)}
            </button>
          )}
        </div>
      )}
      {count > 0 && (
        <section className="page-edits-list" aria-label={WORDS.pending(count)}>
          <h3>{WORDS.pending(count)}</h3>
          <ol>
            {edits.map((edit, at) => (
              <li key={at}>
                <span className="page-edit-n" aria-hidden="true">
                  {at + 1}
                </span>
                <span className="page-edit-words">
                  <span className="page-edit-part">{partName(edit.part)}</span>
                  <span className="page-edit-note">{edit.text}</span>
                </span>
                {!applying && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={WORDS.remove(at + 1)}
                    title={WORDS.remove(at + 1)}
                    onClick={() => onRemove(at)}
                  >
                    <CloseIcon aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ol>
          {!applying && (
            <button type="button" className="link-button page-edits-clear" onClick={onRemoveAll}>
              {WORDS.removeAll}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
