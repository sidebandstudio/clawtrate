// A table file open in the reader (work-pane.md, section 13; #1370, F-631): the first row heads
// the columns and stays in view while the rest scroll. A heading sorts by its column, low to high,
// high to low, then the file's own order; "Filter rows" keeps the rows that hold the text typed.
// Both act on the rows the reader drew, in memory, and are gone when the item closes. Every cell
// is drawn as text.

import { useMemo, useRef, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, SearchIcon } from "../icons.tsx";
import type { Table } from "./table.ts";
import { filterRows, nextSort, NO_ROWS, rowCount, sortRows, type Sort } from "./table-order.ts";
import "./table-view.css";

export function TableView({
  table,
  name,
  partial = false,
}: {
  table: Table;
  name: string;
  /** The reader draws only the first rows of the file: the count says "shown". */
  partial?: boolean;
}) {
  const head = table.rows[0]!;
  const body = useMemo(() => table.rows.slice(1), [table]);
  const [sort, setSort] = useState<Sort>(null);
  const [query, setQuery] = useState("");
  const fieldRef = useRef<HTMLInputElement>(null);
  // Each row keeps its place in the file, which keys it.
  const shown = useMemo(() => {
    const place = new Map(body.map((cells, at) => [cells, at]));
    return sortRows(filterRows(body, query), sort, body).map((cells) => ({
      cells,
      at: place.get(cells)!,
    }));
  }, [body, query, sort]);

  const clear = () => {
    setQuery("");
    fieldRef.current?.focus();
  };

  return (
    <div className="table-reader">
      <div className="table-filter">
        <label className="table-filter-field">
          <SearchIcon />
          <input
            ref={fieldRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query) return;
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }}
            placeholder="Filter rows"
            aria-label="Filter rows"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <span className="table-count" role="status" aria-live="polite">
          {rowCount(shown.length, body.length, query !== "", partial)}
        </span>
      </div>
      <div className="artifact-table" data-testid="artifact-table">
        <table aria-label={name}>
          <thead>
            <tr>
              {head.map((cell, column) => {
                const way = sort?.column === column ? sort.direction : undefined;
                return (
                  <th key={column} scope="col" aria-sort={way}>
                    <button
                      type="button"
                      className="table-sort"
                      aria-label={cell.trim() ? undefined : `Column ${column + 1}`}
                      onClick={() => setSort((now) => nextSort(now, column))}
                    >
                      <span>{cell}</span>
                      {way === "ascending" ? (
                        <ArrowUpIcon />
                      ) : way === "descending" ? (
                        <ArrowDownIcon />
                      ) : null}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ cells, at }) => (
              <tr key={at}>
                {cells.map((cell, column) => (
                  <td key={column}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && (
          <p className="table-none" data-testid="table-none">
            {NO_ROWS}
            <button type="button" className="link-button" onClick={clear}>
              Clear filter
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
