import { utf8Length, type GatewayStamp, type MemoryEntry } from "@clawtrate/core";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { useClippedText } from "../clipped-text.ts";
import { ChevronIcon } from "../icons.tsx";
import { duplicates, readNotes, type Note } from "./note-files.ts";

type Receipt = { undo: string; count: number };
export type NoteImport = {
  notes: Note[];
  checked: ReadonlySet<number>;
  shown: number;
  receipt: Receipt | null;
};
export const EMPTY_IMPORT: NoteImport = {
  notes: [],
  checked: new Set(),
  shown: 100,
  receipt: null,
};

const countLine = (n: number) => (n === 1 ? "1 note" : `${n} notes`);

function NoteChoice({
  note,
  reason,
  checked,
  locked,
  onCheck,
}: {
  note: Note;
  reason: string | null;
  checked: boolean;
  locked: boolean;
  onCheck: (checked: boolean) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [measure, clipped] = useClippedText(note.text);
  return (
    <li className="note-choice">
      <label>
        <input
          type="checkbox"
          aria-label={[note.text, note.name, reason].filter(Boolean).join(" · ")}
          disabled={locked || !!reason}
          checked={checked && !reason}
          onChange={(event) => onCheck(event.target.checked)}
        />
        <span className="note-words">
          <span id={id} ref={measure} data-open={open || undefined}>
            {note.text}
          </span>
          {reason && <small>{reason}</small>}
        </span>
      </label>
      {(clipped || open) && (
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-expanded={open}
          aria-controls={id}
          aria-label={(open ? "Collapse note" : "Show full note") + " · " + note.text}
          onClick={() => setOpen(!open)}
        >
          <ChevronIcon />
        </button>
      )}
    </li>
  );
}

export function ImportNotes({
  add,
  botId,
  stamp,
  items,
  value,
  onChange,
  locked,
  write,
}: {
  add: ReactNode;
  botId: string;
  stamp: GatewayStamp;
  items: MemoryEntry[];
  value: NoteImport;
  onChange: (next: NoteImport) => void;
  locked: boolean;
  write: (
    run: () => Promise<void>,
    said: string,
    failed: (reason: string) => void,
  ) => Promise<boolean>;
}) {
  const bridge = useBridge();
  const prefix = useId();
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const { notes, checked, shown, receipt } = value;
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const review = notes.length > 0;
  const focusBack = useRef(false);
  useEffect(() => {
    if (locked || reading || !focusBack.current) return;
    focusBack.current = false;
    (review ? heading : receipt ? undoButton : button).current?.focus();
  }, [locked, reading, review, receipt]);

  // The refreshed list can push the focused receipt below the panel after saving.
  useEffect(() => {
    if (receipt && undoButton.current === document.activeElement)
      undoButton.current?.closest(".note-import")?.scrollIntoView({ block: "nearest" });
  }, [items, receipt]);

  async function pick(files: File[]) {
    if (!files.length) return;
    setReading(true);
    setError(null);
    setResult(null);
    try {
      onChange({ ...EMPTY_IMPORT, notes: await readNotes(files), receipt });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      focusBack.current = true;
      setReading(false);
    }
  }

  const repeated = useMemo(
    () =>
      duplicates(
        notes,
        items.filter((item) => item.scope === "bot").map((item) => item.text),
      ),
    [notes, items],
  );
  const choices = useMemo(() => repeated.flatMap((reason, i) => (reason ? [] : [i])), [repeated]);
  const selected = choices.filter((i) => checked.has(i));
  const all = selected.length > 0 && selected.length === choices.length;
  const selection =
    selected.length > 200
      ? []
      : selected.map((i) => {
          const { name, text } = notes[i]!;
          return { name, text };
        });
  const limit =
    selected.length > 200
      ? "Choose up to 200 notes at a time."
      : utf8Length(JSON.stringify(selection)) > 48 * 1024
        ? "Choose fewer notes. The selection is over 48 KB."
        : null;
  async function save() {
    setError(null);
    await write(
      async () => {
        const saved = await bridge.invoke({
          type: "importMemoryNotes",
          botId,
          stamp,
          notes: selection,
        });
        focusBack.current = true;
        onChange({ ...EMPTY_IMPORT, receipt: saved });
      },
      "Notes saved",
      setError,
    );
  }
  async function undo({ undo, count }: Receipt) {
    setError(null);
    await write(
      async () => {
        const { removed } = await bridge.invoke({ type: "undoMemoryImport", botId, stamp, undo });
        focusBack.current = true;
        onChange(EMPTY_IMPORT);
        setResult(
          removed === count
            ? "Import undone."
            : `Removed ${countLine(removed)}. Changed or missing notes were left alone.`,
        );
      },
      "Checked which notes could be removed",
      setError,
    );
  }
  if (review) {
    // Keep the rendered list small even when a text file has thousands of short lines.
    const files: { name: string; start: number; notes: Note[] }[] = [];
    for (const [i, note] of notes.slice(0, shown).entries()) {
      const previous = files.at(-1);
      if (previous?.name === note.name) previous.notes.push(note);
      else files.push({ name: note.name, start: i, notes: [note] });
    }
    return (
      <div className="note-review">
        <h4 className="b-group" tabIndex={-1} ref={heading}>
          Choose notes to remember
        </h4>
        <div className="note-scroll">
          <div className="facts note-files">
            {files.map(({ name, start, notes: rows }) => (
              <section key={start}>
                <h5 id={prefix + start} title={name}>
                  {name}
                </h5>
                <ul aria-labelledby={prefix + start}>
                  {rows.map((note, offset) => {
                    const i = start + offset;
                    return (
                      <NoteChoice
                        key={i}
                        note={note}
                        reason={repeated[i] ?? null}
                        locked={locked}
                        checked={checked.has(i)}
                        onCheck={(check) => {
                          const next = new Set(checked);
                          if (check) next.add(i);
                          else next.delete(i);
                          onChange({ ...value, checked: next });
                        }}
                      />
                    );
                  })}
                </ul>
              </section>
            ))}
            {shown < notes.length && (
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => onChange({ ...value, shown: shown + 100 })}
              >
                Show more ({shown} of {notes.length})
              </button>
            )}
          </div>
        </div>
        {limit && (
          <p role="status" className="b-hint">
            {limit}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="b-actions note-foot">
          <div className="b-actions">
            <span role="status">{selected.length} selected</span>
            <button
              type="button"
              className="link-button"
              aria-label={all ? "Clear selection" : undefined}
              disabled={locked || !choices.length}
              onClick={() => onChange({ ...value, checked: new Set(all ? [] : choices) })}
            >
              {all ? "Clear" : "Select all"}
            </button>
          </div>
          <div className="b-actions">
            <button
              type="button"
              className="button"
              disabled={locked}
              onClick={() => {
                focusBack.current = true;
                onChange({ ...EMPTY_IMPORT, receipt });
                setError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={locked || !selection.length || !!limit}
              onClick={() => void save()}
            >
              Save selected
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="note-import">
      <input
        hidden
        type="file"
        multiple
        accept=".txt,.md,.markdown"
        ref={input}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void pick(files);
        }}
      />
      {receipt && (
        <div className="b-actions">
          <span role="status">Saved {countLine(receipt.count)}.</span>
          <button
            ref={undoButton}
            type="button"
            className="button"
            data-size="sm"
            disabled={locked || reading}
            onClick={() => void undo(receipt)}
          >
            Undo
          </button>
        </div>
      )}
      {result && <p role="status">{result}</p>}
      {error && <p role="alert">{error}</p>}
      {reading && <p role="status">Reading notes…</p>}
      <div className="b-actions">
        {add}
        <button
          type="button"
          ref={button}
          className="button"
          data-size="sm"
          disabled={locked || reading}
          onClick={() => input.current?.click()}
        >
          Add from files
        </button>
      </div>
    </div>
  );
}
