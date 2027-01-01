// A table file open in the reader (work-pane.md, section 13; #1370, F-631, F-636): the first row
// heads the columns and stays in view while the rest scroll. A heading sorts by its column, low to
// high, high to low, then the file's own order; "Filter rows" keeps the rows that hold the text
// typed. The table is a grid with one tab stop: arrow keys move between cells, a press and a drag
// (or Shift with a press or an arrow) select a range, which copies as tab-separated text; "Copy
// table" copies the file as it is, CSV or TSV, or the rows shown as a Markdown table. Sort, filter and
// selection act on the rows the reader drew, in memory; sort and filter last while the file is open, through
// Source and back (#1504), and are gone when it closes. Every cell is drawn as text, and the
// clipboard is written only on a press or a key of the person's.

import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { CopyFace, useCopied } from "../copied.tsx";
import { HighlightClass, highlights } from "../Find.tsx";
import { htmlTable } from "../rich-copy.ts";
import { ArrowDownIcon, ArrowUpIcon, CopyIcon, SearchIcon } from "../icons.tsx";
import { Menu, type MenuEntry } from "../Menu.tsx";
import type { Table } from "./table.ts";
import type { KeptCells, ShownAs } from "./read-places.ts";
import {
  copyIsPart,
  inRange,
  markdownTable,
  rangeText,
  rangeWords,
  rectOf,
  TOO_MANY_CELLS,
  tooManyCells,
  type CellAt,
  type CellRange,
} from "./table-copy.ts";
import { filterRows, nextSort, NO_ROWS, rowCount, sortRows, type Sort } from "./table-order.ts";
import { columnKinds, firstChoice, shownText, type ChartChoice } from "./chart.ts";
import { TableChart } from "./TableChart.tsx";
import { AskCells, cellsQuote, KeptRange } from "./cells-quote.ts";
import { ASK_WORDS } from "./ask-about-this.tsx";
import { XLSX_WORDS } from "./xlsx/words.ts";
import "./table-view.css";

/** Said after the range's size when the reader shows only part of the file. */
export const PART_SHOWN_WORDS = "in the part shown";

/** The room kept under the table for a range's row ("3 rows, 2 columns", Copy cells). */
const RANGE_ROOM = 48;
/** The file's rows in the order the table shows them, each by its place in the file. */
export function shownOrder(body: string[][], query: string, sort: Sort): number[] {
  const place = new Map(body.map((cells, at) => [cells, at]));
  return sortRows(filterRows(body, query), sort, body).map((cells) => place.get(cells)!);
}

/**
 * The range kept for a table (#3864), where its cells are shown in `order` (the file's rows, each by
 * its place in the file): the same file rows and columns, wherever they stand now; none when either
 * end is no longer shown or no longer in the table.
 */
export function openingRange(
  kept: Pick<KeptCells, "anchor" | "focus"> | null,
  order: readonly number[],
  columns: number,
): CellRange | null {
  if (!kept) return null;
  const anchor = order.indexOf(kept.anchor.row);
  const focus = order.indexOf(kept.focus.row);
  if (anchor < 0 || focus < 0 || Math.max(kept.anchor.column, kept.focus.column) >= columns)
    return null;
  return {
    anchor: { row: anchor, column: kept.anchor.column },
    focus: { row: focus, column: kept.focus.column },
  };
}

/** A range shown in `order`, kept by the file's rows it covers (`KeptCells`). */
export function keptOf(
  range: CellRange,
  order: readonly number[],
  shownAs: ShownAs,
): KeptCells | null {
  const anchor = order[range.anchor.row];
  const focus = order[range.focus.row];
  if (anchor === undefined || focus === undefined) return null;
  return {
    ...shownAs,
    anchor: { row: anchor, column: range.anchor.column },
    focus: { row: focus, column: range.focus.column },
  };
}

/**
 * Where a table opens when an answer named its row `named` (#3880), as the question numbered its
 * rows, the heading row 1, in the file's order: that row selected whole, or, for the heading, the
 * table's top with nothing selected. Null when the row isn't among the `rows` drawn under the
 * heading: the table opens as it was left.
 */
export function namedOpening(
  named: number,
  rows: number,
  columns: number,
): { range: CellRange | null } | null {
  if (named === 1) return { range: null };
  const row = named - 2;
  if (row < 0 || row >= rows || columns === 0) return null;
  return { range: { anchor: { row, column: 0 }, focus: { row, column: columns - 1 } } };
}

/** The headings' words the table's edge cuts, by their name among the page's highlights. */
const CUT_WORDS = "clawtrate-table-cut";

/** A heading whose first letter is of a script read from right to left. */
const RIGHT_TO_LEFT = /^\P{L}*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;

/**
 * Leaves out each word of a heading that `box`'s left or right edge cuts (`table-view.css`), so a
 * heading there is never cut in the middle of a word (#1504). The words before it stay, and it
 * comes back once it is scrolled whole into view. A heading that fills the view keeps all its words.
 */
function markCutWords(box: HTMLElement) {
  const registry = highlights();
  if (!registry || !HighlightClass) return;
  const left = box.getBoundingClientRect().left + box.clientLeft;
  const right = left + box.clientWidth;
  const cut: Range[] = [];
  for (const heading of box.querySelectorAll(".table-sort")) {
    const at = heading.getBoundingClientRect();
    if (at.right <= left || at.left >= right || at.left < left === at.right > right) continue;
    const text = heading.querySelector("span")?.firstChild;
    if (!(text instanceof Text)) continue;
    // Past the right edge the words after the one it cuts wait too, also on a line of their own.
    // Read from right to left it is the first word that stands there: each is then judged alone.
    const alone = RIGHT_TO_LEFT.test(text.data);
    let over = false;
    for (const { index, 0: word } of text.data.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      const drawn = range.getBoundingClientRect();
      const past = drawn.right > right;
      over ||= past && !alone;
      if (over || past || drawn.left < left) cut.push(range);
    }
  }
  // Most of a scroll cuts the words it cut before.
  const was = [...(registry.get(CUT_WORDS) ?? [])];
  const same = (range: Range, at: number) =>
    range.startContainer === was[at]!.startContainer &&
    range.startOffset === was[at]!.startOffset &&
    range.endOffset === was[at]!.endOffset;
  if (was.length === cut.length && cut.every(same)) return;
  registry.set(CUT_WORDS, new HighlightClass(...cut));
}

/** The shortest the table's own scroll is made to fit the pane. */
const SHORTEST_TABLE = 200;

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

export function TableView({
  table,
  name,
  text = null,
  textKind = "CSV",
  partial = false,
  sheet = null,
  unsaved,
}: {
  table: Table;
  name: string;
  /** The sheet this table is, in a spreadsheet: a quote of its cells names it. */
  sheet?: string | null;
  /** The sheet's formulas with no saved result (`Sheet`): each cell says so, and copies as empty. */
  unsaved?: ReadonlySet<string>;
  /** The file's whole text, for "Copy as CSV": the file as it is. */
  text?: string | null;
  /** What that text is, as the copy names it (#1514). */
  textKind?: "CSV" | "TSV";
  /** The reader draws only the first rows of the file: the count says "shown". */
  partial?: boolean;
}) {
  const head = table.rows[0]!;
  const width = table.columns;
  const body = useMemo(() => table.rows.slice(1), [table]);
  // The cells kept when the file was last open (#3864), with the order and filter they were in;
  // opened at a row an answer named (#3880), that row in the file's order instead.
  const kept = useContext(KeptRange);
  const [askedAt] = useState(() => kept?.at?.(sheet) ?? null);
  const [named] = useState(() =>
    askedAt === null ? null : namedOpening(askedAt, body.length, width),
  );
  const [restored] = useState(() => (named ? null : (kept?.kept(sheet) ?? null)));
  // Drawn again while the file is open, in the order and with the filter it was left with (#1504).
  const [opensAs] = useState(() => (named ? null : (kept?.shownAs(sheet) ?? restored)));
  const [sort, setSort] = useState<Sort>(() => opensAs?.sort ?? null);
  // The table, or the chart drawn from the rows it shows (F-640): the choice is kept while the
  // file is open, each column's kind read from all the rows, so a filter never changes what
  // a column may be.
  const [seen, setSeen] = useState<"table" | "chart">("table");
  const kinds = useMemo(() => columnKinds(body, width), [body, width]);
  const [choice, setChoice] = useState<ChartChoice | null>(() => firstChoice(kinds));
  const tableTabRef = useRef<HTMLButtonElement>(null);
  // Escape in the chart with nothing to clear: back to the table, focus on its tab.
  const leaveChart = () => {
    setSeen("table");
    queueMicrotask(() => tableTabRef.current?.focus());
  };
  const [query, setQuery] = useState(() => opensAs?.query ?? "");
  /** The cell that holds the table's one tab stop; row -1 is the heading's. */
  const [active, setActive] = useState<CellAt>({ row: -1, column: 0 });
  // The same file rows and columns selected again, wherever they are shown now.
  const [range, setRange] = useState<CellRange | null>(() =>
    named
      ? named.range
      : openingRange(
          restored,
          shownOrder(body, opensAs?.query ?? "", opensAs?.sort ?? null),
          width,
        ),
  );
  /** The latest thing said about the selection or a copy, politely. */
  const [said, setSaid] = useState("");
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  /** The sides the table can still be scrolled toward: each has a fade, so a cut column reads as more. */
  const [more, setMore] = useState({ left: false, right: false });
  const dragging = useRef(false);
  /** An Escape press that cleared the range: while it is held, its repeats are the table's too. */
  const escaping = useRef(false);
  // Each row keeps its place in the file, which keys it.
  const order = useMemo(() => shownOrder(body, query, sort), [body, query, sort]);
  const shown = useMemo(() => {
    return order.map((at) => ({ cells: body[at]!, at }));
  }, [body, query, sort]);
  const shownRows = useMemo(() => shown.map(({ cells }) => cells), [shown]);
  // The tab stop stays on a row that is still shown.
  const here: CellAt = {
    row: Math.min(active.row, shown.length - 1),
    column: Math.min(active.column, width - 1),
  };
  // A copy is of part of the file when the reader drew only some of its rows or of its columns.
  const cut = copyIsPart(table, partial);
  const sizeWords = range && `${rangeWords(range)}${cut ? ` ${PART_SHOWN_WORDS}` : ""}`;

  /** A new order or filter moves every row: the range goes with them. */
  const reorder = () => setRange(null);

  const clear = () => {
    setQuery("");
    reorder();
    fieldRef.current?.focus();
  };

  // A press outside the table and its "Copy cells", in the file's body, ends the range; a drag ends
  // wherever it is let go. A press in the conversation beside it, its message field among them,
  // keeps the range while a message is written about it, and so does a press on a workbook's sheet
  // tab: each sheet keeps its own range until it is changed on that sheet.
  useEffect(() => {
    if (range === null) return;
    const press = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      const body = gridRef.current?.closest(".reader-body") ?? gridRef.current;
      const sheetTab = target instanceof Element && target.closest("[data-sheet]") !== null;
      if (!gridRef.current?.contains(target) && body?.contains(target) && !sheetTab) setRange(null);
    };
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, [range]);
  const measure = () => {
    const box = scrollRef.current;
    if (!box) return;
    const left = box.scrollLeft > 1;
    const right = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    setMore((now) => (now.left === left && now.right === right ? now : { left, right }));
    markCutWords(box);
  };
  // The table's own scroll ends inside the pane, with room under it for the range's row while
  // there is one: the row never stands over a cell.
  const hasRange = range !== null;
  useLayoutEffect(() => {
    const box = scrollRef.current;
    const pane = box?.closest<HTMLElement>(".work-sections");
    if (!box || !pane || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const view = pane.getBoundingClientRect();
      const foot = parseFloat(getComputedStyle(pane).paddingBottom) || 0;
      const above = box.getBoundingClientRect().top - view.top + pane.scrollTop;
      const room = view.height - foot - above - (hasRange ? RANGE_ROOM : 0);
      box.style.maxHeight = `${Math.max(SHORTEST_TABLE, Math.floor(room))}px`;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(pane);
    return () => watch.disconnect();
  }, [hasRange]);
  // The pane's width, a filter and a sort all change what is out of view sideways.
  useLayoutEffect(measure, [shown]);
  // Before another sheet's table, drawn in this one's place, marks its own.
  useLayoutEffect(() => () => highlights()?.delete(CUT_WORDS), []);
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    if (box.firstElementChild) watch.observe(box.firstElementChild);
    return () => watch.disconnect();
  }, []);

  const rangeRef = useRef(range);
  useEffect(() => {
    rangeRef.current = range;
  }, [range]);
  useEffect(() => {
    const up = () => {
      if (!dragging.current) return;
      dragging.current = false;
      if (rangeRef.current) setSaid(`${rangeWords(rangeRef.current)} selected`);
    };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);

  const elementAt = ({ row, column }: CellAt) =>
    gridRef.current?.querySelector<HTMLElement>(
      row < 0 ? `[data-head="${column}"]` : `[data-cell="${row}:${column}"]`,
    ) ?? null;
  const moveTo = (cell: CellAt) => {
    setActive(cell);
    const element = elementAt(cell);
    element?.focus({ preventScroll: true });
    // Scrolled into view clear of the fades and the heading (the table's scroll padding).
    element?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  // The range's bar is held at the foot of the view while the table goes on below it (its CSS):
  // when it stands over the range's last row, that row is brought up clear of it, by the table's
  // own scroll first and then the pane's, each only as far as the row stays below the headings.
  // A last row out of the table's sight is left there. When the bar has just come, the table gave
  // it `RANGE_ROOM` at its foot a moment before (above): a row that was in sight then still is.
  const hadRange = useRef(false);
  useLayoutEffect(() => {
    const came = !hadRange.current;
    hadRange.current = range !== null;
    const bar = barRef.current;
    const box = scrollRef.current;
    if (!range || !bar || !box) return;
    const last = box.querySelector<HTMLElement>(
      `[data-cell="${rectOf(range).bottom}:${range.focus.column}"]`,
    );
    const sight = box.getBoundingClientRect().bottom + (came ? RANGE_ROOM : 0);
    if (!last || last.getBoundingClientRect().top >= sight) return;
    const under = () => last.getBoundingClientRect().bottom + 8 - bar.getBoundingClientRect().top;
    if (under() <= 0) return;
    // The headings stay at the table's top as it scrolls: the row goes no higher than under them.
    const heading = box.querySelector("thead")?.getBoundingClientRect();
    const roomInBox = last.getBoundingClientRect().top - (heading?.bottom ?? 0);
    box.scrollTop += Math.max(0, Math.min(under(), roomInBox));
    for (let pane = bar.parentElement; pane && under() > 0; pane = pane.parentElement) {
      if (!/auto|scroll/.test(getComputedStyle(pane).overflowY)) continue;
      // The bar may stand somewhere else once the pane has moved (held, or back in its place):
      // measured again until the row is clear or the pane goes no further.
      for (let step = 0; step < 3 && under() > 0; step += 1) {
        const room =
          last.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          (heading?.height ?? 0);
        const before = pane.scrollTop;
        pane.scrollTop += Math.max(0, Math.min(under(), room));
        if (pane.scrollTop === before) break;
      }
    }
  }, [range]);
  // The selection is kept with the file's place as it changes, so expanding the viewer, closing it
  // and opening the file again finds the same cells selected.
  // Kept by the file's rows it covers, never by where they are shown, with the order and filter.
  // Opened at the heading, the cells kept from before stay kept until a range is made here.
  const keep = kept?.keep;
  const atHeading = useRef(named !== null && named.range === null);
  useEffect(() => {
    if (atHeading.current && range === null) return;
    atHeading.current = false;
    keep?.(sheet, range ? keptOf(range, order, { sort, query }) : null);
  }, [keep, range, order, sheet, sort, query]);
  const showAs = kept?.showAs;
  useEffect(() => showAs?.(sheet, { sort, query }), [showAs, sheet, sort, query]);
  // The row named is opened at once: a table drawn again opens as it was left.
  const took = kept?.took;
  useEffect(() => {
    if (askedAt !== null) took?.();
  }, [askedAt, took]);
  // A range the file opened with is brought into sight; the tab stop stays where it starts, unless
  // the file was opened at a row an answer named: then the tab stop is on it, the heading's too.
  const opened = useRef(range);
  useLayoutEffect(() => {
    const at = opened.current;
    opened.current = null;
    if (named?.range === null) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      elementAt({ row: -1, column: 0 })?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    if (!at) return;
    const { top, left } = rectOf(at);
    if (named) {
      setActive({ row: top, column: left });
      setSaid(`${rangeWords(at)} selected`);
    }
    elementAt({ row: top, column: left })?.scrollIntoView({ block: "center", inline: "nearest" });
    // Only once, as the table is first drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const select = (next: CellRange | null) => {
    setRange(next);
    setSaid(next ? `${rangeWords(next)} selected` : "");
  };

  // Each Copy shows its own check: the table's, after a choice from its menu, and the range's.
  const tableCopy = useCopied();
  const cellsCopy = useCopied();
  const write = async (
    via: ReturnType<typeof useCopied>,
    copied: string,
    done: string,
    html?: string | null,
  ) => {
    const result = await via.copy(copied, html);
    setSaid(result === "copied" ? done : "Couldn't copy.");
  };
  const copyRange = () => {
    if (!range) return;
    const { top, bottom, left, right } = rectOf(range);
    if (tooManyCells(bottom - top + 1, right - left + 1)) return setSaid(TOO_MANY_CELLS);
    // Beside the tab-separated text, the same cells as a table, so they paste as one.
    void write(
      cellsCopy,
      rangeText(shownRows, range),
      `Copied ${rangeWords(range)}`,
      htmlTable(
        null,
        shownRows
          .slice(top, bottom + 1)
          .map((row) => Array.from({ length: right - left + 1 }, (_, at) => row[left + at] ?? "")),
      ),
    );
  };
  // "Ask about this" (#1370): the selected cells as a passage above the message field, where the
  // reader offers it.
  const askCells = useContext(AskCells);
  // At the bound, the sentence that says so, for the range it was said for: any other range,
  // however it was made, drops it.
  const [askNote, setAskNote] = useState<{ range: CellRange; words: string } | null>(null);
  /**
   * Whether the range made a passage to quote: blank cells under blank headings make none. Quoted,
   * the cells stay selected beside the message about them (#3864), and each quote adds a passage,
   * the same cells again included.
   */
  const askRange = () => {
    if (!range || !askCells) return false;
    const quote = cellsQuote({
      title: askCells.title,
      sheet,
      head,
      rows: shownRows,
      range,
      filtered: query !== "",
      sorted: sort !== null,
    });
    if (!quote) return false;
    const result = askCells.ask(quote);
    if (result === "full") setAskNote({ range, words: ASK_WORDS.full });
    return true;
  };
  const copyMarkdown = () => {
    if (tooManyCells(shownRows.length + 1, width)) return setSaid(TOO_MANY_CELLS);
    void write(
      tableCopy,
      markdownTable(head, shownRows),
      "Copied as Markdown table",
      htmlTable(head, shownRows),
    );
  };
  const copyFile = () => {
    if (text !== null) void write(tableCopy, text, `Copied as ${textKind}`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const command = isMac() ? event.metaKey : event.ctrlKey;
    const key = event.key;
    if (command && !event.altKey && !event.shiftKey && key.toLowerCase() === "a") {
      event.preventDefault();
      if (shown.length > 0)
        select({
          anchor: { row: 0, column: 0 },
          focus: { row: shown.length - 1, column: width - 1 },
        });
      return;
    }
    if (command && !event.altKey && !event.shiftKey && key.toLowerCase() === "l") {
      // Here it quotes the cells, before the window's ⌘L would paste a text selection. A range
      // with nothing to quote leaves the key to the reader (`ask-about-this.tsx`).
      if (askRange()) event.preventDefault();
      return;
    }
    if (command && !event.altKey && !event.shiftKey && key.toLowerCase() === "c") {
      if (!range) return;
      event.preventDefault();
      copyRange();
      return;
    }
    if (key === "Escape") {
      // A held Escape that cleared the range repeats on the cell: those repeats go no further
      // (no Back, no window given back) until it is let go and pressed again.
      if (event.repeat && escaping.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      escaping.current = false;
      if (!range) return;
      event.preventDefault();
      event.stopPropagation();
      escaping.current = true;
      select(null);
      return;
    }
    const step: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const lowest = event.shiftKey ? 0 : -1;
    const last = shown.length - 1;
    const clamp = (row: number, column: number): CellAt => ({
      row: Math.max(lowest, Math.min(last, row)),
      column: Math.max(0, Math.min(width - 1, column)),
    });
    let next: CellAt | null = null;
    if (key in step && !command && !event.altKey) {
      const [down, across] = step[key]!;
      // Shift extends from the cell the range started at; the heading is not a cell to select.
      const from = event.shiftKey && range ? range.focus : here;
      next = clamp(from.row + down, from.column + across);
    } else if ((key === "Home" || key === "End") && !command && !event.altKey) {
      next = clamp(here.row, key === "Home" ? 0 : width - 1);
    }
    if (next === null) return;
    event.preventDefault();
    if (event.shiftKey) {
      if (next.row < 0 || last < 0) return;
      const anchor = range?.anchor ?? (here.row >= 0 ? here : next);
      select({ anchor, focus: next });
    } else if (range) {
      select(null);
    }
    moveTo(next);
  };

  const cellOf = (target: EventTarget): CellAt | null => {
    const cell = (target as HTMLElement).closest?.("[data-cell]");
    if (!cell) return null;
    const [row, column] = cell.getAttribute("data-cell")!.split(":").map(Number);
    return { row: row!, column: column! };
  };
  const onPointerDown = (event: PointerEvent<HTMLTableSectionElement>) => {
    // A touch scrolls the table; selecting by touch is not offered.
    if (event.button !== 0 || event.pointerType === "touch") return;
    const cell = cellOf(event.target);
    if (!cell) return;
    // No text selection starts: the range is the selection.
    event.preventDefault();
    const anchor = event.shiftKey ? (range?.anchor ?? (here.row >= 0 ? here : cell)) : cell;
    setRange({ anchor, focus: cell });
    dragging.current = true;
    moveTo(cell);
    if (event.shiftKey) setSaid(`${rangeWords({ anchor, focus: cell })} selected`);
  };
  const onPointerOver = (event: PointerEvent<HTMLTableSectionElement>) => {
    if (!dragging.current || (event.buttons & 1) === 0) return;
    const cell = cellOf(event.target);
    if (!cell) return;
    setRange((now) =>
      now && (now.focus.row !== cell.row || now.focus.column !== cell.column)
        ? { anchor: now.anchor, focus: cell }
        : now,
    );
  };

  const reordered = cut || query !== "" || sort !== null;
  /** A choice closes the menu, focus back on Copy table, and then copies. */
  const chosen = (copy: () => void) => () => {
    menu?.focus();
    setMenu(null);
    copy();
  };
  // Of a table that shows other than the whole file in its order, each says what it copies.
  const copyEntries: MenuEntry[] = [
    ...(text !== null
      ? [
          {
            kind: "item" as const,
            label: `Copy as ${textKind}`,
            ...(reordered ? { note: "The file as it is" } : {}),
            onSelect: chosen(copyFile),
          },
        ]
      : []),
    {
      kind: "item",
      label: "Copy as Markdown table",
      ...(reordered ? { note: "The rows shown" } : {}),
      onSelect: chosen(copyMarkdown),
    },
  ];
  return (
    <div className="table-reader">
      <div className="table-filter">
        <label className="table-filter-field" data-keeps-words="">
          <SearchIcon />
          <input
            ref={fieldRef}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              reorder();
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query) return;
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
              reorder();
            }}
            placeholder="Filter rows"
            aria-label="Filter rows"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        {/* What is seen and what is copied, together: wrapped, they take a row of their own. */}
        <div className="table-tools">
          <div className="seg table-seen" role="tablist" aria-label="See as">
            {(["table", "chart"] as const).map((each) => (
              <button
                key={each}
                ref={each === "table" ? tableTabRef : undefined}
                type="button"
                role="tab"
                aria-selected={seen === each}
                onClick={() => setSeen(each)}
                data-testid={`table-seen-${each}`}
              >
                {each === "table" ? "Table" : "Chart"}
              </button>
            ))}
          </div>
          <span className="table-count" role="status" aria-live="polite">
            {rowCount(shown.length, body.length, query !== "", partial)}
          </span>
          <div className="table-copy">
            {/* Named by its words, so it is never taken for the reader's Copy of the file's text. */}
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              onClick={(event) => {
                const from = event.currentTarget;
                setMenu((now) => (now ? null : from));
              }}
            >
              <CopyFace copied={tableCopy.copied}>
                <CopyIcon />
              </CopyFace>
              Copy table
            </button>
            {menu && (
              <Menu
                label="Copy table"
                className="table-copy-menu"
                trigger={menu}
                entries={copyEntries}
                onClose={(refocus) => {
                  if (refocus) menu.focus();
                  setMenu(null);
                }}
              />
            )}
          </div>
        </div>
      </div>
      {seen === "chart" && (
        <TableChart
          head={head}
          rows={shownRows}
          all={body}
          kinds={kinds}
          choice={choice}
          onChoice={setChoice}
          name={name}
          onLeave={leaveChart}
        />
      )}
      <div className="table-area" ref={gridRef} hidden={seen === "chart"}>
        <div
          className="table-grid"
          data-more-left={more.left || undefined}
          data-more-right={more.right || undefined}
        >
          <div
            className="artifact-table"
            data-testid="artifact-table"
            ref={scrollRef}
            onScroll={measure}
          >
            <table
              role="grid"
              aria-multiselectable="true"
              aria-label={name}
              onKeyDown={onKeyDown}
              onKeyUp={(event) => {
                if (event.key === "Escape") escaping.current = false;
              }}
              data-selecting={range !== null || undefined}
            >
              <thead>
                <tr>
                  {head.map((cell, column) => {
                    const way = sort?.column === column ? sort.direction : undefined;
                    const noResult = unsaved?.has(`0:${column}`);
                    return (
                      <th key={column} scope="col" aria-sort={way}>
                        <button
                          type="button"
                          className="table-sort"
                          data-head={column}
                          tabIndex={here.row < 0 && here.column === column ? 0 : -1}
                          aria-label={
                            noResult
                              ? XLSX_WORDS.unsavedHeading(column + 1)
                              : cell.trim()
                                ? undefined
                                : `Column ${column + 1}`
                          }
                          onFocus={() => setActive({ row: -1, column })}
                          onClick={() => {
                            setSort((now) => nextSort(now, column));
                            reorder();
                          }}
                        >
                          <span className={noResult ? "table-unsaved" : undefined}>
                            {noResult ? XLSX_WORDS.unsaved : shownText(cell)}
                          </span>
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
              <tbody onPointerDown={onPointerDown} onPointerOver={onPointerOver}>
                {shown.map(({ cells, at }, row) => (
                  <tr key={at}>
                    {cells.map((cell, column) => {
                      const selected = inRange(range, row, column);
                      // By its row in the file, under the heading: a sort or a filter moves the row.
                      const noResult = unsaved?.has(`${at + 1}:${column}`);
                      return (
                        <td
                          key={column}
                          role="gridcell"
                          data-cell={`${row}:${column}`}
                          aria-selected={selected}
                          aria-label={noResult ? XLSX_WORDS.unsavedCell : undefined}
                          tabIndex={here.row === row && here.column === column ? 0 : -1}
                          onFocus={() => setActive({ row, column })}
                        >
                          {noResult ? (
                            <span className="table-unsaved" aria-hidden="true">
                              {XLSX_WORDS.unsaved}
                            </span>
                          ) : (
                            shownText(cell)
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length === 0 && query !== "" && (
              <p className="table-none" data-testid="table-none">
                {NO_ROWS}
                <button type="button" className="button" data-size="sm" onClick={clear}>
                  Clear filter
                </button>
              </p>
            )}
          </div>
        </div>
        {range && (
          <div className="table-selection" data-testid="table-selection" ref={barRef}>
            <span>{sizeWords}</span>
            <button
              type="button"
              className="button"
              onClick={copyRange}
              onKeyDown={(event) => {
                // Escape here ends the range, as in the table, with focus back on the active cell;
                // the reader's own Escape waits for the next press.
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                escaping.current = true;
                select(null);
                moveTo(here);
              }}
            >
              <CopyFace copied={cellsCopy.copied}>Copy cells</CopyFace>
            </button>
            {askCells && (
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-testid="ask-about-cells"
                title={ASK_WORDS.title()}
                onClick={askRange}
              >
                {ASK_WORDS.action}
              </button>
            )}
            {askNote?.range === range && (
              // Said aloud by the reader's own action; here it stays in sight.
              <span data-testid="ask-cells-note">{askNote.words}</span>
            )}
          </div>
        )}
      </div>
      <span className="visually-hidden" role="status" aria-live="polite">
        {said}
      </span>
    </div>
  );
}
