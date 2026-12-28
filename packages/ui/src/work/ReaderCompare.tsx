// "Compare with…" in the reader of a handed-over text file (#1370, F-638): the person chooses
// another file handed over in this task. Tables match by a chosen column, text line by line
// (`compare.ts`). Nothing is chosen for them and nothing calls one file the other's successor: the
// gateway gives each hand-over an id of its own, so two files with the same name may be two
// different files. Nothing is kept once the comparison closes, and a read answered after the
// person moved on is dropped.

import { useEffect, useRef, useState, type RefObject } from "react";
import type { ClawtrateBridge } from "@clawtrate/core";
import { exactDate, stampTime } from "../format.ts";
import { CheckIcon } from "../icons.tsx";
import { useWrapLines } from "./reader-find.ts";
import {
  comparisonOf,
  readArtifact,
  type ArtifactPhase,
  type ArtifactRequest,
} from "./ArtifactReader.tsx";
import {
  compareChoices,
  compareTexts,
  countWords,
  swapped,
  visibleText,
  type Comparison,
} from "./compare.ts";
import { comparisonTable } from "./table-compare.ts";
import { CompareTables } from "./CompareTables.tsx";
import type { Table } from "./table.ts";
import { CompareLines } from "./CompareLines.tsx";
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
  file: (name: string, sent: string | null) =>
    `${visibleText(name)}${sent === null ? "" : `, sent ${sent}`}`,
  open: "Open file",
  chosen: "Chosen file",
  legend: "Lines only in the first file are marked −, lines only in the second +.",
} as const;

/** One of the two files compared. */
type Side = { name: string; sentAt: number | null; text: string; source: "open" | "chosen" };
type Tables = { status: "tables"; first: Table; second: Table };

/** If even the seconds match, say which file was open and which was chosen for comparison. */
export function comparisonHeadings(first: Side, second: Side) {
  const label = (side: Side, format = stampTime) =>
    COMPARE_WORDS.file(side.name, side.sentAt === null ? null : format(side.sentAt));
  let minus = label(first);
  let plus = label(second);
  if (minus.normalize() === plus.normalize()) {
    minus = label(first, exactDate);
    plus = label(second, exactDate);
    if (minus.normalize() === plus.normalize()) {
      minus += ` · ${COMPARE_WORDS[first.source]}`;
      plus += ` · ${COMPARE_WORDS[second.source]}`;
    }
  }
  return [`− ${minus}`, `+ ${plus}`] as const;
}

const choiceFacts = ({ file, sentAt }: Handed, format = stampTime) =>
  [
    sentAt === null ? null : format(sentAt),
    file.sizeBytes === null ? null : formatSize(file.sizeBytes),
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * The words of each choice (#6555). Choices that would read the same show the second they were
 * sent; those the seconds don't tell apart also show their place among them, in the task's order.
 */
function choiceWords(others: readonly Handed[], labelOf: (choice: Handed) => string) {
  const words = new Map(
    others.map((each) => [each, { name: visibleText(labelOf(each)), facts: choiceFacts(each) }]),
  );
  const alike = () =>
    [
      ...Map.groupBy(others, (each) => {
        const { name, facts } = words.get(each)!;
        return `${name}\n${facts}`.normalize();
      }).values(),
    ].filter((group) => group.length > 1);
  for (const each of alike().flat()) words.get(each)!.facts = choiceFacts(each, exactDate);
  for (const group of alike())
    group.forEach((each, i) => (words.get(each)!.name += ` · ${i + 1} of ${group.length}`));
  return words;
}

type Stage =
  | { kind: "choose" }
  | { kind: "reading"; with: Handed }
  | { kind: "cannot"; with: Handed; words: string }
  | { kind: "shown"; first: Side; second: Side; result: Comparison | Tables };

export function ReaderCompare({
  bridge,
  request,
  content,
  others,
  rootRef,
  onClose,
}: {
  bridge: ClawtrateBridge;
  request: ArtifactRequest;
  content: Extract<ArtifactPhase, { status: "content" }>;
  /** The other files of the same kind handed over in this task. */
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

  const choose = (choice: Handed, label: string) => {
    generation.current += 1;
    const mine = generation.current;
    const table = content.table && comparisonTable(name, content);
    if (typeof table === "string") return setStage({ kind: "cannot", with: choice, words: table });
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
      const open: Side = {
        name:
          table && visibleText(name).normalize() === visibleText(other).normalize()
            ? `${name} · open file`
            : name,
        sentAt: request.sentAt,
        text: content.preview?.text ?? "",
        source: "open",
      };
      const chosen: Side = {
        name: label,
        sentAt: choice.sentAt,
        text: phase.preview?.text ?? "",
        source: "chosen",
      };
      // The file sent first is on the − side; Swap changes it.
      const openFirst =
        chosen.sentAt !== null && open.sentAt !== null && chosen.sentAt > open.sentAt;
      const [first, second] = openFirst ? [open, chosen] : [chosen, open];
      if (table) {
        const peer = comparisonTable(other, phase);
        if (typeof peer === "string")
          return setStage({ kind: "cannot", with: choice, words: peer });
        setStage({
          kind: "shown",
          first,
          second,
          result: {
            status: "tables",
            first: openFirst ? table : peer,
            second: openFirst ? peer : table,
          },
        });
        return;
      }
      if (comparisonOf(phase) !== "text" || phase.preview === null)
        return setStage({ kind: "cannot", with: choice, words: COMPARE_WORDS.notText(other) });
      setStage({
        kind: "shown",
        first,
        second,
        // Either file cut at the reader's bounds is too long to compare whole.
        result:
          phase.preview.cut || content.preview?.cut !== null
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
              now.result.status === "tables"
                ? { status: "tables", first: now.result.second, second: now.result.first }
                : swapped(now.result),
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
    const labels = new Map<Handed, string>();
    if (content.table) {
      const groups = Map.groupBy(others, ({ file }) => visibleText(file.name).normalize());
      for (const group of groups.values()) {
        if (group.length > 1)
          group.forEach((entry, i) =>
            labels.set(entry, `${entry.file.name} · ${i + 1} of ${group.length}`),
          );
      }
    }
    const labelOf = (choice: Handed) => labels.get(choice) ?? choice.file.name;
    const words = choiceWords(others, labelOf);
    const renderChoice = (choice: Handed) => (
      <Choice
        key={choice.file.artifactId}
        {...words.get(choice)!}
        onChoose={() => choose(choice, labelOf(choice))}
      />
    );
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
          {choices.named.map(renderChoice)}
          {choices.rest.length > 0 && (
            <li className="compare-group" aria-hidden="true">
              {COMPARE_WORDS.others}
            </li>
          )}
          {choices.rest.map(renderChoice)}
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
  const [minus, plus] = comparisonHeadings(first, second);
  return (
    <div
      className="reader-compare"
      ref={rootRef}
      tabIndex={-1}
      aria-label={`${visibleText(first.name)} and ${visibleText(second.name)}, compared`}
      data-result={result.status}
      data-testid="compare"
    >
      <div className="compare-sides">
        <p>{minus}</p>
        <p>{plus}</p>
      </div>
      {result.status === "tables" ? (
        <CompareTables first={result.first} second={result.second} bar={bar} />
      ) : result.status === "compared" ? (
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

function Choice({ name, facts, onChoose }: { name: string; facts: string; onChoose: () => void }) {
  return (
    <li>
      <button type="button" className="compare-choice" onClick={onChoose}>
        <span className="compare-choice-name">{name}</span>
        <span className="compare-choice-facts">{facts}</span>
      </button>
    </li>
  );
}
