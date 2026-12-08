import { basename } from "node:path";
import type { TurnFile } from "./adapter.ts";

/** The picture types both agents take as pictures; any other file is named by its path. */
export const PICTURE_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

export const isPicture = (file: TurnFile): boolean =>
  file.mimeType !== undefined && PICTURE_TYPES.includes(file.mimeType);

/**
 * The person's words with the files the agent reads with its own tools named ahead of them, in one
 * marked line: each file's name and path. The words alone when there are none.
 */
export function withFiles(text: string, files: readonly TurnFile[]): string {
  if (files.length === 0) return text;
  const named = files.map((file) => `"${basename(file.path)}" at ${file.path}`).join("; ");
  const line = `<attached-files>The person attached: ${named}</attached-files>`;
  return text === "" ? line : `${line}\n\n${text}`;
}
