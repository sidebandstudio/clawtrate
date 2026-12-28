import { useId, useMemo, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Select } from "../bots/parts.tsx";
import { countWords } from "./compare.ts";
import { compareTables, shownValue } from "./table-compare.ts";
import type { Table } from "./table.ts";

const PAGE = 25;

export function CompareTables({
  first,
  second,
  bar,
}: {
  first: Table;
  second: Table;
  bar: ReactNode;
}) {
  const id = useId();
  const [key, setKey] = useState("");
  const [start, setStart] = useState(0);
  const result = useMemo(() => compareTables(first, second, key), [first, second, key]);
  const changes = result && typeof result !== "string" ? result.changes : [];
  const page = (to: number, pressed: HTMLButtonElement) => {
    flushSync(() => setStart(to));
    // A disabled button drops keyboard focus: at either end, the other one takes it.
    if (pressed.disabled)
      pressed.parentElement
        ?.querySelector<HTMLButtonElement>("button:enabled")
        ?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="chart-controls">
        {(key || !result) && (
          <div className="chart-pick">
            <label htmlFor={id}>Match rows by</label>
            <Select
              label="Match rows by"
              labelShown={false}
              field={{ id, className: "chart-column" }}
              value={key}
              none="Choose a unique column"
              choices={first.rows[0]!.map((name) => ({ value: name, label: name }))}
              onChoose={(name) => {
                setKey(name);
                setStart(0);
              }}
            />
          </div>
        )}
        {bar}
      </div>
      {typeof result === "string" ? (
        <p className="reader-why" role="status">
          {result}
        </p>
      ) : (
        result && (
          <p className="compare-count" role="status">
            {changes.length
              ? `${countWords(result.added, result.removed)}, ${result.edited} edited`
              : "All rows match."}
          </p>
        )
      )}
      {changes.length > 0 && (
        <div className="artifact-table" key={`${start}:${key}`}>
          <table aria-label="Row changes">
            <thead>
              <tr>
                <th>
                  <div className="compare-key" title={key}>
                    {key}
                  </div>
                </th>
                <th>Change</th>
                {first.columns > 1 && <th>Values</th>}
              </tr>
            </thead>
            <tbody>
              {changes.slice(start, start + PAGE).map(({ key, before, after, fields }) => (
                <tr key={key}>
                  <td>
                    <bdi>{key}</bdi>
                  </td>
                  <td>
                    {before === null
                      ? `Added · row ${after}`
                      : after === null
                        ? `Removed · row ${before}`
                        : `Edited · row ${before} → ${after}`}
                  </td>
                  {first.columns > 1 && (
                    <td>
                      {fields.map((field) => (
                        <div key={field.name}>
                          <bdi>{field.name}</bdi>{" "}
                          {field.before !== undefined && <bdi>{shownValue(field.before)}</bdi>}
                          {field.before !== undefined && field.after !== undefined && " → "}
                          {field.after !== undefined && <bdi>{shownValue(field.after)}</bdi>}
                        </div>
                      ))}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {changes.length > PAGE && (
        <div className="table-tools">
          <button
            type="button"
            className="button"
            disabled={!start}
            onClick={(event) => page(start - PAGE, event.currentTarget)}
          >
            Previous
          </button>
          <span className="table-count" role="status">
            {start + 1}–{Math.min(start + PAGE, changes.length)} of {changes.length}
          </span>
          <button
            type="button"
            className="button"
            disabled={start + PAGE >= changes.length}
            onClick={(event) => page(start + PAGE, event.currentTarget)}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}
