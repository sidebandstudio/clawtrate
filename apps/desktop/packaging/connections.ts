import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeHeaders } from "./haptics.ts";

/**
 * The release's public Google sign-in settings: a desktop client id, the value Google calls its
 * client secret and the permitted groups, then the same three for an early client, which an engine
 * uses only when its home asks. Both Mac builds that compile connections.node, the app's and the
 * standalone engine's, get these.
 */
export const RELEASE_CONNECTION_VARIABLES = [
  "CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID",
  "CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET",
  "CLAWTRATE_RELEASE_GOOGLE_GROUPS",
  "CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID",
  "CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET",
  "CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS",
] as const;

/** The groups a list variable names that Google sign-in has. */
const namedGroups = (list = ""): string[] =>
  list
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value === "mail" || value === "calendar");

/**
 * What a client's settings lack, or null: a client id and its client secret come together, with at
 * least one group. It names the variable to set and never prints a value.
 */
export function connectionVariableProblem(env: NodeJS.ProcessEnv): string | null {
  const [id, secret, groups, earlyId, earlySecret, earlyGroups] = RELEASE_CONNECTION_VARIABLES;
  for (const [client, word, list] of [
    [id, secret, groups],
    [earlyId, earlySecret, earlyGroups],
  ] as const) {
    if (!env[client]?.trim() !== !env[word]?.trim()) {
      const [missing, given] = env[client]?.trim() ? [word, client] : [client, word];
      return `${missing} is missing: ${given} is set, and Google sign-in needs both.`;
    }
    if (env[client]?.trim() && !namedGroups(env[list]).length)
      return `${list} names no group: ${client} is set, and Google sign-in needs mail, calendar or both.`;
  }
  return null;
}

/**
 * Only the release inputs go into the signed binary. Runtime environment variables have no effect.
 * Without a client id the text has no `clientSecret`, and without an early one no `early`. A client
 * that lacks one of its settings is refused.
 */
export function releaseConnections(env: NodeJS.ProcessEnv): string {
  const problem = connectionVariableProblem(env);
  if (problem) throw new Error(problem);
  const [id, secret, groups, earlyId, earlySecret, earlyGroups] = RELEASE_CONNECTION_VARIABLES;
  const read = (client: string, word: string, list: string) => ({
    clientId: env[client]?.trim() ?? "",
    ...(env[word]?.trim() && { clientSecret: env[word].trim() }),
    groups: namedGroups(env[list]),
  });
  const early = read(earlyId, earlySecret, earlyGroups);
  return JSON.stringify({ ...read(id, secret, groups), ...(early.clientId && { early }) });
}

/** Every settings text in `bytes`, as the C string `releaseConnections` gives the compiler. */
export function carriedConnections(bytes: Uint8Array): string[] {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  return text.match(/\{"clientId":[^\0]*?\}(?=\0)/g) ?? [];
}

/** The architectures a Mach-O header names, by CPU type. */
const ARCHITECTURES: Readonly<Record<number, string>> = {
  0x0100000c: "arm64",
  0x01000007: "x86_64",
};

/** A thin module's architecture, from its Mach-O header, or "only" for anything else. */
function thinArch(module: Uint8Array): string {
  const file = Buffer.from(module.buffer, module.byteOffset, module.byteLength);
  const macho = file.length >= 8 && file.readUInt32LE(0) === 0xfeedfacf;
  return (macho && ARCHITECTURES[file.readUInt32LE(4)]) || "only";
}

/** The slices a universal connections.node is built with (`buildConnections`). */
export const CONNECTIONS_SLICES = ["arm64", "x86_64"] as const;

/** One architecture's part of a module. */
export interface Slice {
  arch: string;
  bytes: Buffer;
}

/**
 * A universal (fat) module's slices, each by architecture, from its header; null when the header's
 * ranges fall outside the file. Undefined for a thin module, which is one slice.
 */
export function fatSlices(module: Uint8Array): Slice[] | null | undefined {
  const file = Buffer.from(module.buffer, module.byteOffset, module.byteLength);
  if (file.length < 8 || file.readUInt32BE(0) !== 0xcafebabe) return undefined;
  const count = file.readUInt32BE(4);
  if (8 + count * 20 > file.length) return null;
  const slices: Slice[] = [];
  for (let index = 0; index < count; index++) {
    const at = 8 + index * 20;
    const type = file.readUInt32BE(at);
    const offset = file.readUInt32BE(at + 8);
    const size = file.readUInt32BE(at + 12);
    if (offset + size > file.length) return null;
    slices.push({
      arch: ARCHITECTURES[type] ?? `CPU type ${type}`,
      bytes: file.subarray(offset, offset + size),
    });
  }
  return slices;
}

/**
 * What is wrong with a module's sign-in settings, or null: every slice must carry exactly
 * `expected`, once, and a universal module both slices it is built with.
 */
export function connectionsProblem(module: Uint8Array, expected: string): string | null {
  const fat = fatSlices(module);
  if (fat === null) return "is not a readable universal module";
  if (fat)
    for (const arch of CONNECTIONS_SLICES)
      if (!fat.some((slice) => slice.arch === arch)) return `has no ${arch} slice`;
  const slices = fat ?? [{ arch: thinArch(module), bytes: Buffer.from(module) }];
  for (const { arch, bytes } of slices) {
    const carried = carriedConnections(bytes);
    if (carried.length === 0) return `has no Google sign-in settings in the ${arch} slice`;
    if (carried.length > 1)
      return `has more than one set of Google sign-in settings in the ${arch} slice`;
    if (carried[0] !== expected)
      return `has other Google sign-in settings than this release's in the ${arch} slice`;
  }
  return null;
}

/**
 * One Node-API module for the app's utility process and the standalone Mac engine. The compiler
 * reads the settings from a file only this user can read, gone once it ends, so its arguments never
 * hold them. Its words can quote that file: they are hidden when the settings carry a client.
 */
export function buildConnections(file: string, env: NodeJS.ProcessEnv): void {
  const settings = releaseConnections(env);
  const { clientId, early } = JSON.parse(settings) as { clientId: string; early?: unknown };
  const hidden = clientId !== "" || early !== undefined;
  const headers = nodeHeaders();
  const folder = mkdtempSync(join(tmpdir(), "connections-build-"));
  const define = join(folder, "settings.h");
  const args = [
    "clang",
    "-include",
    define,
    "-fobjc-arc",
    "-Wall",
    "-Werror",
    "-O2",
    "-arch",
    "arm64",
    "-arch",
    "x86_64",
    "-mmacosx-version-min=12.0",
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    "-isystem",
    headers,
    "-framework",
    "Foundation",
    "-framework",
    "Security",
    "-framework",
    "LocalAuthentication",
    join(import.meta.dirname, "mac", "connections.m"),
    "-o",
    file,
  ];
  try {
    writeFileSync(define, `#define CLAWTRATE_CONNECTIONS ${JSON.stringify(settings)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    execFileSync("/usr/bin/xcrun", args, hidden ? { stdio: "ignore" } : {});
  } catch (error) {
    if (!hidden) throw error;
    const { status } = error as { status?: number | null };
    throw new Error(
      `connections.node could not be compiled (exit ${status ?? "unknown"}). To read the compiler's words, build without Google sign-in settings.`,
      { cause: error },
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
