import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { nodeHeaders } from "./haptics.ts";

/**
 * The release's public Google sign-in settings: a desktop client id, the value Google calls its
 * client secret and the permitted groups, then the same three for an early client, which an engine
 * uses only when its home asks. Both Mac builds that compile connections.node, the app's and the
 * standalone engine's, get these. A release given the early groups alone reads the early client from
 * the vault (release-beta.ts).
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
export const namedGroups = (list = ""): string[] =>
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
 * Takes the sign-in settings out of `env` and gives all it held. Each packaging program does this
 * to its own environment before anything else, so nothing it starts inherits them, and hands what
 * it took only to the functions that need them.
 */
export function takeConnections(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const given = { ...env };
  for (const name of RELEASE_CONNECTION_VARIABLES) delete env[name];
  return given;
}

/** What asks a build to stop. */
const STOPS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * One Node-API module for the app's utility process and the standalone Mac engine. The compiler
 * reads the settings from its standard input, so neither its arguments nor a file holds them. What
 * it writes on the way does: that stays in a folder of this build's own beside `file`, which only
 * this user can read, and which goes however the build ends, a signal included. What a build killed
 * outright leaves is therefore in a release's signing folder, which the next release removes. The
 * compiler's words can quote the settings: they are hidden when those carry a client.
 */
export async function buildConnections(
  file: string,
  env: NodeJS.ProcessEnv,
  xcrun = "/usr/bin/xcrun",
): Promise<void> {
  const settings = releaseConnections(env);
  const { clientId, early } = JSON.parse(settings) as { clientId: string; early?: unknown };
  const hidden = clientId !== "" || early !== undefined;
  const headers = nodeHeaders();
  const source = join(import.meta.dirname, "mac", "connections.m");
  const folder = mkdtempSync(join(dirname(file), "connections-build-"));
  let running: ChildProcess | undefined;
  /** At once, as an exit waits for nothing: the tool with all it started, then the folder. */
  const clean = () => {
    try {
      if (running?.pid) process.kill(-running.pid, "SIGKILL");
    } catch {
      // It has ended.
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  };
  // Looked at before this build listens itself. A `once` listener is gone by the time it is called.
  const others = STOPS.filter((signal) => process.listenerCount(signal) > 0);
  const stopped = (signal: (typeof STOPS)[number]) => {
    clean();
    forget();
    // Whoever else listens decides how the process ends. With nobody, it ends as it would have.
    if (!others.includes(signal)) process.kill(process.pid, signal);
  };
  const forget = () => {
    for (const signal of STOPS) process.off(signal, stopped);
    process.off("exit", clean);
  };
  const tool = (args: string[], input: string) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(xcrun, args, {
        // A group of its own, so `clean` ends the compiler's own children too.
        detached: true,
        env: { ...process.env, TMPDIR: folder },
        stdio: ["pipe", "ignore", hidden ? "ignore" : "pipe"],
      });
      running = child;
      let words = "";
      child.stderr?.setEncoding("utf8").on("data", (text: string) => (words += text));
      // One that ended before it read everything says why by its exit.
      child.stdin!.on("error", () => {}).end(input);
      child.once("error", reject);
      child.once("close", (status, signal) => {
        running = undefined;
        if (status === 0) return resolve();
        reject(
          new Error(
            `connections.node could not be compiled (exit ${status ?? signal ?? "unknown"}).${
              hidden
                ? " To read the compiler's words, build without Google sign-in settings."
                : `\n${words}`
            }`,
          ),
        );
      });
    });
  for (const signal of STOPS) process.on(signal, stopped);
  process.on("exit", clean);
  try {
    const slices: string[] = [];
    // One at a time: the settings can be read from the input once.
    for (const arch of CONNECTIONS_SLICES) {
      const slice = join(folder, arch);
      await tool(
        [
          "clang",
          "-x",
          "objective-c",
          "-",
          // It would write what it read beside its report of a crash.
          "-fno-crash-diagnostics",
          "-fobjc-arc",
          "-Wall",
          "-Werror",
          "-O2",
          "-arch",
          arch,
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
          "-o",
          slice,
        ],
        `#define CLAWTRATE_CONNECTIONS ${JSON.stringify(settings)}\n#include ${JSON.stringify(source)}\n`,
      );
      slices.push(slice);
    }
    const universal = join(folder, "connections.node");
    await tool(["lipo", "-create", ...slices, "-output", universal], "");
    copyFileSync(universal, file);
  } finally {
    clean();
    forget();
  }
}
