// A file's content as the viewer holds it while it is shown: the bytes put
// together from the reader's chunks, and what they say as text. Nothing here
// outlives the reader that shows it.

import {
  fromBase64,
  type ClawtrateBridge,
  type FileRead,
  type FileTransferStart,
} from "@clawtrate/core";
import { kindOf, textOf } from "./artifact.ts";

export type Shown = Extract<FileRead, { status: "content" }> & {
  data: Uint8Array;
  encoding?: string;
  text: string | null;
};

type Collected = Uint8Array | { status: "failed"; message: string };

/** The last chunk ends a transfer. Release it sooner if the reader has moved on. */
export function collectBytes(
  bridge: ClawtrateBridge,
  transfer: FileTransferStart,
  bytes: number,
): Promise<Collected>;
export function collectBytes(
  bridge: ClawtrateBridge,
  transfer: FileTransferStart,
  bytes: number,
  current: () => boolean,
): Promise<Collected | null>;
export async function collectBytes(
  bridge: ClawtrateBridge,
  transfer: FileTransferStart,
  bytes: number,
  current: () => boolean = () => true,
): Promise<Collected | null> {
  const parts: Uint8Array[] = [];
  let received = 0;
  try {
    for (let index = 0; index < transfer.chunks; index += 1) {
      const chunk =
        index === 0
          ? transfer
          : await bridge.invoke({ type: "readFileChunk", id: transfer.id!, index });
      received = index + 1;
      if (!current()) return null;
      const part = fromBase64(chunk.data);
      if (!part) throw new Error("The file's content could not be read.");
      parts.push(part);
    }
  } catch (error) {
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  } finally {
    if (received < transfer.chunks && transfer.id)
      void bridge.send({ type: "releaseFile", id: transfer.id });
  }
  const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }
  if (data.length !== bytes)
    return { status: "failed", message: "The file's content arrived incomplete." };
  return data;
}

/** A file nothing here draws, with its bytes when the reader sent them: Save keeps it as it is. */
export type Unshown = Extract<FileRead, { status: "cannot-show" }> & { data?: Uint8Array };

/** Read every chunk of a file's content; the transfer ends with its last chunk. */
export async function collect(
  bridge: ClawtrateBridge,
  read: FileRead,
): Promise<Shown | Unshown | FileRead> {
  if (read.status === "cannot-show" && read.file) {
    const data = await collectBytes(bridge, read.file.transfer, read.file.bytes);
    if (!(data instanceof Uint8Array)) return data;
    return { ...read, data };
  }
  if (read.status !== "content") return read;
  const data = await collectBytes(bridge, read.transfer, read.bytes);
  if (!(data instanceof Uint8Array)) return data;
  if (read.kind !== "text") return { ...read, data, text: null };
  const decoded = textOf(data, kindOf(read.facts.name, read.mimeType));
  if (!decoded)
    return {
      status: "cannot-show",
      facts: read.facts,
      limit: { code: "not-text-or-media", mimeType: null },
      data,
    };
  return { ...read, data, ...decoded };
}

export function isShown(value: Shown | FileRead | null): value is Shown {
  return value !== null && value.status === "content" && "data" in value;
}
