import { basename } from "node:path";
import type { TurnFile } from "./adapter.ts";
import { guardMarks, mark } from "./marks.ts";

/** The picture types both agents take as pictures; any other file is named by its path. */
export const PICTURE_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

export const isPicture = (file: TurnFile): boolean =>
  file.mimeType !== undefined && PICTURE_TYPES.includes(file.mimeType);

const ATTACHED = mark("attached-files");

/**
 * The person's words with the files the agent reads with its own tools named ahead of them, in one
 * marked line: each file's name and path as JSON strings, so no name can end the line or the
 * sentence. The words alone when there are none.
 */
export function withFiles(text: string, files: readonly TurnFile[]): string {
  if (files.length === 0) return text;
  const named = files
    .map((file) => {
      const name = JSON.stringify(guardMarks(file.name ?? basename(file.path)));
      return `${name} at ${JSON.stringify(file.path)}`;
    })
    .join("; ");
  const line = `${ATTACHED.open}The person attached: ${named}${ATTACHED.close}`;
  return text === "" ? line : `${line}\n\n${text}`;
}
