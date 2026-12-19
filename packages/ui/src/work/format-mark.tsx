// A file's kind as a mark: its icon in a file row, and a format's mark and word on its chip, as
// the Library's document row and the conversation's document card draw them.

import type { ChatFile } from "@clawtrate/core";
import { DocumentIcon, FileIcon, MediaIcon, PictureIcon } from "../icons.tsx";
import { kindOf } from "./artifact.ts";
import { LIBRARY_KINDS } from "./library.ts";

/** The kind's icon, from the one decision of a file's kind (`kindOf`). */
export function SentIcon({ file }: { file: ChatFile }) {
  switch (kindOf(file.name, file.mimeType)) {
    case "picture":
    case "svg":
      return <PictureIcon />;
    case "audio":
    case "video":
      return <MediaIcon />;
    case "pdf":
    case "word":
    case "markdown":
    case "text":
      return <DocumentIcon />;
    default:
      return <FileIcon />;
  }
}

/**
 * A format's mark on its chip: Word's, as a Word file's card in the conversation draws it; the
 * kind's icon for any other.
 */
export function FormatMark({ file }: { file: ChatFile }) {
  if (kindOf(file.name, file.mimeType) !== "word") return <SentIcon file={file} />;
  return (
    <span className="bot-file-icon file-format-mark" data-kind="word" aria-hidden="true">
      <FileIcon aria-hidden="true" />
      <b>W</b>
    </span>
  );
}

/** A format's word on its chip: the filter's own, else its ending. */
export function formatWord(file: ChatFile): string {
  const kind = kindOf(file.name, file.mimeType);
  const known = LIBRARY_KINDS.find((each) => each.id === kind);
  if (known) return known.label;
  const dot = file.name.lastIndexOf(".");
  return dot > 0 ? file.name.slice(dot + 1).toUpperCase() : "File";
}
