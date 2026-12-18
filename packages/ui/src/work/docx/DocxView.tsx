// A Word document's tree (docx.ts), drawn by the app's own elements (F-650) as its pages: one white
// sheet for each page the file breaks to, in its page's size and margins, scaled to the pane's
// width, each paragraph set as the file sets it, in a local serif, sans or mono family. Inside
// `.md` in `.reader-preview`, so Find, the outline and the place a file reopens at work on it as
// they do on a report. Each sheet draws its section's header in its top margin and its footer in
// its bottom margin, at the distances the file gives, in the same kinds as the body; a page number
// or count of pages in them is the sheet's own and the count of sheets where the file breaks to more
// than one sheet; a heading in them is drawn as a paragraph, so the outline lists the body's
// headings alone. Every kind is a React
// element of its own and every string is text; nothing from the file is markup, an attribute or an
// address, except a link's address that `safeHref` let through, which opens as a Markdown link
// does. What the file sets is drawn only as numbers the reader bounded and choices it named.
//
// The scale is layout, not a transform: every length is points times `--docx-pt`, the pane's width
// over the file's widest page, one scale for every sheet, so type is the same size on each and a
// narrower sheet sits centred. Text stays selectable and Find's marks, focus rings and scrolling
// land where the text is, at any width and as the pane is resized.

import {
  createContext,
  Fragment,
  useContext,
  useId,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { OpenablePicture } from "../../PictureViewer.tsx";
import { CloseIcon } from "../../icons.tsx";
import { bytesAddress } from "../artifact.ts";
import type { Comment } from "./comments.ts";
import type {
  Block,
  Border,
  DocxDocument,
  Inline,
  ListBlock,
  Look,
  Marks,
  PageLayout,
  SectionFrames,
  Split,
} from "./docx.ts";
import { DOCX_WORDS } from "./words.ts";
import "./docx.css";

/** `n` points on the sheet, at its scale. */
const pt = (n: number) => `calc(${Math.round(n * 100) / 100} * var(--docx-pt))`;

/** A single line's height as a multiple of the size: about Word's for its usual faces. */
const SINGLE = 1.15;

/**
 * A paragraph's look as its style; nothing where the file sets nothing. A part a page splits off
 * keeps what belongs to the paragraph's ends to the end it has: the space before and the first
 * line's indent to its first part, the space after to its last, and a justified line to the end
 * of a part that runs on.
 */
function lookStyle(
  { look, continues, continued }: Split,
  indents = true,
): CSSProperties | undefined {
  if (!look) return undefined;
  const style: CSSProperties = {};
  if (look.align) style.textAlign = look.align;
  if (look.size !== undefined) style.fontSize = pt(look.size);
  if (look.line) {
    const { rule, value } = look.line;
    style.lineHeight =
      rule === "multiple"
        ? Math.round(value * SINGLE * 1000) / 1000
        : rule === "exact"
          ? pt(value)
          : `max(${SINGLE}em, ${pt(value)})`;
  }
  // Word adds the space after one paragraph to the space before the next: padding, not margins.
  if (look.before && !continued) style.paddingBlockStart = pt(look.before);
  if (look.after && !continues) style.paddingBlockEnd = pt(look.after);
  if (look.align === "justify" && continues) style.textAlignLast = "justify";
  if (indents) {
    if (look.start) style.marginInlineStart = pt(look.start);
    if (look.end) style.marginInlineEnd = pt(look.end);
    if (look.first && !continued) style.textIndent = pt(look.first);
  }
  return style;
}

const familyClass = (family: Look["family"]) => (family ? `docx-${family}` : undefined);

function marked(text: string, marks: Marks): ReactNode {
  let out: ReactNode = text;
  if (marks.size !== undefined || marks.family)
    out = (
      <span
        className={familyClass(marks.family)}
        style={marks.size !== undefined ? { fontSize: pt(marks.size) } : undefined}
      >
        {out}
      </span>
    );
  if (marks.sup) out = <sup>{out}</sup>;
  if (marks.sub) out = <sub>{out}</sub>;
  if (marks.strike) out = <s>{out}</s>;
  if (marks.underline) out = <u>{out}</u>;
  if (marks.italic) out = <em>{out}</em>;
  if (marks.bold) out = <strong>{out}</strong>;
  if (marks.highlight) out = <mark>{out}</mark>;
  return out;
}

type TextProps = { content: Inline[]; pictures: Array<string | null> };
type Selection = {
  current: Comment | null;
  toggle: (comment: Comment, marker: HTMLButtonElement) => void;
  id: string;
};

function reveal(element: HTMLElement | null) {
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/**
 * The number of the sheet a header or footer is drawn on and the count of sheets, where the sheets
 * are known: null where the file breaks to no page, so one sheet holds it all, and its page fields
 * show what it stored.
 */
const SheetNumber = createContext<{ page: number; pages: number } | null>(null);

function Inlines({ content, pictures, selection }: TextProps & { selection: Selection }) {
  const sheet = useContext(SheetNumber);
  return content.map((each, index) => {
    switch (each.kind) {
      case "text":
        return <Fragment key={index}>{marked(each.text, each.marks)}</Fragment>;
      case "page-field":
        return (
          <Fragment key={index}>
            {marked(sheet === null ? each.text : String(sheet[each.field]), each.marks)}
          </Fragment>
        );
      case "break":
        return <br key={index} />;
      case "comment": {
        const comment = each.comment;
        if (!comment) return null;
        const selected = comment === selection.current;
        const name = `Comment ${comment.number}` + (comment.author ? " by " + comment.author : "");
        return (
          <button
            type="button"
            className="docx-comment-ref"
            key={index}
            title={name}
            aria-label={name}
            aria-expanded={selected}
            aria-controls={selected ? selection.id : undefined}
            data-number={comment.number}
            onClick={(event) => selection.toggle(comment, event.currentTarget)}
          />
        );
      }
      case "note":
        return (
          <sup key={index} className="docx-note-ref">
            {each.number}
          </sup>
        );
      case "link":
        return each.href ? (
          <a key={index} href={each.href} target="_blank" rel="noreferrer noopener">
            <Inlines content={each.content} pictures={pictures} selection={selection} />
          </a>
        ) : (
          <Inlines key={index} content={each.content} pictures={pictures} selection={selection} />
        );
      case "picture": {
        const url = pictures[each.picture];
        if (!url) return null;
        return (
          <span
            key={index}
            className="docx-picture"
            style={each.width ? { width: pt(each.width * 0.75) } : undefined}
          >
            <OpenablePicture url={url} alt={each.alt || DOCX_WORDS.picture} />
          </span>
        );
      }
    }
  });
}

/** The note follows the paragraph. It never becomes part of a heading or link. */
function Passage({
  tag: Tag,
  className,
  content,
  pictures,
  split = {},
}: TextProps & {
  tag: "p" | "span" | (typeof HEADINGS)[number];
  className?: string | undefined;
  split?: Split;
}) {
  const [opened, setOpened] = useState<{
    content: Inline[];
    comment: Comment;
    marker: HTMLButtonElement;
  } | null>(null);
  const current = opened?.content === content ? opened.comment : null;
  const close = () => {
    setOpened(null);
    if (opened) {
      opened.marker.focus({ preventScroll: true });
      reveal(opened.marker);
    }
  };
  const toggle = (comment: Comment, marker: HTMLButtonElement) => {
    if (comment === current) close();
    else setOpened({ content, comment, marker });
  };
  const id = useId();
  return (
    <>
      <Tag
        className={
          [className, familyClass(split.look?.family)].filter(Boolean).join(" ") || undefined
        }
        style={lookStyle(split, Tag !== "span")}
        // Find reads the two parts of a split paragraph as one (`reader-find.ts`).
        data-continues={split.continues ? "" : undefined}
        data-continued={split.continued ? "" : undefined}
      >
        <Inlines content={content} pictures={pictures} selection={{ current, toggle, id }} />
      </Tag>
      {current && (
        <aside
          key={current.number}
          ref={reveal}
          className="docx-comment"
          role="note"
          id={id}
          aria-label={`Comment ${current.number}`}
        >
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label={`Close comment ${current.number}`}
            onClick={close}
          >
            <CloseIcon aria-hidden="true" />
          </button>
          <strong>
            {`Comment ${current.number}`}
            {current.author && (
              <>
                {" "}
                · <bdi>{current.author}</bdi>
              </>
            )}
          </strong>
          <p>{current.text}</p>
        </aside>
      )}
    </>
  );
}

/**
 * A list. Where every item has its indent (`ListIndent`) and the list sits at a known place, `base`
 * points from the margin, each item's number is drawn where its indent puts it and its text after
 * the number's hanging room; otherwise each level is a quarter inch further in, as before.
 */
function List({
  list,
  pictures,
  base = 0,
}: {
  list: ListBlock;
  pictures: Array<string | null>;
  base?: number | null;
}) {
  const Tag = list.ordered ? "ol" : "ul";
  const placed = base !== null && list.items.length > 0 && list.items.every((item) => item.indent);
  return (
    <Tag className="docx-list" style={placed ? { paddingLeft: 0 } : undefined}>
      {list.items.map((item, index) => {
        const indent = placed ? item.indent! : null;
        // Where its number starts, from the margin.
        const at = indent ? indent.start - indent.hanging : null;
        return (
          <li key={index} style={at !== null ? { marginLeft: pt(at - base!) } : undefined}>
            {(item.label || indent) && (
              <span
                className="docx-label"
                style={indent ? { minWidth: pt(indent.hanging) } : undefined}
              >
                {item.label}
              </span>
            )}
            <Passage
              tag="span"
              className="docx-item"
              content={item.content}
              pictures={pictures}
              split={item}
            />
            {item.lists.map((sub, n) => (
              <List key={n} list={sub} pictures={pictures} base={at} />
            ))}
          </li>
        );
      })}
    </Tag>
  );
}

/** A side of a cell as CSS: its line at the sheet's scale, never thinner than a pixel. */
function sideStyle(border: Border | undefined): string {
  if (!border || border.line === "none" || border.width <= 0) return "none";
  const least = border.line === "double" ? "3px" : "1px";
  return `max(${least}, ${pt(border.width)}) ${border.line} var(--text)`;
}

/**
 * Collapsed borders compete by width and style. Where either cell sets a shared edge, leave
 * the table line off its neighbour, even for an explicit "none".
 */
function tableBorders({
  rows,
  borders = {},
}: Extract<Block, { kind: "table" }>): CSSProperties[][] {
  const styles = rows.map(({ cells }, row) =>
    cells.map(({ borders: own = {} }, column) => {
      const left =
        column === 0
          ? borders.left
          : cells[column - 1]?.borders?.right
            ? undefined
            : borders.insideV;
      const right =
        column === cells.length - 1
          ? borders.right
          : cells[column + 1]?.borders?.left
            ? undefined
            : borders.insideV;
      return {
        borderLeft: sideStyle(own.left ?? left),
        borderRight: sideStyle(own.right ?? right),
        borderTop: sideStyle(own.top ?? (row === 0 ? borders.top : borders.insideH)),
        borderBottom: sideStyle(
          own.bottom ?? (row === rows.length - 1 ? borders.bottom : borders.insideH),
        ),
      };
    }),
  );
  if (!borders.insideH) return styles;
  // The line between two rows, a segment at a time: a stretch of grid columns where the same two
  // cells meet (#3343). Where one of them sets its side, the table line comes off the other's. A
  // wide cell's side covers several segments, so it comes off only where every other segment it
  // covers is still drawn by the cell across. Where it can't, a cell's explicit none is drawn as
  // hidden instead, which takes the line off its own segments only.
  for (let row = 1; row < rows.length; row++) {
    const above = rows[row - 1]!.cells;
    const below = rows[row]!.cells;
    const meet: Array<[upper: number, lower: number]> = [];
    // Walk the two rows together by grid column. A wide cell can touch several on the other side.
    let upper = 0;
    let lower = 0;
    let upperEnd = above[0]?.span ?? 0;
    let lowerEnd = below[0]?.span ?? 0;
    while (upper < above.length && lower < below.length) {
      meet.push([upper, lower]);
      const end = Math.min(upperEnd, lowerEnd);
      if (upperEnd === end) upperEnd += above[++upper]?.span ?? 0;
      if (lowerEnd === end) lowerEnd += below[++lower]?.span ?? 0;
    }
    const bottom = (at: number) => above[at]!.borders?.bottom;
    const top = (at: number) => below[at]!.borders?.top;
    /** The segments a cell's side covers: `upper` for a cell above, its bottom. */
    const meetsOf = (isUpper: boolean, at: number) =>
      meet.filter(([u, l]) => (isUpper ? u : l) === at);
    const off = { upper: new Set<number>(), lower: new Set<number>() };
    // A side the table line comes off, by the cells across that set theirs.
    const asked = new Map<string, number[]>();
    for (const [u, l] of meet) {
      if (top(l) && !bottom(u)) asked.set(`upper ${u}`, [...(asked.get(`upper ${u}`) ?? []), l]);
      if (bottom(u) && !top(l)) asked.set(`lower ${l}`, [...(asked.get(`lower ${l}`) ?? []), u]);
    }
    for (const [key, by] of asked) {
      const isUpper = key.startsWith("upper");
      const at = Number(key.slice(6));
      // Every segment no cell across set is still drawn there by the table line across.
      const clear = meetsOf(isUpper, at).every(([u, l]) =>
        by.includes(isUpper ? l : u) ? true : !(isUpper ? off.lower.has(l) : off.upper.has(u)),
      );
      // A cell across that set none, and meets only table lines, can take it off itself.
      const hide = by.every(
        (across) =>
          sideStyle(isUpper ? top(across) : bottom(across)) === "none" &&
          meetsOf(!isUpper, across).every(([u, l]) => !(isUpper ? bottom(u) : top(l))),
      );
      if (!clear && hide) {
        for (const across of by)
          if (isUpper) styles[row]![across]!.borderTop = "hidden";
          else styles[row - 1]![across]!.borderBottom = "hidden";
        continue;
      }
      (isUpper ? off.upper : off.lower).add(at);
      if (isUpper) styles[row - 1]![at]!.borderBottom = "none";
      else styles[row]![at]!.borderTop = "none";
    }
  }
  return styles;
}

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

/**
 * Drawing a header or footer: a heading there is a paragraph, bold as a heading is, so the outline
 * and a screen reader's headings are the body's alone.
 */
const InFrame = createContext(false);

function Blocks({ blocks, pictures }: { blocks: Block[]; pictures: Array<string | null> }) {
  const inFrame = useContext(InFrame);
  return blocks.map((block, index) => {
    switch (block.kind) {
      case "heading": {
        if (inFrame)
          return (
            <Passage
              tag="p"
              key={index}
              className="docx-p docx-heading"
              content={block.content}
              pictures={pictures}
              split={block}
            />
          );
        // One of the six heading elements, by lookup: never a name built from the file.
        const Tag = HEADINGS[block.level - 1] ?? "h6";
        return (
          <Passage
            tag={Tag}
            key={index}
            className={block.title ? "docx-title" : undefined}
            content={block.content}
            pictures={pictures}
            split={block}
          />
        );
      }
      case "paragraph":
        // An empty paragraph: one blank line at its size and spacing, nothing to read or find.
        if (block.content.length === 0)
          return (
            <p key={index} className="docx-p" aria-hidden="true" style={lookStyle(block)}>
              <br />
            </p>
          );
        return (
          <Passage
            tag="p"
            key={index}
            className="docx-p"
            content={block.content}
            pictures={pictures}
            split={block}
          />
        );
      case "list":
        return <List key={index} list={block} pictures={pictures} />;
      // A page break inside a table's cell or a note: a quiet rule. In the body each starts a
      // sheet of its own (`sheetsOf`), so none reaches here.
      case "page":
        return <hr key={index} className="docx-page" />;
      case "table": {
        // Its own borders where the file gives any; none where it gives none, as in Word.
        const bordered =
          block.borders !== undefined ||
          block.rows.some((row) => row.cells.some((cell) => cell.borders));
        const styles = bordered ? tableBorders(block) : undefined;
        return (
          <div key={index} className="table-wrap">
            <table>
              <tbody>
                {block.rows.map((row, at) => (
                  <tr key={at}>
                    {row.cells.map((cell, n) => {
                      const Cell = row.header ? "th" : "td";
                      return (
                        <Cell
                          key={n}
                          colSpan={cell.span > 1 ? cell.span : undefined}
                          style={styles?.[at]?.[n]}
                        >
                          <Blocks blocks={cell.blocks} pictures={pictures} />
                        </Cell>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
    }
  });
}

/**
 * Each picture's address, made once for each picture inside the file however often the document
 * shows it: the same bytes, shown ten times, are one address, not ten.
 */
export function pictureAddresses(
  pictures: Array<{ type: string; bytes: Uint8Array } | null>,
  address: (type: string, bytes: Uint8Array) => string = bytesAddress,
): Array<string | null> {
  const made = new Map<Uint8Array, string>();
  return pictures.map((picture) => {
    if (!picture) return null;
    let url = made.get(picture.bytes);
    if (url === undefined) {
      url = address(picture.type, picture.bytes);
      made.set(picture.bytes, url);
    }
    return url;
  });
}

/**
 * A page's blocks and its layout; its section, by its index in `sections`, and whether it is the
 * section's first page.
 */
type Sheet = { layout: PageLayout; blocks: Block[]; section: number; first: boolean };

/**
 * The body's blocks as the pages the file breaks them to: a new sheet at each page break, at a
 * paragraph set to start a page and at a section that starts one, nowhere else. Text is never
 * measured to break a page: a long run with no break is one sheet, as tall as it needs.
 */
export function sheetsOf(doc: Pick<DocxDocument, "blocks" | "sections">): Sheet[] {
  const last = doc.sections.length - 1;
  const sheet = (section: number, first: boolean): Sheet => {
    const at = Math.min(section, last);
    return { layout: doc.sections[at]!, blocks: [], section: at, first };
  };
  const sheets: Sheet[] = [sheet(0, true)];
  for (const block of doc.blocks)
    if (block.kind === "page")
      sheets.push(sheet(block.section, Math.min(block.section, last) !== sheets.at(-1)!.section));
    else sheets.at(-1)!.blocks.push(block);
  return sheets;
}

/**
 * The header and footer `number`, a sheet of a section with `frames`, draws, by their numbers in
 * the document's parts: its section's first page's, an even page's, or the default, as the file
 * chooses. None where the file gives none for that page.
 */
export function sheetFrames(
  frames: SectionFrames | undefined,
  sheet: Pick<Sheet, "first">,
  number: number,
  evenAndOdd: boolean,
): { header?: number | undefined; footer?: number | undefined } {
  if (!frames) return {};
  const kind =
    sheet.first && frames.titlePage ? "first" : evenAndOdd && number % 2 === 0 ? "even" : "default";
  return { header: frames.headers[kind], footer: frames.footers[kind] };
}

/**
 * The page's size and margins, at the file's one scale. Where it draws a header, the sheet's room
 * starts at the header's distance from the top, and the header keeps the body off the top margin;
 * a footer, likewise at the bottom.
 */
const sheetStyle = (
  { width, height, top, right, bottom, left }: PageLayout,
  header: number | null,
  footer: number | null,
) =>
  ({
    "--docx-page-width": width,
    "--docx-page-height": height,
    padding: `${pt(header ?? top)} ${pt(right)} ${pt(footer ?? bottom)} ${pt(left)}`,
  }) as CSSProperties;

/** A header or footer: at least as tall as the margin's room past its distance from the edge. */
function Frame({
  kind,
  blocks,
  room,
  pictures,
}: {
  kind: "header" | "footer";
  blocks: Block[];
  room: number;
  pictures: Array<string | null>;
}) {
  return (
    <div className={`docx-${kind}`} style={{ minHeight: pt(Math.max(0, room)) }}>
      <InFrame.Provider value={true}>
        <Blocks blocks={blocks} pictures={pictures} />
      </InFrame.Provider>
    </div>
  );
}

/** The document, drawn as its pages; its notes at the end of the last. */
export function DocxView({
  doc,
  firstOnly = false,
}: {
  doc: DocxDocument;
  /** Its first sheet alone, as a cover draws it; page numbers and counts still the whole file's. */
  firstOnly?: boolean;
}) {
  const pictures = useMemo(() => pictureAddresses(doc.pictures), [doc]);
  const sheets = useMemo(() => sheetsOf(doc), [doc]);
  const drawn = firstOnly ? sheets.slice(0, 1) : sheets;
  // One scale for the file: the pane's width over its widest page drawn.
  const widest = Math.max(...drawn.map((sheet) => sheet.layout.width));
  // A page number and count are the sheets' own only where the file breaks to pages: one sheet that
  // holds a whole file with no break may stand for many pages.
  const known = sheets.length > 1;
  return (
    <div className="md docx">
      <div className="docx-pages" style={{ "--docx-widest": widest } as CSSProperties}>
        {drawn.map((sheet, index) => {
          const frames = doc.frames?.[sheet.section];
          const parts = sheetFrames(frames, sheet, index + 1, doc.evenAndOdd === true);
          const header = parts.header === undefined ? undefined : doc.parts?.[parts.header];
          const footer = parts.footer === undefined ? undefined : doc.parts?.[parts.footer];
          const body = (
            <>
              <Blocks blocks={sheet.blocks} pictures={pictures} />
              {index === sheets.length - 1 && doc.notes.length > 0 && (
                <ol className="docx-notes" aria-label={DOCX_WORDS.notes}>
                  {doc.notes.map((note) => (
                    <li key={note.number} value={note.number}>
                      <Blocks blocks={note.blocks} pictures={pictures} />
                    </li>
                  ))}
                </ol>
              )}
            </>
          );
          const { layout } = sheet;
          return (
            <div
              key={index}
              className="docx-sheet"
              role="group"
              aria-label={DOCX_WORDS.page(index + 1, sheets.length)}
              data-framed={header || footer ? "" : undefined}
              style={sheetStyle(
                layout,
                header && frames ? frames.header : null,
                footer && frames ? frames.footer : null,
              )}
            >
              {header || footer ? (
                <SheetNumber.Provider
                  value={known ? { page: index + 1, pages: sheets.length } : null}
                >
                  {header && frames && (
                    <Frame
                      kind="header"
                      blocks={header}
                      room={layout.top - frames.header}
                      pictures={pictures}
                    />
                  )}
                  <div className="docx-body">{body}</div>
                  {footer && frames && (
                    <Frame
                      kind="footer"
                      blocks={footer}
                      room={layout.bottom - frames.footer}
                      pictures={pictures}
                    />
                  )}
                </SheetNumber.Provider>
              ) : (
                body
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
