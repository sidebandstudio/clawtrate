// An attempt owns only the two files it made. Bind the marker to their Windows file IDs,
// the folder's ID, its generated name and the bytes of the installer.
import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { win32 } from "node:path";

export const MARKER = ".clawtrate-attempt";

const identity = (dir: string, file: string, fd: number, bytes: Uint8Array) => {
  const folder = lstatSync(dir, { bigint: true });
  const script = lstatSync(file, { bigint: true });
  const marker = fstatSync(fd, { bigint: true });
  if (
    !folder.isDirectory() ||
    !script.isFile() ||
    script.nlink !== 1n ||
    !marker.isFile() ||
    marker.nlink !== 1n
  )
    throw Error("not an install attempt");
  return [
    win32.basename(dir),
    folder.ino,
    script.ino,
    marker.ino,
    createHash("sha256").update(bytes).digest("hex"),
  ].join("|");
};

export function markAttempt(dir: string, bytes: Uint8Array): () => void {
  const file = win32.join(dir, "install.ps1");
  const path = win32.join(dir, MARKER);
  const marker = openSync(path, "wx");
  let expected: string;
  try {
    expected = identity(dir, file, marker, bytes);
    writeFileSync(marker, expected);
  } finally {
    closeSync(marker);
  }
  return () => {
    if (!lstatSync(dir).isDirectory() || readdirSync(dir).length !== 2) return;
    const script = lstatSync(file);
    const mark = lstatSync(path);
    if (
      !script.isFile() ||
      script.size !== bytes.length ||
      !mark.isFile() ||
      mark.size !== expected.length
    )
      return;
    const fd = openSync(path, "r");
    try {
      if (
        readFileSync(fd, "utf8") !== expected ||
        identity(dir, file, fd, readFileSync(file)) !== expected
      )
        return;
      unlinkSync(file);
      unlinkSync(path);
    } finally {
      closeSync(fd);
    }
    rmdirSync(dir);
  };
}
