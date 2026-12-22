import { execFileSync } from "node:child_process";
import { basename } from "node:path";

/** The architectures of a Mach-O file's slices. */
export function slices(file: string): string[] {
  return execFileSync("/usr/bin/lipo", ["-archs", file], { encoding: "utf8" }).trim().split(/\s+/);
}

// Xcode 27.3 takes the second architecture after -verify_arch for another input file.
export function checkUniversal(file: string): void {
  const found = slices(file);
  for (const arch of ["arm64", "x86_64"])
    if (!found.includes(arch)) throw new Error(`${basename(file)} lacks its ${arch} slice.`);
}
