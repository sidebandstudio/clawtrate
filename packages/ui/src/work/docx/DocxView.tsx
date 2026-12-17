// A Word document's tree (docx.ts), drawn by the app's own elements (F-650) as its pages: one white
// sheet for each page the file breaks to, in its page's size and margins, scaled to the pane's
// width, each paragraph set as the file sets it, in a local serif, sans or mono family. Inside
// `.md` in `.reader-preview`, so Find, the outline and the place a file reopens at work on it as
// they do on a report. Every kind is a React element of its own and every string is text; nothing
// from the file is markup, an attribute or an address, except a link's address that `safeHref`
// let through, which opens as a Markdown link does. What the file sets is drawn only as numbers
// the reader bounded and choices it named.
//
// The scale is layout, not a transform: every length is points times `--docx-pt`, the pane's width
// over the file's widest page, one scale for every sheet, so type is the same size on each and a
// narrower sheet sits centred. Text stays selectable and Find's marks, focus rings and scrolling
// land where the text is, at any width and as the pane is resized.

import { Fragment, useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { OpenablePicture } from "../../PictureViewer.tsx";
import { CloseIcon } from "../../icons.tsx";
import { bytesAddress } from "../artifact.ts";
import type { Comment } from "./comments.ts";
import type {
  Block,
  DocxDocument,
  Inline,
  ListBlock,
  Look,
  Marks,
  PageLayout,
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

function Inlines({ content, pictures, selection }: TextProps & { selection: Selection }) {
  return content.map((each, index) => {
    switch (each.kind) {
      case "text":
        return <Fragment key={index}>{marked(each.text, each.marks)}</Fragment>;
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

function List({ list, pictures }: { list: ListBlock; pictures: Array<string | null> }) {
  const Tag = list.ordered ? "ol" : "ul";
  return (
    <Tag className="docx-list">
      {list.items.map((item, index) => (
        <li key={index}>
          {item.label && <span className="docx-label">{item.label}</span>}
          <Passage
            tag="span"
            className="docx-item"
            content={item.content}
            pictures={pictures}
            split={item}
          />
          {item.lists.map((sub, at) => (
            <List key={at} list={sub} pictures={pictures} />
          ))}
        </li>
      ))}
    </Tag>
  );
}

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

function Blocks({ blocks, pictures }: { blocks: Block[]; pictures: Array<string | null> }) {
  return blocks.map((block, index) => {
    switch (block.kind) {
      case "heading": {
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
      case "table":
        return (
          <div key={index} className="table-wrap">
            <table>
              <tbody>
                {block.rows.map((row, at) => (
                  <tr key={at}>
                    {row.cells.map((cell, n) => {
                      const Cell = row.header ? "th" : "td";
                      return (
                        <Cell key={n} colSpan={cell.span > 1 ? cell.span : undefined}>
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

/** A page's blocks and its layout. */
type Sheet = { layout: PageLayout; blocks: Block[] };

/**
 * The body's blocks as the pages the file breaks them to: a new sheet at each page break, at a
 * paragraph set to start a page and at a section that starts one, nowhere else. Text is never
 * measured to break a page: a long run with no break is one sheet, as tall as it needs.
 */
export function sheetsOf(doc: Pick<DocxDocument, "blocks" | "sections">): Sheet[] {
  const layout = (section: number) => doc.sections[section] ?? doc.sections.at(-1)!;
  const sheets: Sheet[] = [{ layout: layout(0), blocks: [] }];
  for (const block of doc.blocks)
    if (block.kind === "page") sheets.push({ layout: layout(block.section), blocks: [] });
    else sheets.at(-1)!.blocks.push(block);
  return sheets;
}

/** The page's size and margins, at the file's one scale. */
const sheetStyle = ({ width, height, top, right, bottom, left }: PageLayout) =>
  ({
    "--docx-page-width": width,
    "--docx-page-height": height,
    padding: `${pt(top)} ${pt(right)} ${pt(bottom)} ${pt(left)}`,
  }) as CSSProperties;

/** The document, drawn as its pages; its notes at the end of the last. */
export function DocxView({ doc }: { doc: DocxDocument }) {
  const pictures = useMemo(() => pictureAddresses(doc.pictures), [doc]);
  const sheets = useMemo(() => sheetsOf(doc), [doc]);
  // One scale for the file: the pane's width over its widest page.
  const widest = Math.max(...sheets.map((sheet) => sheet.layout.width));
  return (
    <div className="md docx">
      <div className="docx-pages" style={{ "--docx-widest": widest } as CSSProperties}>
        {sheets.map((sheet, index) => (
          <div
            key={index}
            className="docx-sheet"
            role="group"
            aria-label={DOCX_WORDS.page(index + 1, sheets.length)}
            style={sheetStyle(sheet.layout)}
          >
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
          </div>
        ))}
      </div>
    </div>
  );
}
