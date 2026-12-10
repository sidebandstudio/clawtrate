// The release package the app hands `install` and `update`. The app's own release made it; the
// package checks it all the same before any of it becomes an argument of a command.
import { isVersion } from "./checks.ts";
import type { EngineTarget, PackageFile, ReleasePackage } from "./transport.ts";

export const TARGETS: readonly EngineTarget[] = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
];

/** The largest tarball taken: 256 MiB, as the engine's own update takes. */
export const PACKAGE_SIZE_LIMIT = 256 * 1024 * 1024;

/**
 * A tarball's address: https, a host of letters, digits, `.` and `-`, an optional port, and a path
 * of letters, digits and `._~%+-/`. No query, fragment, user, space, quote or `$`; at most 2048.
 */
export const URL_PATTERN =
  /^https:\/\/[A-Za-z0-9.-]{1,253}(?::[1-9][0-9]{0,4})?(?:\/[A-Za-z0-9._~%+-]*)+$/;
export const URL_LIMIT = 2048;

/** A SHA-256: 64 lower-case hex characters. */
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** The package when it passes every check, else null. */
export function checkPackage(pkg: unknown): ReleasePackage | null {
  if (!isRecord(pkg) || typeof pkg.version !== "string" || !isVersion(pkg.version)) return null;
  if (!isRecord(pkg.files)) return null;
  const files: Partial<Record<EngineTarget, PackageFile>> = {};
  for (const [target, file] of Object.entries(pkg.files)) {
    if (!(TARGETS as readonly string[]).includes(target) || !isFile(file)) return null;
    files[target as EngineTarget] = { url: file.url, size: file.size, sha256: file.sha256 };
  }
  return { version: pkg.version, files };
}

function isFile(file: unknown): file is PackageFile {
  return (
    isRecord(file) &&
    typeof file.url === "string" &&
    file.url.length <= URL_LIMIT &&
    URL_PATTERN.test(file.url) &&
    typeof file.size === "number" &&
    Number.isSafeInteger(file.size) &&
    file.size >= 1 &&
    file.size <= PACKAGE_SIZE_LIMIT &&
    typeof file.sha256 === "string" &&
    SHA256_PATTERN.test(file.sha256)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
