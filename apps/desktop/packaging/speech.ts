// The Mac app's speech helper (mac/speech.m): built while packaging into the app's Helpers, beside
// its other helpers, so the app's signature covers it. It listens and reads aloud on this Mac. It
// carries its own Info.plist, since the Speech framework reads the usage string from the main
// bundle of the process that asks, and a bare executable has none.

import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CALLS } from "../../../packages/engine/src/calls/on.ts";
import { APP_ID } from "../src/main/identity.ts";
import { checkUniversal } from "./mac-slices.ts";

export const SPEECH_FILE = "ClawtrateSpeech";
export const SPEECH_ID = `${APP_ID}.speech`;

/** What macOS shows a person when it asks for each, word for word: in the app's and the helper's Info.plist. */
export const USAGE_STRINGS = {
  NSMicrophoneUsageDescription: `Clawtrate listens only while you ${CALLS ? "call or dictate" : "dictate"} to a bot.`,
  NSSpeechRecognitionUsageDescription: "Clawtrate turns what you say into text on this Mac.",
} as const;

/** The libraries the helper may link: the system's own, for audio, speech and JSON. */
const LIBRARIES = new Set([
  "/System/Library/Frameworks/AVFAudio.framework/Versions/A/AVFAudio",
  "/System/Library/Frameworks/AVFoundation.framework/Versions/A/AVFoundation",
  "/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation",
  "/System/Library/Frameworks/Foundation.framework/Versions/C/Foundation",
  "/System/Library/Frameworks/Speech.framework/Versions/A/Speech",
  "/usr/lib/libobjc.A.dylib",
  "/usr/lib/libSystem.B.dylib",
]);
/** Only the app sends a recording anywhere. The helper must never import a way to the network. */
const NETWORK =
  /^_(?:socket|connect|getaddrinfo|sendto|OBJC_CLASS_\$_NSURL(?:Session|Connection))$/;

/** Build the helper, for both Mac architectures, into the app's Helpers folder. */
export function buildSpeech(helpers: string): void {
  mkdirSync(helpers, { recursive: true });
  // Its own temporary folder: clang leaves an empty folder there for each architecture.
  const scratch = mkdtempSync(join(tmpdir(), "speech-build-"));
  try {
    writeFileSync(
      join(scratch, "Info.json"),
      JSON.stringify({
        CFBundleIdentifier: SPEECH_ID,
        CFBundleName: SPEECH_FILE,
        ...USAGE_STRINGS,
      }),
    );
    execFileSync("/usr/bin/plutil", [
      "-convert",
      "xml1",
      "-o",
      join(scratch, "Info.plist"),
      join(scratch, "Info.json"),
    ]);
    execFileSync(
      "/usr/bin/xcrun",
      [
        "clang",
        "-fobjc-arc",
        "-Wall",
        "-Werror",
        "-O2",
        "-arch",
        "arm64",
        "-arch",
        "x86_64",
        "-mmacosx-version-min=12.0",
        "-framework",
        "Foundation",
        "-framework",
        "AVFoundation",
        "-framework",
        "Speech",
        "-sectcreate",
        "__TEXT",
        "__info_plist",
        join(scratch, "Info.plist"),
        join(import.meta.dirname, "mac", "speech.m"),
        join(import.meta.dirname, "mac", "speech-words.m"),
        join(import.meta.dirname, "mac", "speech-session.m"),
        join(import.meta.dirname, "mac", "speech-sound.m"),
        join(import.meta.dirname, "mac", "speech-voice.m"),
        "-o",
        join(helpers, SPEECH_FILE),
      ],
      { env: { ...process.env, TMPDIR: scratch } },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The helper's imports, from `otool -L` and `nm -um` over every architecture: only the expected
 * system libraries, and nothing that reaches the network. Throws naming what is not expected.
 */
export function checkSpeechImports(linked: string, symbols: string): void {
  const libraries = [...linked.matchAll(/^\t(\S.*?) \(compatibility version/gm)].map(
    ([, path]) => path!,
  );
  if (!libraries.length) throw new Error(`${SPEECH_FILE} links no library that otool shows.`);
  for (const library of libraries)
    if (!LIBRARIES.has(library)) throw new Error(`${SPEECH_FILE} links ${library}.`);
  const names = new Set([...LIBRARIES].map((library) => library.split("/").pop()!.split(".")[0]!));
  for (const [, symbol, from] of symbols.matchAll(/(\S+) \(from (\S+)\)/g)) {
    if (!names.has(from!)) throw new Error(`${SPEECH_FILE} imports ${symbol} from ${from}.`);
    if (NETWORK.test(symbol!)) throw new Error(`${SPEECH_FILE} imports ${symbol}.`);
  }
}

const ANSWERS = new Set(["not-determined", "denied", "restricted", "authorized"]);

/** Whether `output` is the one line `--probe` prints: what this Mac offers, in its shape. */
export function probeLine(output: string): boolean {
  const lines = output.split("\n");
  if (lines.length !== 2 || lines[1] !== "") return false;
  let line: unknown;
  try {
    line = JSON.parse(lines[0]!);
  } catch {
    return false;
  }
  if (!line || typeof line !== "object" || Array.isArray(line)) return false;
  const { locale, onDevice, input, microphone, speech, ...rest } = line as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    typeof locale === "string" &&
    locale.length > 0 &&
    typeof onDevice === "boolean" &&
    typeof input === "boolean" &&
    ANSWERS.has(microphone as string) &&
    ANSWERS.has(speech as string)
  );
}

/**
 * The helper in a packaged app, and the app's usage strings: both strings word for word in the
 * app's Info.plist and in the helper's own; the helper an executable file for both architectures
 * whose signature holds, importing only what it should, and answering `--probe` with one line. The
 * probe reads the system's current answers and asks for nothing. Throws naming the check that failed.
 */
export function checkSpeech(app: string): void {
  const plist = join(app, "Contents", "Info.plist");
  for (const [key, text] of Object.entries(USAGE_STRINGS)) {
    const value = execFileSync("/usr/bin/plutil", ["-extract", key, "raw", plist], {
      encoding: "utf8",
    }).trim();
    if (value !== text) throw new Error(`The app's ${key} is not the one it should be.`);
  }
  const file = join(app, "Contents", "Helpers", SPEECH_FILE);
  const stat = lstatSync(file);
  if (!stat.isFile() || !(stat.mode & 0o100))
    throw new Error(`${SPEECH_FILE} is not an executable file.`);
  checkUniversal(file);
  execFileSync("codesign", ["--verify", "--strict", "--all-architectures", file]);
  const binary = readFileSync(file);
  for (const [key, text] of Object.entries({ CFBundleIdentifier: SPEECH_ID, ...USAGE_STRINGS }))
    if (!binary.includes(`<key>${key}</key>\n\t<string>${text}</string>`))
      throw new Error(`${SPEECH_FILE}'s own Info.plist lacks its ${key}.`);
  checkSpeechImports(
    execFileSync("/usr/bin/otool", ["-L", "-arch", "all", file], { encoding: "utf8" }),
    execFileSync("/usr/bin/nm", ["-arch", "all", "-um", file], { encoding: "utf8" }),
  );
  const probe = spawnSync(file, ["--probe"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  if (probe.status !== 0 || !probeLine(probe.stdout))
    throw new Error(
      `${SPEECH_FILE} --probe did not answer with one line: ${probe.stdout}${probe.stderr}`,
    );
}
