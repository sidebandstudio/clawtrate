// What marking edits on an interactive page draws over it and under it (#3866): the part under the
// pointer outlined, a numbered pin on each part an edit was marked on, and below the page the note
// being written, the count, the list and Apply. The page's frame reports the
// parts and where they are drawn (packages/engine/pages/display.js); nothing here reaches into it.

import type { RefObject } from "react";
import { CloseIcon } from "../icons.tsx";
import {
  MAX_PAGE_EDIT_CHARS,
  MAX_PAGE_EDITS,
  PAGE_EDIT_WORDS as WORDS,
  partName,
  type PageEdit,
  type MarkedEdit,
  type PagePart,
} from "./page-edits.ts";

/** Where an element of the page is drawn, in the frame: x, y, width, height. */
export type Box = [number, number, number, number];

/** A pin's size, and the room between it and its part's top-left corner, in px. */
const PIN = 22;
const PIN_GAP = 2;

/**
 * Where a pin sits along one side: just outside its part's top-left corner, clear of its words,
 * and inside the page when that corner is at the page's own edge.
 */
const pinAt = (corner: number) =>
  corner < 0 ? corner - PIN - PIN_GAP : Math.max(0, corner - PIN - PIN_GAP);

/**
 * Over the page: the outline under the pointer, the one around the part being written about, and
 * the pins. A page says where its parts are, so they are cut at the page's own edges
 * (`.page-marks`) and never reach another control.
 */
export function PageMarks({
  hover,
  chosen,
  pins,
}: {
  hover: Box | null;
  chosen: Box | null;
  pins: readonly { n: number; part: PagePart; box: Box }[];
}) {
  return (
    <div className="page-marks">
      {hover && <Outline box={hover} />}
      {chosen && <Outline box={chosen} chosen />}
      {pins.map(({ n, part, box }) => (
        <span
          key={n}
          className="page-pin"
          role="img"
          style={{ left: pinAt(box[0]), top: pinAt(box[1]) }}
          aria-label={`Edit ${n}, ${partName(part)}`}
        >
          {n}
        </span>
      ))}
    </div>
  );
}

function Outline({ box: [left, top, width, height], chosen }: { box: Box; chosen?: boolean }) {
  return (
    <span
      className="page-mark-outline"
      data-chosen={chosen || undefined}
      aria-hidden="true"
      style={{ left, top, width, height }}
    />
  );
}

/**
 * The note being written, in a row of its own under the page, kept in view while the page is: the
 * page has no say in where it sits. While the list is `held`, the note waits in its field.
 */
export function PageNote({
  note,
  field,
  held,
  onWrite,
  onAdd,
  onCancel,
  onEscape,
}: {
  note: PageEdit;
  field: RefObject<HTMLTextAreaElement | null>;
  held: boolean;
  onWrite: (text: string) => void;
  onAdd: () => void;
  onCancel: () => void;
  /** The person leaves the field. Words in it stay. */
  onEscape: () => void;
}) {
  const name = partName(note.part);
  const ready = !held && note.text.trim() !== "";
  return (
    <div className="page-note" role="group" aria-label={name}>
      <span className="page-edit-part">{name}</span>
      <textarea
        ref={field}
        data-keeps-words=""
        rows={2}
        value={note.text}
        maxLength={MAX_PAGE_EDIT_CHARS}
        placeholder={WORDS.placeholder}
        aria-label={`${WORDS.placeholder}: ${name}`}
        onChange={(event) => onWrite(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            // Only the field is left: an expanded page stays open.
            event.preventDefault();
            onEscape();
          }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (ready) onAdd();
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
          disabled={!ready}
          onClick={onAdd}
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
  lost,
  applying,
  status,
  offered,
  canApply,
  onRemove,
  onRemoveAll,
  onApply,
}: {
  marking: boolean;
  edits: readonly MarkedEdit[];
  /** The edits whose part the version drawn had, and doesn't show now. */
  lost: ReadonlySet<number>;
  applying: boolean;
  status: string | null;
  /** This engine can apply edits. Without that they stay listed, with no Apply. */
  offered: boolean;
  canApply: boolean;
  onRemove: (id: number) => void;
  onRemoveAll: () => void;
  onApply: () => void;
}) {
  const count = edits.length;
  const full = count >= MAX_PAGE_EDITS && !applying;
  const line = applying || !marking ? status : full ? null : WORDS.hint;
  return (
    <div className="page-edits">
      {(line || (count > 0 && !applying && offered)) && (
        <div className="page-edits-bar">
          <span className="page-edits-status" role="status">
            {line}
          </span>
          {count > 0 && !applying && offered && (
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
          {full && (
            <p className="page-edits-full" role="status">
              {WORDS.full}
            </p>
          )}
          <ol>
            {edits.map((edit, at) => (
              <li key={edit.id}>
                <span className="page-edit-n" aria-hidden="true">
                  {at + 1}
                </span>
                <span className="page-edit-words">
                  <span className="page-edit-part">{partName(edit.part)}</span>
                  <span className="page-edit-note">{edit.text}</span>
                  {lost.has(edit.id) && <span className="page-edit-part">{WORDS.lost}</span>}
                </span>
                {!applying && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={WORDS.remove(at + 1)}
                    title={WORDS.remove(at + 1)}
                    onClick={() => onRemove(edit.id)}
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
