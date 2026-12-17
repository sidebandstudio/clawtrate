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
export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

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
  const text = [win32.basename(dir), folder.ino, script.ino, marker.ino, digest(bytes)].join("|");
  return { script, text };
};

export function writeAttempt(dir: string, bytes: Uint8Array, zone: string): () => void {
  const file = win32.join(dir, "install.ps1");
  const path = win32.join(dir, MARKER);
  const mark = lstatSync(path);
  if (!mark.isFile() || mark.size > 256) throw Error("invalid install marker");
  const marker = openSync(path, "r");
  let expected: string;
  try {
    const original = identity(dir, file, marker, bytes);
    expected = original.text;
    if (readFileSync(marker, "utf8") !== expected) throw Error("install attempt changed");
    // Only write to the empty file preparation created. Mark it as an internet download
    // before writing any of the script, so Windows applies the person's policy.
    const script = openSync(file, "r+");
    try {
      const target = fstatSync(script, { bigint: true });
      if (
        target.size !== 0n ||
        target.nlink !== 1n ||
        target.ino !== original.script.ino ||
        target.dev !== original.script.dev
      )
        throw Error("install file changed");
      writeFileSync(file + ":Zone.Identifier", zone, { flag: "wx" });
      writeFileSync(script, bytes);
    } finally {
      closeSync(script);
    }
    if (
      readFileSync(file + ":Zone.Identifier", "utf8") !== zone ||
      !Buffer.from(bytes).equals(readFileSync(file))
    )
      throw Error("invalid installer");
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
        identity(dir, file, fd, readFileSync(file)).text !== expected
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
