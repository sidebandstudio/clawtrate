// A Word document's tree (docx.ts), drawn by the app's own elements in the rendered Markdown
// view's measure and type (F-650): `.md` inside `.reader-preview`, so Find, the outline and the
// place a file reopens at work on it as they do on a report. Every kind is a React element of its
// own and every string is text; nothing from the file is markup, an attribute or an address,
// except a link's address that `safeHref` let through, which opens as a Markdown link does.

import { Fragment, useId, useMemo, useState, type ReactNode } from "react";
import { OpenablePicture } from "../../PictureViewer.tsx";
import { CloseIcon } from "../../icons.tsx";
import { bytesAddress } from "../artifact.ts";
import type { Comment } from "./comments.ts";
import type { Block, DocxDocument, Inline, ListBlock, Marks } from "./docx.ts";
import { DOCX_WORDS } from "./words.ts";
import "./docx.css";

function marked(text: string, marks: Marks): ReactNode {
  let out: ReactNode = text;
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
            style={each.width ? { maxWidth: each.width } : undefined}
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
}: TextProps & {
  tag: "p" | "span" | (typeof HEADINGS)[number];
  className?: string | undefined;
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
      <Tag className={className}>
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
          <Passage tag="span" className="docx-item" content={item.content} pictures={pictures} />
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
          />
        );
      }
      case "paragraph":
        return (
          <Passage
            tag="p"
            key={index}
            className="docx-p"
            content={block.content}
            pictures={pictures}
          />
        );
      case "list":
        return <List key={index} list={block} pictures={pictures} />;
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

/** The document, drawn; its notes at the end. */
export function DocxView({ doc }: { doc: DocxDocument }) {
  const pictures = useMemo(() => pictureAddresses(doc.pictures), [doc]);
  return (
    <div className="md docx">
      <Blocks blocks={doc.blocks} pictures={pictures} />
      {doc.notes.length > 0 && (
        <ol className="docx-notes" aria-label={DOCX_WORDS.notes}>
          {doc.notes.map((note) => (
            <li key={note.number} value={note.number}>
              <Blocks blocks={note.blocks} pictures={pictures} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
