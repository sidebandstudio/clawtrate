// A spreadsheet a bot handed over, in the reader (F-651): read off the page's thread once its
// bytes are in, then drawn as the reader's own table, one sheet at a time, chosen from a row of
// its sheets' names (the first shown, each choice kept while the file is open). Sort, filter and
// copying cells are the table view's own. A read answered after the reader moved on is dropped.

import { useId, useState } from "react";
import type { ArtifactPhase } from "../ArtifactReader.tsx";
import { ARTIFACT_WORDS } from "../artifact.ts";
import { readInWorker, type OfficeWorker } from "../docx/worker.ts";
import { TableView } from "../TableView.tsx";
import { XLSX_WORDS } from "./words.ts";
import type { Workbook } from "./xlsx.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

const newWorker = (): OfficeWorker<Workbook> =>
  new Worker(new URL("./xlsx-worker.ts", import.meta.url), { type: "module", name: "xlsx" });

/** The workbook read in a worker of its own, ended on every path (`readInWorker`). */
export const readXlsxOffThread = (
  data: Uint8Array,
  wanted: () => boolean = () => true,
  make: () => OfficeWorker<Workbook> = newWorker,
): Promise<Workbook> => readInWorker(data, wanted, make);

/**
 * The phase of a spreadsheet once read: with its workbook, or, when it can't be read at all or in
 * time, as a file with no preview and the sentence that says so. Null when the answer came after
 * the reader moved on.
 */
export async function readXlsxPhase(
  phase: Content,
  read: (data: Uint8Array, wanted: () => boolean) => Promise<Workbook>,
  current: () => boolean,
): Promise<Content | null> {
  let next: Content;
  try {
    next = { ...phase, xlsx: await read(phase.data, current) };
  } catch {
    next = { ...phase, body: "none", why: XLSX_WORDS.unreadable };
  }
  return current() ? next : null;
}

/** The workbook: its sheets to choose from, the line of what it leaves out, and the sheet. */
export function XlsxBody({ workbook, name }: { workbook: Workbook; name: string }) {
  const [chosen, setChosen] = useState(0);
  const sheet = workbook.sheets[chosen] ?? workbook.sheets[0];
  const left = XLSX_WORDS.left(workbook.left, sheet);
  // Save gives the whole workbook; Copy has no whole file to give.
  const cut = sheet?.table.rows.length ? ARTIFACT_WORDS.tableCut(sheet.table, null, false) : null;
  // The sheets are tabs of one panel: each tab names the panel, and the panel its tab.
  const ids = useId();
  const tabId = (index: number) => `${ids}-sheet-${index}`;
  const tabbed = workbook.sheets.length > 1;
  return (
    <>
      {workbook.sheets.length > 1 && (
        <div className="seg reader-views xlsx-sheets" role="tablist" aria-label={XLSX_WORDS.sheets}>
          {workbook.sheets.map((each, index) => (
            <button
              key={index}
              type="button"
              role="tab"
              id={tabId(index)}
              aria-controls={`${ids}-panel`}
              aria-selected={index === chosen}
              tabIndex={index === chosen ? 0 : -1}
              data-sheet={index}
              onClick={() => setChosen(index)}
              onKeyDown={(event) => {
                const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (!step) return;
                event.preventDefault();
                const next = (index + step + workbook.sheets.length) % workbook.sheets.length;
                setChosen(next);
                (
                  event.currentTarget.parentElement?.querySelector(
                    `[data-sheet="${next}"]`,
                  ) as HTMLElement | null
                )?.focus();
              }}
            >
              {each.name}
            </button>
          ))}
        </div>
      )}
      {left && (
        <p className="reader-why artifact-cut" data-testid="xlsx-left">
          {left}
        </p>
      )}
      {workbook.totalSheets > workbook.sheets.length && (
        <p className="reader-why artifact-cut" data-testid="xlsx-sheets-cut">
          {XLSX_WORDS.sheetsCut(workbook.sheets.length, workbook.totalSheets)}
        </p>
      )}
      {cut && (
        <p className="reader-why artifact-cut" data-testid="artifact-cut">
          {cut}
        </p>
      )}
      <div
        className="xlsx-panel"
        {...(tabbed
          ? { role: "tabpanel", id: `${ids}-panel`, "aria-labelledby": tabId(chosen) }
          : {})}
      >
        {!sheet || !sheet.table.rows.length ? (
          <p className="reader-why" data-testid="xlsx-empty">
            {sheet && !sheet.empty
              ? sheet.unsaved.size
                ? XLSX_WORDS.unsavedPreview
                : XLSX_WORDS.blankPreview
              : sheet?.unsaved.size
                ? XLSX_WORDS.onlyUnsaved
                : sheet?.hiddenRows || sheet?.hiddenColumns
                  ? XLSX_WORDS.noVisibleValues
                  : XLSX_WORDS.empty}
          </p>
        ) : (
          <TableView
            key={chosen}
            table={sheet.table}
            name={tabbed ? `${name}, ${sheet.name}` : name}
            sheet={sheet.name}
            unsaved={sheet.unsaved}
            partial={sheet.table.totalRows > sheet.table.rows.length}
          />
        )}
      </div>
    </>
  );
}
