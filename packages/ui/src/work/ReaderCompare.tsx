// "Compare with…" in the reader of a handed-over text file (#1370, F-638): the person chooses
// another text file handed over in this task, and the reader's body shows the two line by line
// (`compare.ts`). Nothing is chosen for them and nothing calls one file the other's successor: the
// gateway gives each hand-over an id of its own, so two files with the same name may be two
// different files. Nothing is kept once the comparison closes, and a read answered after the
// person moved on is dropped.

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ClawtrateBridge } from "@clawtrate/core";
import { stampTime } from "../format.ts";
import { CheckIcon } from "../icons.tsx";
import { useWrapLines } from "./reader-find.ts";
import { readArtifact, type ArtifactRequest } from "./ArtifactReader.tsx";
import {
  compareChoices,
  compareTexts,
  countWords,
  folded,
  foldWords,
  visibleText,
  type Comparison,
  type Part,
  type Row,
} from "./compare.ts";
import { formatSize } from "./files-format.ts";
import { steppedRequest, type Handed } from "./reader-steps.ts";

/** The words of the comparison a person reads: none says one file came from the other. */
export const COMPARE_WORDS = {
  action: "Compare with…",
  actionLabel: (name: string) => `Compare ${name} with another file`,
  choose: (name: string) => `Choose a file to compare with ${visibleText(name)}`,
  sameName: (name: string) => `Named ${visibleText(name)}`,
  others: "Other files",
  cancel: "Cancel",
  close: "Close comparison",
  swap: "Swap",
  wrap: "Wrap lines",
  reading: (name: string) => `Reading ${visibleText(name)}…`,
  same: "These two files are the same.",
  lineEnds: "These two files have the same lines; only how the last one ends differs.",
  marksCut: "Past the first changes, a changed line is marked whole, not word by word.",
  tooLong: "These files are too long to compare line by line.",
  tooDifferent: "These files are too different to compare line by line.",
  notText: (name: string) => `${visibleText(name)} isn't text, so it can't be compared.`,
  failed: (name: string) => `${visibleText(name)} couldn't be read.`,
  side: (sign: "−" | "+", name: string, sentAt: number | null) =>
    `${sign} ${visibleText(name)}${sentAt === null ? "" : `, sent ${stampTime(sentAt)}`}`,
  legend: "Lines only in the first file are marked −, lines only in the second +.",
} as const;

/** One of the two files compared. */
type Side = { name: string; sentAt: number | null; text: string };

type Stage =
  | { kind: "choose" }
  | { kind: "reading"; with: Handed }
  | { kind: "cannot"; with: Handed; words: string }
  | { kind: "shown"; first: Side; second: Side; result: Comparison };

export function ReaderCompare({
  bridge,
  request,
  text,
  others,
  rootRef,
  onClose,
}: {
  bridge: ClawtrateBridge;
  request: ArtifactRequest;
  /** The open file's text, within the reader's bounds; null when they cut it. */
  text: string | null;
  /** The other text files handed over in this task. */
  others: readonly Handed[];
  /** The comparison's own root, which Find searches while it shows. */
  rootRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const [stage, setStage] = useState<Stage>({ kind: "choose" });
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  const name = request.file.name;
  const open: Side = { name, sentAt: request.sentAt, text: text ?? "" };

  const choose = (choice: Handed) => {
    generation.current += 1;
    const mine = generation.current;
    setStage({ kind: "reading", with: choice });
    void readArtifact(
      bridge,
      steppedRequest(request, choice),
      () => mine === generation.current,
    ).then((phase) => {
      // Answered after the person moved on: dropped.
      if (mine !== generation.current || !phase) return;
      const other = choice.file.name;
      if (phase.status !== "content")
        return setStage({ kind: "cannot", with: choice, words: COMPARE_WORDS.failed(other) });
      if ((phase.body !== "markdown" && phase.body !== "code") || phase.preview === null)
        return setStage({ kind: "cannot", with: choice, words: COMPARE_WORDS.notText(other) });
      const chosen: Side = { name: other, sentAt: choice.sentAt, text: phase.preview.text };
      // The file sent first is on the − side; Swap changes it.
      const [first, second] =
        chosen.sentAt !== null && open.sentAt !== null && chosen.sentAt > open.sentAt
          ? [open, chosen]
          : [chosen, open];
      setStage({
        kind: "shown",
        first,
        second,
        // Either file cut at the reader's bounds is too long to compare whole.
        result:
          phase.preview.cut || text === null
            ? { status: "too-long" }
            : compareTexts(first.text, second.text),
      });
    });
  };

  const swap = () =>
    setStage((now) =>
      now.kind === "shown"
        ? {
            kind: "shown",
            first: now.second,
            second: now.first,
            result:
              now.result.status === "too-long"
                ? now.result
                : compareTexts(now.second.text, now.first.text),
          }
        : now,
    );

  // Focus starts at the first choice, then at the comparison once it shows.
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // The view stays where it is: the sticky head would cover what a focus scroll brings up.
    if (stage.kind === "choose")
      listRef.current?.querySelector("button")?.focus({ preventScroll: true });
    else if (stage.kind === "shown" || stage.kind === "cannot")
      rootRef.current?.focus({ preventScroll: true });
  }, [stage.kind, rootRef]);

  // Long lines wrap by default, so no changed line is ever cut; the choice is kept on this device.
  const [wrap, setWrap] = useWrapLines("compare");
  const bar = (
    <div className="compare-bar">
      {stage.kind === "shown" && stage.result.status === "compared" && (
        <button
          type="button"
          className="link-button reader-wrap"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
          data-testid="compare-wrap"
        >
          <span className="reader-wrap-box">{wrap && <CheckIcon />}</span>
          {COMPARE_WORDS.wrap}
        </button>
      )}
      {stage.kind === "shown" && stage.result.status !== "same" && (
        <button type="button" className="button" data-variant="quiet" onClick={swap}>
          {COMPARE_WORDS.swap}
        </button>
      )}
      <button type="button" className="button" onClick={onClose} data-testid="compare-close">
        {stage.kind === "choose" ? COMPARE_WORDS.cancel : COMPARE_WORDS.close}
      </button>
    </div>
  );

  if (stage.kind === "choose") {
    const choices = compareChoices(name, others);
    return (
      <div className="reader-compare" ref={rootRef} tabIndex={-1} data-testid="compare-choose">
        <p className="compare-title" id="compare-choose-title">
          {COMPARE_WORDS.choose(name)}
        </p>
        <ul className="compare-choices" ref={listRef} aria-labelledby="compare-choose-title">
          {choices.named.length > 0 && (
            <li className="compare-group" aria-hidden="true">
              {COMPARE_WORDS.sameName(name)}
            </li>
          )}
          {choices.named.map((choice, at) => (
            <Choice key={`n${at}`} choice={choice} onChoose={choose} />
          ))}
          {choices.rest.length > 0 && (
            <li className="compare-group" aria-hidden="true">
              {COMPARE_WORDS.others}
            </li>
          )}
          {choices.rest.map((choice, at) => (
            <Choice key={`r${at}`} choice={choice} onChoose={choose} />
          ))}
        </ul>
        {bar}
      </div>
    );
  }
  if (stage.kind === "reading")
    return (
      <div className="reader-compare" ref={rootRef} tabIndex={-1}>
        <p className="files-loading" role="status" aria-busy="true">
          {COMPARE_WORDS.reading(stage.with.file.name)}
        </p>
        {bar}
      </div>
    );
  if (stage.kind === "cannot")
    return (
      <div className="reader-compare" ref={rootRef} tabIndex={-1}>
        <p className="reader-why" role="status">
          {stage.words}
        </p>
        {bar}
      </div>
    );
  const { first, second, result } = stage;
  return (
    <div
      className="reader-compare"
      ref={rootRef}
      tabIndex={-1}
      aria-label={`${visibleText(first.name)} and ${visibleText(second.name)}, compared`}
      data-testid="compare"
    >
      <div className="compare-sides">
        <p>{COMPARE_WORDS.side("−", first.name, first.sentAt)}</p>
        <p>{COMPARE_WORDS.side("+", second.name, second.sentAt)}</p>
      </div>
      {result.status === "compared" ? (
        <>
          <p className="compare-count" role="status">
            {countWords(result.added, result.removed)}
            <span className="visually-hidden">. {COMPARE_WORDS.legend}</span>
          </p>
          {result.marksCut && (
            <p className="reader-why" data-testid="compare-marks-cut">
              {COMPARE_WORDS.marksCut}
            </p>
          )}
          {bar}
          <CompareLines rows={result.rows} wrap={wrap} />
        </>
      ) : (
        <>
          <p className="reader-why" role="status" data-testid="compare-sentence">
            {result.status === "same"
              ? COMPARE_WORDS.same
              : result.status === "line-ends"
                ? COMPARE_WORDS.lineEnds
                : result.status === "too-long"
                  ? COMPARE_WORDS.tooLong
                  : COMPARE_WORDS.tooDifferent}
          </p>
          {bar}
        </>
      )}
    </div>
  );
}

function Choice({ choice, onChoose }: { choice: Handed; onChoose: (choice: Handed) => void }) {
  const { file, sentAt } = choice;
  const facts = [
    sentAt === null ? null : stampTime(sentAt),
    file.sizeBytes === null ? null : formatSize(file.sizeBytes),
  ].filter(Boolean);
  return (
    <li>
      <button type="button" className="compare-choice" onClick={() => onChoose(choice)}>
        <span className="compare-choice-name">{visibleText(file.name)}</span>
        <span className="compare-choice-facts">{facts.join(" · ")}</span>
      </button>
    </li>
  );
}

/**
 * The lines drawn a step at a time: a comparison at its bounds holds about 3,300 of them, which
 * mounted at once is a task long enough to stall the page; each frame draws the next step, and
 * every line is drawn within a few frames, so Find finds in all of them.
 */
export const LINES_A_FRAME = 400;

/** The rows in a chunk the browser may leave undrawn while it is far from the view. */
export const CHUNK_ROWS = 100;

/** The rows shown, in chunks of `CHUNK_ROWS`. */
export const chunksOf = <T,>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK_ROWS) }, (_, at) =>
    items.slice(at * CHUNK_ROWS, (at + 1) * CHUNK_ROWS),
  );

/** The lines, each change marked by its sign and its words, the long unchanged stretches folded. */
export function CompareLines({ rows, wrap = true }: { rows: readonly Row[]; wrap?: boolean }) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  // Unwrapped, the comparison scrolls sideways as one; a fade at an edge says there is more there.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const box = scrollRef.current;
    if (!box) return;
    const left = !wrap && box.scrollLeft > 1;
    const right = !wrap && box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    setMore((now) => (now.left === left && now.right === right ? now : { left, right }));
  }, [wrap]);
  useLayoutEffect(measure);
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [measure]);
  const shown = useMemo(() => folded(rows), [rows]);
  const [drawn, setDrawn] = useState(LINES_A_FRAME);
  useEffect(() => {
    if (drawn >= shown.length) return;
    const frame = requestAnimationFrame(() => setDrawn((now) => now + LINES_A_FRAME));
    return () => cancelAnimationFrame(frame);
  }, [drawn, shown.length]);
  return (
    <div
      className="compare-scroll"
      data-more-left={more.left || undefined}
      data-more-right={more.right || undefined}
    >
      <div
        className="diff compare-lines"
        ref={scrollRef}
        onScroll={measure}
        data-wrap={wrap || undefined}
        data-testid="compare-lines"
      >
        <div className="compare-rows" role="list">
          {chunksOf(shown.slice(0, drawn)).map((chunk, index) => (
            // Only the chunks near the view are laid out and drawn (`content-visibility`): turning
            // Wrap lines on or off costs the rows near the view, not every row of the comparison.
            <div className="compare-chunk" role="none" key={index}>
              {chunk.map((item, offset) => {
                const at = index * CHUNK_ROWS + offset;
                return item.kind === "fold" ? (
                  opened.has(at) ? (
                    item.rows.map((row, line) => <Line key={`${at}-${line}`} row={row} />)
                  ) : (
                    <div role="listitem" key={at}>
                      <button
                        type="button"
                        className="diff-hunk compare-fold"
                        aria-expanded="false"
                        onClick={() => setOpened((now) => new Set(now).add(at))}
                      >
                        <span className="compare-fold-words">{foldWords(item.rows.length)}</span>
                      </button>
                    </div>
                  )
                ) : (
                  <Line key={at} row={item} />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * One row, drawn again only when its own row changes: turning Wrap lines on or off changes the
 * list's own attribute alone, never 2,400 rows' worth of rendering.
 */
const Line = memo(function Line({ row }: { row: Row }) {
  const sign = row.kind === "removed" ? "−" : row.kind === "added" ? "+" : " ";
  const number = row.kind === "added" ? row.right : row.left;
  const parts: Part[] | null = row.kind === "same" ? null : row.parts;
  const Mark = row.kind === "removed" ? "del" : "ins";
  return (
    <div
      className="diff-line"
      role="listitem"
      data-kind={row.kind === "removed" ? "del" : row.kind === "added" ? "add" : "same"}
    >
      <span className="ln" aria-hidden="true">
        {number}
      </span>
      <span className="sign" aria-hidden="true">
        {sign}
      </span>
      <span className="lc">
        {row.kind !== "same" && (
          <span className="visually-hidden">
            {row.kind === "removed" ? "Only in the first file: " : "Only in the second file: "}
          </span>
        )}
        {parts
          ? parts.map((part, at) =>
              part.changed ? (
                <Mark key={at}>{visibleText(part.text)}</Mark>
              ) : (
                <span key={at}>{visibleText(part.text)}</span>
              ),
            )
          : visibleText(row.text)}
      </span>
    </div>
  );
});
