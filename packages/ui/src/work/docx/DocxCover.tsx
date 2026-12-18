// A Word file's cover in the Library (#3063): its first page, drawn by the preview's own sheet
// drawing (DocxView.tsx) at the cover's size. The file is read as the preview reads it, in a worker
// of its own (`readInWorker`), but given `WORD_COVER_READ_MS`, not the preview's time. Of what it
// reads, the cover keeps the first sheet only, at most `COVER_LINES` paragraphs, rows and list
// items of it, with its header and footer as the preview draws them, without its notes or comments,
// and each picture on it drawn again at most `COVER_PICTURE_EDGE` pixels wide: a few kilobytes,
// kept as a PDF's cover is (Thumb.tsx). The pages after it are kept as their breaks alone, so a page
// number or count in its header or footer is the one the preview shows. The sheet
// scales to the box it is drawn in, as the preview's sheets scale to the pane; the drawing is
// hidden from assistive technology and takes no focus or press, so the row's own button gets them.

import type { DocxPicture, Block, DocxDocument, Inline, ListBlock } from "./docx.ts";
import { DocxView, sheetsOf } from "./DocxView.tsx";
import { readInWorker, type OfficeWorker } from "./worker.ts";

/** The longest a Word file's read for its cover may take; past it, the row keeps its icon. */
export const WORD_COVER_READ_MS = 2_000;

/** The most paragraphs, table rows and list items of the first page a cover draws. */
export const COVER_LINES = 60;

/** The widest a picture on a cover is drawn again, in pixels: a document jacket's three times. */
const COVER_PICTURE_EDGE = 180;

/** A Word file's first page, as its cover draws it. */
export type WordFace = { kind: "word"; doc: DocxDocument };

const newWorker = (): OfficeWorker<DocxDocument> =>
  new Worker(new URL("./docx-worker.ts", import.meta.url), { type: "module", name: "docx" });

type Read = (data: Uint8Array, wanted: () => boolean) => Promise<DocxDocument>;

const readForCover: Read = (data, wanted) =>
  readInWorker(data, wanted, newWorker, WORD_COVER_READ_MS);

/** A run of inlines without comment markers, which are controls; the pictures it shows noted. */
function plain(content: Inline[], pictures: Set<number>): Inline[] {
  return content.flatMap((each): Inline[] => {
    if (each.kind === "comment") return [];
    if (each.kind === "picture") pictures.add(each.picture);
    if (each.kind === "link") return [{ ...each, content: plain(each.content, pictures) }];
    return [each];
  });
}

function trimList(list: ListBlock, room: { left: number }, pictures: Set<number>): ListBlock {
  const items: ListBlock["items"] = [];
  for (const item of list.items) {
    if (room.left <= 0) break;
    room.left -= 1;
    items.push({
      ...item,
      content: plain(item.content, pictures),
      lists: item.lists
        .map((sub) => trimList(sub, room, pictures))
        .filter((sub) => sub.items.length > 0),
    });
  }
  return { ...list, items };
}

/**
 * The first of `blocks` a cover draws: at most `room.left` paragraphs, headings, table rows and
 * list items in all, cells' included, with no comment markers. Each picture they show is noted.
 */
export function coverBlocks(
  blocks: Block[],
  room = { left: COVER_LINES },
  pictures = new Set<number>(),
): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    if (room.left <= 0) break;
    switch (block.kind) {
      case "table": {
        const rows: typeof block.rows = [];
        for (const row of block.rows) {
          if (room.left <= 0) break;
          room.left -= 1;
          rows.push({
            ...row,
            cells: row.cells.map((cell) => ({
              ...cell,
              blocks: coverBlocks(cell.blocks, room, pictures),
            })),
          });
        }
        out.push({ ...block, rows });
        break;
      }
      case "list":
        out.push(trimList(block, room, pictures));
        break;
      case "page":
        room.left -= 1;
        out.push(block);
        break;
      default:
        room.left -= 1;
        out.push({ ...block, content: plain(block.content, pictures) });
    }
  }
  return out;
}

/** A picture drawn again at most `edge` pixels wide, as a PNG; null when it can't be. */
async function smallerPicture(picture: DocxPicture, edge: number): Promise<DocxPicture | null> {
  if (typeof createImageBitmap !== "function") return null;
  const bitmap = await createImageBitmap(
    new Blob([picture.bytes as BlobPart], { type: picture.type }),
  );
  try {
    const scale = Math.min(1, edge / bitmap.width);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    return blob ? { type: "image/png", bytes: new Uint8Array(await blob.arrayBuffer()) } : null;
  } finally {
    bitmap.close();
  }
}

/**
 * A Word file's first page for its cover, read from `bytes`; null when it can't be read in time or
 * `signal` stops it. Throws when the file can't be read at all.
 */
export async function wordCover(
  bytes: Uint8Array,
  signal: AbortSignal,
  read: Read = readForCover,
): Promise<WordFace | null> {
  const doc = await read(bytes, () => !signal.aborted);
  if (signal.aborted) return null;
  const used = new Set<number>();
  // The first sheet's blocks, then each later page's break with nothing on it.
  const after = doc.blocks.findIndex((block) => block.kind === "page");
  const blocks = [
    ...coverBlocks(sheetsOf(doc)[0]!.blocks, { left: COVER_LINES }, used),
    ...(after === -1 ? [] : doc.blocks.slice(after).filter((block) => block.kind === "page")),
  ];
  // Headers and footers, as few lines as the page's, their pictures noted too.
  const parts = doc.parts?.map((part) => coverBlocks(part, { left: COVER_LINES }, used));
  const pictures = await Promise.all(
    doc.pictures.map((picture, index) =>
      picture && used.has(index)
        ? smallerPicture(picture, COVER_PICTURE_EDGE).catch(() => null)
        : null,
    ),
  );
  if (signal.aborted) return null;
  const { comments: _comments, ...rest } = doc;
  void _comments;
  return {
    kind: "word",
    doc: {
      ...rest,
      blocks,
      notes: [],
      pictures,
      left: [],
      cut: false,
      ...(parts ? { parts } : {}),
    },
  };
}

/** A Word file's cover, drawn: its first sheet at the box's width, from its top. */
export function WordFaceView({ face }: { face: WordFace }) {
  return (
    <span className="file-thumb file-word-face" aria-hidden="true" inert>
      <DocxView doc={face.doc} firstOnly />
    </span>
  );
}
