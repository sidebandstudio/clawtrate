// The signed half of `pnpm engine:package`: the Developer ID signature and notarization of each
// macOS program, and the Ed25519 signature over feed.json. It signs through release-beta.ts's
// keychain, search list and lock, the same path a desktop beta takes; nothing here prints a secret
// or writes one to disk.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { lstatSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { LINK_FILE, LINK_IDENTIFIER, NODE_IDENTIFIER } from "./computer-link.ts";
import { TEAM_ID } from "./beta-files.ts";
import type { EngineSession } from "./engine-package.ts";
import type { EngineTarget } from "./engine-pins.ts";
import type { Stopping } from "./engine-stop.ts";
import {
  clearLeftovers,
  NOTARY_PROFILE,
  readSignature,
  searchListForBuild,
  signingKeychain,
  Stop,
  takeReleaseLock,
  XCRUN,
  type RestoreList,
  type Run,
  type Secrets,
  type Signing,
} from "./release-beta.ts";

/** A refusal: the message is printed and the command exits 1. */
function stop(message: string): never {
  throw new Stop(message);
}

/** The vault's name for the feed's signing key, a PKCS#8 PEM. */
export const FEED_KEY_NAME = "CLAWTRATE_ENGINE_FEED_ED25519_PRIVATE_KEY";

/**
 * The keys the engine checks feed.json.sig with (update-keys.ts). The vault's key must be one of
 * them, any one: a new key is listed before the feed is signed with it.
 */
export const FEED_PUBLIC_KEYS: readonly string[] = UPDATE_KEYS;

/** The feed's signing key from the vault, read as readSecrets reads the others; null when it has none. */
export function readFeedKey(runner: Run): KeyObject | null {
  const result = runner("fleet", ["secret", "get", FEED_KEY_NAME, "--scope", "personal"]);
  const value = result.stdout.replace(/[\r\n]+$/, "");
  if (result.status !== 0 || !value.trim()) return null;
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: value, format: "pem" });
  } catch {
    stop(`${FEED_KEY_NAME} is not a PEM private key.`);
  }
  if (key.asymmetricKeyType !== "ed25519") stop(`${FEED_KEY_NAME} is not an Ed25519 key.`);
  return key;
}

/**
 * feed.json.sig for `feed`, the exact bytes written to feed.json: the base64 of its Ed25519
 * signature and a newline. Refuses unless the signature verifies against `publicKey`.
 */
export function signFeed(
  feed: Uint8Array,
  privateKey: KeyObject,
  publicKeys: readonly string[] = FEED_PUBLIC_KEYS,
): string {
  const signature = sign(null, feed, privateKey);
  if (!publicKeys.some((key) => verify(null, feed, createPublicKey(key), signature)))
    stop("The feed's signature does not verify against the engine's public key.");
  return `${signature.toString("base64")}\n`;
}

export { NODE_IDENTIFIER };
export const CONNECTIONS_IDENTIFIER = "dev.clawtrate.engine.connections";
/** The entitlements V8 needs under the hardened runtime. */
export const NODE_ENTITLEMENTS = join(import.meta.dirname, "mac/engine-node.entitlements.plist");
const ENTITLEMENT_KEYS = [
  "com.apple.security.cs.allow-jit",
  "com.apple.security.cs.allow-unsigned-executable-memory",
];
const CODESIGN = "/usr/bin/codesign";
const DITTO = "/usr/bin/ditto";
/** Apple's notary service can take a while; past an hour the run gives up. */
const NOTARY_TIMEOUT = 60 * 60 * 1000;

/** All programs need the same team and runtime. Only Node needs entitlements. */
function verifyProgram(runner: Run, file: string, teamId: string, identifier: string): void {
  const tool = (args: string[]) => {
    const result = runner(CODESIGN, [...args, file]);
    if (result.status !== 0) stop(`${file}: codesign ${args[0]} failed.`);
    return args.includes("--entitlements") ? result.stdout : result.stderr + result.stdout;
  };
  tool(["--verify", "--strict", "--all-architectures", "--verbose=2"]);
  const shown = tool(["--display", "--verbose=2"]);
  const signature = readSignature(shown);
  if (signature.identifier !== identifier) stop(`${file} is not signed as ${identifier}.`);
  if (!signature.authority?.startsWith("Developer ID Application:"))
    stop(`${file} is not signed with a Developer ID Application certificate.`);
  if (!TEAM_ID.test(signature.teamId ?? "") || signature.teamId !== teamId)
    stop(`${file} is not signed by team ${teamId}.`);
  if (!/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(shown))
    stop(`${file} is not signed with the hardened runtime.`);
  const entitlements = tool(["--display", "--entitlements", "-", "--xml"]);
  if (identifier !== NODE_IDENTIFIER) {
    const emptyPlist =
      /^(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<plist(?:\s[^>]*)?>\s*<dict\s*(?:\/>|>\s*<\/dict>)\s*<\/plist>$/;
    if (entitlements.trim() && !emptyPlist.test(entitlements.trim()))
      stop(`${file} must have no entitlements.`);
    return;
  }
  for (const key of ENTITLEMENT_KEYS)
    if (!entitlements.includes(`<key>${key}</key>`)) stop(`${file} lacks the ${key} entitlement.`);
}

/** Pin the output of each build step. A later step can never silently substitute a file. */
export type MacProgram = {
  target: EngineTarget;
  name: "node" | typeof LINK_FILE | "connections.node";
  file: string;
  digest: string;
};

function bytes(file: string) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || !info.size || (process.platform !== "win32" && !(info.mode & 0o100)))
    stop(`Expected an executable at ${file}.`);
  return readFileSync(file);
}

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export function macProgram(
  target: EngineTarget,
  name: MacProgram["name"],
  file: string,
): MacProgram {
  return { target, name, file, digest: digest(bytes(file)) };
}

export function checkedBytes(program: MacProgram, file = program.file) {
  const data = bytes(file);
  if (digest(data) !== program.digest) stop(`${program.name} changed during packaging.`);
  return data;
}

const identifiers: Record<MacProgram["name"], string> = {
  node: NODE_IDENTIFIER,
  [LINK_FILE]: LINK_IDENTIFIER,
  "connections.node": CONNECTIONS_IDENTIFIER,
};

/** The shared release session and a standalone run sign exactly the same binaries. */
export async function codesignPrograms(
  runner: Run,
  signing: Signing,
  programs: readonly MacProgram[],
  team: string,
  stopping: Stopping,
): Promise<void> {
  if (signing.teamId !== team)
    stop(`The Developer ID is team ${signing.teamId}, not the pinned team ${team}.`);
  for (const program of programs) {
    checkedBytes(program);
    const signed = runner(CODESIGN, [
      "--force",
      "--sign",
      signing.identity,
      "--keychain",
      signing.keychain,
      "--identifier",
      identifiers[program.name],
      "--options",
      "runtime",
      "--timestamp",
      ...(program.name === "node" ? ["--entitlements", NODE_ENTITLEMENTS] : []),
      program.file,
    ]);
    if (signed.status !== 0) stop(`codesign could not sign the ${program.target} ${program.name}.`);
    program.digest = digest(bytes(program.file));
    await stopping.checkpoint();
  }
}

/** A bare program has nowhere to staple a ticket. Gatekeeper finds it online. */
export async function notarizePrograms(
  runner: Run,
  signing: Signing,
  folder: string,
  programs: readonly MacProgram[],
  team: string,
  stopping: Stopping,
  submit?: EngineSession["submit"],
): Promise<void> {
  const notarize = join(folder, "notarize");
  mkdirSync(notarize, { mode: 0o700 });
  for (const program of programs) {
    const dir = join(notarize, program.target);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, program.name), checkedBytes(program), { mode: 0o755, flag: "wx" });
  }
  const zip = join(folder, "engine-mac.zip");
  const zipped = runner(DITTO, ["-c", "-k", "--keepParent", notarize, zip]);
  await stopping.checkpoint();
  if (zipped.status !== 0) stop("Could not zip the signed Mac programs for notarization.");
  const args = [
    "notarytool",
    "submit",
    zip,
    "--keychain-profile",
    NOTARY_PROFILE,
    "--keychain",
    signing.keychain,
    "--wait",
    "--output-format",
    "json",
  ];
  const submitted = submit
    ? await submit(args, NOTARY_TIMEOUT)
    : runner(XCRUN, args, { timeout: NOTARY_TIMEOUT });
  await stopping.checkpoint();
  let status: unknown;
  try {
    status = (JSON.parse(submitted.stdout) as { status?: unknown }).status;
  } catch {
    status = undefined;
  }
  if (submitted.status !== 0 || status !== "Accepted")
    stop(
      `Apple's notary service did not accept the engine's Mac programs (${typeof status === "string" ? status : "no answer"}).`,
    );
  for (const program of programs) {
    checkedBytes(program, join(notarize, program.target, program.name));
    verifyProgram(runner, program.file, team, identifiers[program.name]);
    checkedBytes(program);
    await stopping.checkpoint();
    console.log(`${program.target}: ${program.name} signed by team ${team} and notarized.`);
  }
}

/**
 * `codesignPrograms` and `notarizePrograms` for a run that holds neither the lock nor a keychain:
 * under this user's release lock, with a release keychain made from `secrets`, which is on the
 * search list only while codesign runs. Every way out, a signal included, puts the list back
 * first.
 */
export async function signMacPrograms(
  runner: Run,
  secrets: Secrets,
  state: string,
  programs: readonly MacProgram[],
  team: string,
  stopping: Stopping,
): Promise<void> {
  const release = takeReleaseLock(state);
  let keep = false;
  let forget = () => {};
  try {
    // A run killed outright left its folder; its search list goes back first.
    clearLeftovers(runner, state);
    const temp = mkdtempSync(join(state, "clawtrate-signing-"));
    try {
      writeFileSync(join(temp, "pid"), String(process.pid), { mode: 0o600, flag: "wx" });
    } catch (error) {
      rmSync(temp, { recursive: true, force: true });
      throw error;
    }
    let restore: RestoreList | null = null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        restore?.();
        rmSync(temp, { recursive: true, force: true });
      } catch (error) {
        keep = true;
        console.error((error as Error).message);
        console.error(`Kept ${temp}: the next release restores the search list from it.`);
      }
    };
    forget = stopping.onStop(() => {
      finish();
      if (!keep) release();
    });
    try {
      const signing = signingKeychain(runner, secrets, temp);
      await stopping.checkpoint();
      if (signing.teamId !== team)
        stop(`The Developer ID is team ${signing.teamId}, not the pinned team ${team}.`);
      searchListForBuild(runner, signing.keychain, temp, (put) => (restore = put));
      await stopping.checkpoint();
      await codesignPrograms(runner, signing, programs, team, stopping);
      restore!();
      await stopping.checkpoint();
      await notarizePrograms(runner, signing, temp, programs, team, stopping);
    } finally {
      finish();
    }
  } finally {
    forget();
    if (!keep) release();
  }
}
