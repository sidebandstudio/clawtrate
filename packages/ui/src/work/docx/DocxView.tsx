// A Word document's tree (docx.ts), drawn by the app's own elements in the rendered Markdown
// view's measure and type (F-650): `.md` inside `.reader-preview`, so Find, the outline and the
// place a file reopens at work on it as they do on a report. Every kind is a React element of its
// own and every string is text; nothing from the file is markup, an attribute or an address,
// except a link's address that `safeHref` let through, which opens as a Markdown link does.

import { Fragment, useMemo, type ReactNode } from "react";
import { OpenablePicture } from "../../PictureViewer.tsx";
import { bytesAddress } from "../artifact.ts";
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
  return out;
}

function Inlines({ content, pictures }: { content: Inline[]; pictures: Array<string | null> }) {
  return content.map((each, index) => {
    switch (each.kind) {
      case "text":
        return <Fragment key={index}>{marked(each.text, each.marks)}</Fragment>;
      case "break":
        return <br key={index} />;
      case "note":
        return (
          <sup key={index} className="docx-note-ref">
            {each.number}
          </sup>
        );
      case "link":
        return each.href ? (
          <a key={index} href={each.href} target="_blank" rel="noreferrer noopener">
            <Inlines content={each.content} pictures={pictures} />
          </a>
        ) : (
          <Inlines key={index} content={each.content} pictures={pictures} />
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

function List({ list, pictures }: { list: ListBlock; pictures: Array<string | null> }) {
  const Tag = list.ordered ? "ol" : "ul";
  return (
    <Tag className="docx-list">
      {list.items.map((item, index) => (
        <li key={index}>
          {item.label && <span className="docx-label">{item.label}</span>}
          <span className="docx-item">
            <Inlines content={item.content} pictures={pictures} />
          </span>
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
          <Tag key={index} className={block.title ? "docx-title" : undefined}>
            <Inlines content={block.content} pictures={pictures} />
          </Tag>
        );
      }
      case "paragraph":
        return (
          <p key={index} className="docx-p">
            <Inlines content={block.content} pictures={pictures} />
          </p>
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
