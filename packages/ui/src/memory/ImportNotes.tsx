import { type GatewayStamp, type MemoryEntry } from "@clawtrate/core";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { MEMORY_SHOWN } from "./BotMemory.tsx";
import { duplicates, readNotes, type Note } from "./note-files.ts";

type Receipt = { undo: string; count: number };
export type NoteImport = {
  notes: Note[];
  checked: ReadonlySet<number>;
  first: number;
  receipt: Receipt | null;
};
export const EMPTY_IMPORT: NoteImport = { notes: [], checked: new Set(), first: 0, receipt: null };

const countLine = (n: number) => (n === 1 ? "1 note" : `${n} notes`);

export function ImportNotes({
  botId,
  stamp,
  items,
  value,
  onChange,
  locked,
  write,
}: {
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
  const { notes, checked, first, receipt } = value;
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const review = notes.length > 0;
  const focusBack = useRef(false);
  useEffect(() => {
    if (locked || reading || !focusBack.current) return;
    focusBack.current = false;
    (review ? heading : receipt ? undoButton : button).current?.focus();
  }, [locked, reading, review, receipt, first]);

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
  const selection = [...checked]
    .sort((a, b) => a - b)
    .flatMap((i) => {
      const note = notes[i];
      return note && !repeated[i] ? [{ name: note.name, text: note.text }] : [];
    });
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
  if (review)
    return (
      <div className="note-import">
        <h5 className="b-group" tabIndex={-1} ref={heading}>
          Choose notes to remember
        </h5>
        <ul className="memory-items">
          {notes.slice(first, first + MEMORY_SHOWN).map(({ text, name }, offset) => {
            const i = first + offset;
            const source = repeated[i] ? name + " · " + repeated[i] : name;
            return (
              <li className="b-note memory-item note-choice" key={i}>
                <input
                  id={`${prefix}-${i}`}
                  aria-label={text + " · " + source}
                  type="checkbox"
                  disabled={locked || !!repeated[i]}
                  checked={checked.has(i) && !repeated[i]}
                  onChange={(event) => {
                    const next = new Set(checked);
                    if (event.target.checked) next.add(i);
                    else next.delete(i);
                    onChange({ ...value, checked: next });
                  }}
                />
                {text.length > 36 ? (
                  <details>
                    <summary title={text}>{text}</summary>
                  </details>
                ) : (
                  <label htmlFor={`${prefix}-${i}`}>{text}</label>
                )}
                <small>{source}</small>
              </li>
            );
          })}
        </ul>
        {notes.length > MEMORY_SHOWN && (
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked || !first}
              onClick={() => {
                focusBack.current = true;
                onChange({ ...value, first: first - MEMORY_SHOWN });
              }}
            >
              Previous
            </button>
            <span>
              {first + 1}–{Math.min(first + MEMORY_SHOWN, notes.length)} of {notes.length}
            </span>
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked || first + MEMORY_SHOWN >= notes.length}
              onClick={() => {
                focusBack.current = true;
                onChange({ ...value, first: first + MEMORY_SHOWN });
              }}
            >
              Next
            </button>
          </div>
        )}
        <p className="b-hint" role="status">
          {selection.length} selected
        </p>
        {error && <p role="alert">{error}</p>}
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
            disabled={locked || !selection.length}
            onClick={() => void save()}
          >
            Save selected
          </button>
        </div>
      </div>
    );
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
      <button
        type="button"
        ref={button}
        className="button"
        data-size="sm"
        disabled={locked || reading}
        onClick={() => input.current?.click()}
      >
        Import notes
      </button>
    </div>
  );
}
