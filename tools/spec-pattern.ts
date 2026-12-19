/// <reference lib="es2025.regexp" />
import { join, sep } from "node:path";

// Playwright matches absolute paths with forward slashes and treats /pattern/ as case-sensitive.
// Share the checkout path so a full shard fits the Windows command line even in a deep checkout.
export function specPattern(root: string, files: readonly string[]): string {
  const prefix = join(root, sep).split(sep).join("/");
  const alternatives = files.map(RegExp.escape).join("|");
  return `/^${RegExp.escape(prefix)}(?:${alternatives})$/`;
}
