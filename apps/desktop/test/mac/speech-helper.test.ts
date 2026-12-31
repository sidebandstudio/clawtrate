// The speech helper on a Mac, built as packaging builds it, and the ad hoc signing of an app that
// carries it. The helper's listening mode is never run: it asks the system for the microphone. Its
// probe reads the system's current answers and asks for nothing. The helper's own session (its
// output, commands, ways out and words) runs here in a driver built from the same source files,
// with stand-ins for the microphone and the recognizer (fixtures/speech-session-driver.m).
// Playback uses a stand-in voice. The macos job runs this file.

import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  constants,
  copyFileSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { checkMicrophone, entitlementKeys, signAdHoc } from "../../packaging/mac-sign.ts";
import { checkUniversal } from "../../packaging/mac-slices.ts";
import {
  buildSpeech,
  checkSpeechImports,
  probeLine,
  SPEECH_FILE,
  SPEECH_ID,
  USAGE_STRINGS,
} from "../../packaging/speech.ts";
import { HAPTICS_FILE } from "../../src/main/haptics.ts";
import { macVoice } from "../../src/main/call-voice.ts";
import { listen, type Dictate, type Helper } from "../../src/main/dictate.ts";
import { createDictation } from "../../../../packages/ui/src/dictation.ts";
import { tempDir } from "../../../../test/temp-dir.ts";

// Compile both architectures once as fixture setup. The compiler can take longer than a
// behavioral check on a busy Mac. Each case that signs still gets its own untouched copy.
let speechBinary: string;
function buildFixture() {
  if (speechBinary) return;
  const folder = tempDir("speech-");
  buildSpeech(folder);
  speechBinary = join(folder, SPEECH_FILE);
}

/** A small app with the helper and a stand-in for each other piece of nested code. */
function app(): { app: string; helper: string } {
  const app = join(tempDir("speech-app-"), "Clawtrate.app");
  const contents = join(app, "Contents");
  for (const folder of ["MacOS", "Helpers", "Frameworks", "Resources"])
    mkdirSync(join(contents, folder), { recursive: true });
  writeFileSync(
    join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.clawtrate.desktop.test</string>
<key>CFBundleExecutable</key><string>Clawtrate</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
  );
  copyFileSync(speechBinary, join(contents, "Helpers", SPEECH_FILE));
  // The fixture has both app architectures. System tools can have slices older Xcodes can't name.
  copyFileSync(speechBinary, join(contents, "MacOS", "Clawtrate"));
  copyFileSync(speechBinary, join(contents, "Helpers", HAPTICS_FILE));
  return { app, helper: join(contents, "Helpers", SPEECH_FILE) };
}

/** Compile C from `source` with clang, for `arch` alone, into `output`. */
function compileC(source: string, output: string, arch: string, extra: string[] = []) {
  execFileSync("/usr/bin/xcrun", ["clang", "-arch", arch, ...extra, "-x", "c", "-", "-o", output], {
    input: source,
  });
}

const signedAtAll = (file: string) =>
  spawnSync("codesign", ["--display", file], { encoding: "utf8" }).status === 0;

/**
 * A framework in the app's Frameworks the way Electron's Intel build comes: nothing in it signed,
 * its own executable and a helper of its own (which the framework's signature signs), and a
 * library in Libraries and an executable in Resources (which it does not).
 */
function intelFramework(contents: string): string[] {
  const framework = join(contents, "Frameworks", "Engine.framework");
  const version = join(framework, "Versions", "A");
  for (const folder of ["Helpers", "Libraries", "Resources"])
    mkdirSync(join(version, folder), { recursive: true });
  writeFileSync(
    join(version, "Resources", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.clawtrate.test.engine</string>
<key>CFBundleExecutable</key><string>Engine</string>
<key>CFBundlePackageType</key><string>FMWK</string>
</dict></plist>
`,
  );
  compileC("int engine(void) { return 0; }", join(version, "Engine"), "x86_64", ["-dynamiclib"]);
  const leaves = [
    join(version, "Libraries", "libleaf.dylib"),
    join(version, "Resources", "Shipper"),
  ];
  compileC("int leaf(void) { return 0; }", leaves[0]!, "x86_64", ["-dynamiclib"]);
  compileC("int main(void) { return 0; }", leaves[1]!, "x86_64");
  // Nested code of the framework's own, which its signature signs, as Electron's helpers are; its
  // executable comes first in the folder, as Electron's does.
  compileC("int main(void) { return 0; }", join(version, "Helpers", "handler"), "x86_64");
  symlinkSync("A", join(framework, "Versions", "Current"));
  symlinkSync("Versions/Current/Engine", join(framework, "Engine"));
  symlinkSync("Versions/Current/Resources", join(framework, "Resources"));
  return leaves;
}

describe.runIf(process.platform === "darwin")(
  "the speech helper, built as packaging builds it",
  () => {
    beforeAll(buildFixture, 60_000);
    it("is universal, carries both usage strings in its own Info.plist, and imports only what it should", () => {
      const file = speechBinary;
      checkUniversal(file);
      const binary = readFileSync(file, "latin1");
      for (const text of [SPEECH_ID, ...Object.values(USAGE_STRINGS)])
        expect(binary).toContain(`<string>${text}</string>`);
      checkSpeechImports(
        execFileSync("/usr/bin/otool", ["-L", "-arch", "all", file], { encoding: "utf8" }),
        execFileSync("/usr/bin/nm", ["-arch", "all", "-um", file], { encoding: "utf8" }),
      );
    });

    it.each([
      ["arm64", "x86_64"],
      ["x86_64", "arm64"],
    ] as const)("#4579: a helper built only for %s is missing %s", (arch, missing) => {
      const thin = join(tempDir("thin-"), SPEECH_FILE);
      execFileSync("/usr/bin/lipo", ["-thin", arch, speechBinary, "-output", thin]);
      expect(() => checkUniversal(thin)).toThrow(`lacks its ${missing} slice`);
    });

    it("answers --probe with one line, and does nothing without a mode", () => {
      const file = speechBinary;
      const probe = spawnSync(file, ["--probe"], { encoding: "utf8", timeout: 30_000 });
      expect(probe.status, probe.stderr).toBe(0);
      expect(probeLine(probe.stdout), probe.stdout).toBe(true);
      const call = spawnSync(file, ["--call-probe"], { encoding: "utf8", timeout: 30_000 });
      expect(call.status, call.stderr).toBe(0);
      expect(probeLine(call.stdout), call.stdout).toBe(true);
      const voice = spawnSync(file, ["--voice"], { encoding: "utf8", timeout: 30_000 });
      expect(voice.status, voice.stderr).toBe(0);
      expect(JSON.parse(voice.stdout)).toEqual({ available: expect.any(Boolean) });
      // The names to choose from: no two the same, or a reading would refuse both.
      const voices = spawnSync(file, ["--voices"], { encoding: "utf8", timeout: 30_000 });
      expect(voices.status, voices.stderr).toBe(0);
      const { voices: names, ...more } = JSON.parse(voices.stdout) as { voices: string[] };
      expect(more).toEqual({});
      expect(names.every((name) => typeof name === "string" && name.trim() !== "")).toBe(true);
      expect(new Set(names).size).toBe(names.length);
      for (const args of [
        [],
        ["--listen", "--probe"],
        ["--languages", "en-US"],
        ["listen"],
        ["--record", "en-US"],
        ["--help"],
      ]) {
        const run = spawnSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        expect(run.status, args.join(" ")).toBe(2);
        expect(run.stdout).toBe("");
      }
    });

    /** One line from a mode that opens no microphone. */
    const ask = (file: string, ...args: string[]) => {
      const run = spawnSync(file, args, { encoding: "utf8", timeout: 30_000 });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.split("\n")).toHaveLength(2);
      return JSON.parse(run.stdout) as Record<string, unknown>;
    };

    it("#4658: lists the languages recognized on this Mac, and its check takes each of them", () => {
      // A Mac with none on the device answers with an empty list.
      const { own, languages: names, ...more } = ask(speechBinary, "--languages");
      expect(more).toEqual({});
      const languages = names as string[];
      expect(new Set(languages).size).toBe(languages.length);
      for (const each of languages) expect(each).toMatch(/^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i);
      if (own !== null) expect(languages).toContain(own);
      for (const each of languages)
        expect(ask(speechBinary, "--probe", each)).toMatchObject({ locale: each, onDevice: true });
      expect(ask(speechBinary, "--probe", "xx-YY")).toMatchObject({ onDevice: false });
    }, 120_000);

    it("#4658: a language whose recognizer is another region's is neither listed nor taken when chosen, on a stand-in recognizer", () => {
      // It has English (US) and German on the device, and answers for any other region with those.
      // It says it supports English (UK) too, and has French only through a server.
      const helper = join(tempDir("speech-languages-"), SPEECH_FILE);
      const mac = join(import.meta.dirname, "../../packaging/mac");
      execFileSync("/usr/bin/xcrun", [
        "clang",
        "-fobjc-arc",
        "-DSFSpeechRecognizer=StandInRecognizer",
        "-framework",
        "Foundation",
        "-framework",
        "AVFoundation",
        "-framework",
        "Speech",
        ...[
          "speech.m",
          "speech-words.m",
          "speech-session.m",
          "speech-sound.m",
          "speech-voice.m",
        ].map((file) => join(mac, file)),
        join(import.meta.dirname, "fixtures", "speech-recognizer-standin.m"),
        "-o",
        helper,
      ]);
      expect(ask(helper, "--languages").languages).toEqual(["de-DE", "en-US"]);
      for (const mode of ["--probe", "--call-probe"])
        for (const [language, onDevice] of [
          ["de-DE", true],
          ["en-US", true],
          ["en-GB", false],
          ["en-LB", false],
          ["fr-FR", false],
        ] as const)
          expect(ask(helper, mode, language)).toMatchObject({ locale: language, onDevice });
    }, 60_000);
  },
);

describe.runIf(process.platform === "darwin")("an app signed ad hoc with the speech helper", () => {
  beforeAll(buildFixture, 60_000);
  it("gives the microphone to the app and the helper alone, inside out, and the app's seal holds", () => {
    const { app: bundle, helper } = app();
    signAdHoc(bundle, [HAPTICS_FILE, SPEECH_FILE]);
    expect(entitlementKeys(helper, "arm64")).toEqual(["com.apple.security.device.audio-input"]);
    expect(entitlementKeys(join(bundle, "Contents", "Helpers", HAPTICS_FILE))).toEqual([]);
    expect(() => checkMicrophone(bundle, "ad-hoc")).not.toThrow();
    // Signed after the app, the helper would break the app's seal.
    execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
    execFileSync("codesign", ["--force", "--sign", "-", helper]);
    expect(spawnSync("codesign", ["--verify", "--deep", "--strict", bundle]).status).not.toBe(0);
    expect(() => checkMicrophone(bundle, "ad-hoc")).toThrow(/ClawtrateSpeech/);
  });

  it("signs nested Intel code that comes with no signature, with no entitlements, before its framework", () => {
    const { app: bundle } = app();
    const leaves = intelFramework(join(bundle, "Contents"));
    for (const leaf of leaves) expect(signedAtAll(leaf), leaf).toBe(false);
    signAdHoc(bundle, [HAPTICS_FILE, SPEECH_FILE]);
    for (const leaf of leaves) {
      expect(signedAtAll(leaf), leaf).toBe(true);
      expect(entitlementKeys(leaf, "x86_64"), leaf).toEqual([]);
    }
    expect(() => checkMicrophone(bundle, "ad-hoc")).not.toThrow();
    execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
    // A slice with no signature at all is never read as one with no entitlements.
    execFileSync("codesign", ["--remove-signature", leaves[0]!]);
    expect(() => checkMicrophone(bundle, "ad-hoc")).toThrow(
      /libleaf\.dylib \(x86_64\) has no signature/,
    );
  });

  it("reads an entitlement as on only when it is true, and stops on any codesign failure but no signature", () => {
    const folder = tempDir("entitlements-");
    const file = join(folder, "tool");
    copyFileSync("/usr/bin/true", file);
    writeFileSync(
      join(folder, "e.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.device.audio-input</key><false/>
<key>com.apple.security.cs.allow-jit</key><true/>
</dict></plist>
`,
    );
    execFileSync("codesign", [
      "--force",
      "--sign",
      "-",
      "--entitlements",
      join(folder, "e.plist"),
      file,
    ]);
    expect(entitlementKeys(file)).toEqual(["com.apple.security.cs.allow-jit"]);
    compileC("int main(void) { return 0; }", join(folder, "bare"), "x86_64");
    expect(entitlementKeys(join(folder, "bare"), "x86_64")).toEqual([]);
    expect(() => entitlementKeys(join(folder, "missing"))).toThrow(/codesign could not read/);
    expect(() => entitlementKeys(file, "ppc")).toThrow(/codesign could not read/);
  });

  it("stops before signing anything that is not accounted for", () => {
    // Nothing is signed before the refusal, as each case checks, so one app serves them all, each
    // case's addition taken out again. A slow runner can take most of a second to copy an
    // executable, and an app for each case took this check past its time limit.
    const { app: bundle, helper } = app();
    const contents = join(bundle, "Contents");
    const cases: [string, string, RegExp][] = [
      ["a helper nobody staged", join(contents, "Helpers", "Other"), /Helpers: Other/],
      ["a second executable", join(contents, "MacOS", "Other"), /MacOS: Other/],
      [
        "a loose file in Frameworks",
        join(contents, "Frameworks", "lib.dylib"),
        /Frameworks: lib\.dylib/,
      ],
      ["plug-ins", join(contents, "PlugIns"), /Contents: PlugIns/],
    ];
    for (const [name, added, message] of cases) {
      if (name === "plug-ins") mkdirSync(added);
      else copyFileSync("/usr/bin/true", added);
      expect(() => signAdHoc(bundle, [HAPTICS_FILE, SPEECH_FILE]), name).toThrow(message);
      // Nothing was signed: the helper still has only the linker's signature.
      expect(entitlementKeys(helper, "arm64"), name).toEqual([]);
      rmSync(added, { recursive: true });
    }
    expect(() => signAdHoc(bundle, [HAPTICS_FILE, SPEECH_FILE, "ClawtrateConsole"])).toThrow(
      /Helpers \(missing\): ClawtrateConsole/,
    );
  });
});

/** The session driver, built once for this file from the helper's own session and words files. */
const driverFolder = process.platform === "darwin" ? tempDir("speech-driver-") : "";
const built = new Map<string, string>();
function sessionDriver(kind: "session" | "voice" | "sound" = "session"): string {
  const ready = built.get(kind);
  if (ready) return ready;
  const output = join(driverFolder, kind);
  const mac = join(import.meta.dirname, "../../packaging/mac");
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-fobjc-arc",
    "-Wall",
    "-Werror",
    `-I${mac}`,
    "-framework",
    "Foundation",
    join(mac, "speech-words.m"),
    join(mac, "speech-session.m"),
    ...(kind === "session" ? [] : ["-framework", "AVFoundation", join(mac, `speech-${kind}.m`)]),
    join(import.meta.dirname, "fixtures", `speech-${kind}-driver.m`),
    "-o",
    output,
  ]);
  built.set(kind, output);
  return output;
}

type Session = {
  child: ChildProcess;
  out: string;
  err: string;
  exit: Promise<number | null>;
  event(line: string): void;
  stop(): void;
  /** The helper's lines, each parsed; a last line cut off at exit is left out. */
  lines(): unknown[];
  /** What the stand-ins noted on standard error. */
  notes(): Record<string, unknown>[];
};

let sinks = 0;

/**
 * A session on the driver. With `stalled`, its output goes to a FIFO nothing reads until `drain`,
 * after the session ended: a reader that stopped reading.
 */
function session({ stalled = false, call = false, record = false } = {}): Session & {
  drain(): Promise<void>;
} {
  let sink: number | undefined;
  if (stalled) {
    const fifo = join(driverFolder, `sink-${(sinks += 1)}`);
    execFileSync("/usr/bin/mkfifo", [fifo]);
    // Opened for writing too, so it never reads as closed, and without waiting for a reader.
    sink = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
  }
  const child = spawn(sessionDriver(), call ? ["--call-listen"] : record ? ["--record"] : [], {
    stdio: ["pipe", sink ?? "pipe", "pipe", "pipe"],
  });
  const run = {
    child,
    out: "",
    err: "",
    exit: new Promise<number | null>((done) => child.on("close", (code) => done(code))),
    event: (line: string) => (child.stdio[3] as Writable).write(`${line}\n`),
    stop: () => child.stdin!.write("stop\n"),
    lines: () =>
      run.out
        .split("\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line) as unknown),
    notes: () =>
      run.err
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    drain: async () => {
      const buffer = Buffer.alloc(65_536);
      for (;;) {
        let count: number;
        try {
          count = readSync(sink!, buffer);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EAGAIN") break;
          throw error;
        }
        if (count === 0) break;
        run.out += buffer.subarray(0, count).toString();
      }
      closeSync(sink!);
    },
  };
  // A session that ended has closed its end of these: a late write is dropped.
  for (const input of [child.stdin!, child.stdio[3] as Writable]) input.on("error", () => {});
  if (!stalled) child.stdout!.on("data", (data: Buffer) => (run.out += data.toString()));
  child.stderr!.on("data", (data: Buffer) => (run.err += data.toString()));
  return run;
}

async function until(check: () => boolean, what: string, ms = 5_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await sleep(2);
  }
}

/** Every event sent so far has been taken. */
async function marked(run: Session) {
  run.event("mark");
  await until(() => run.notes().some((note) => note.mark), "the events taken");
}

const capture = (run: Session) => run.notes().find((note) => note.capture === "stopped");

/** Events, then "stop" once the lines so far are out, then more events once the microphone is off. */
async function script(
  before: string[],
  after?: string[],
): Promise<{ lines: unknown[]; run: Session }> {
  const run = session();
  for (const line of before) run.event(line);
  if (after) {
    await marked(run);
    run.stop();
    await until(() => capture(run) !== undefined, "the microphone off");
    for (const line of after) run.event(line);
  }
  expect(await run.exit).toBe(0);
  return { lines: run.lines(), run };
}

/** A Mac that can listen, as the helper's `--probe` answers. */
function capable(): Helper {
  const answer = {
    locale: "en-US",
    onDevice: true,
    input: true,
    microphone: "authorized",
    speech: "authorized",
  };
  return spawn("/bin/echo", [JSON.stringify(answer)]);
}

describe.runIf(process.platform === "darwin")("the speech helper's recording, on stand-ins", () => {
  it.each([
    [48_000, 1],
    [44_100, 2],
    [16_000, 1],
    [8_000, 1],
    [96_000, 4],
  ])(
    "#4658: a sound of %i samples a second in %i channels becomes 16,000 in one, whole and as loud",
    (rate, channels) => {
      const run = spawnSync(sessionDriver("sound"), [String(rate), String(channels), "20"], {
        maxBuffer: 1_000_000,
      });
      expect(run.status, String(run.stderr)).toBe(0);
      // Two seconds to within a hundredth: the end of the last word is there.
      const samples = new Int16Array(new Uint8Array(run.stdout).buffer);
      expect(Math.abs(samples.length - 32_000)).toBeLessThanOrEqual(160);
      const middle = samples.subarray(8_000, 24_000);
      expect(Math.max(...middle) / 32_768).toBeCloseTo(0.5, 1);
      // A tone of 440 a second goes up through zero 440 times in the second in the middle.
      const ups = middle.reduce(
        (n, value, at) => n + Number(at > 0 && value >= 0 && middle[at - 1]! < 0),
        0,
      );
      expect(Math.abs(ups - 440)).toBeLessThanOrEqual(2);
    },
  );

  it("#4658: gives every piece in order, and after stop what is left, then says it is whole", async () => {
    const run = session({ record: true });
    for (const line of ["ready", "sound AQA=", "sound AgA="]) run.event(line);
    await marked(run);
    run.stop();
    expect(await run.exit).toBe(0);
    expect(run.lines()).toEqual([
      { ready: true },
      { sound: "AQA=" },
      { sound: "AgA=" },
      { sound: "AwA=" },
      { recorded: true },
    ]);
    expect(capture(run)).toBeDefined();
  });

  it("#4658: a piece that couldn't be turned ends it with a reason, and closing its input ends it silently", async () => {
    const broken = session({ record: true });
    for (const line of ["ready", "sound AQA=", "sound"]) broken.event(line);
    expect(await broken.exit).toBe(0);
    expect(broken.lines().at(-1)).toEqual({ failed: "Recording stopped because of a problem." });
    const closed = session({ record: true });
    for (const line of ["ready", "sound AQA="]) closed.event(line);
    await marked(closed);
    closed.child.stdin!.end();
    expect(await closed.exit).toBe(0);
    expect(closed.lines()).toEqual([{ ready: true }, { sound: "AQA=" }]);
    expect(capture(closed)).toBeDefined();
  });
});

describe.runIf(process.platform === "darwin")("the speech helper's words, on stand-ins", () => {
  const ready = { ready: true };
  const unsettled = { failed: "The last words weren’t confirmed." };
  it.each([
    [
      "an empty settle after words keeps them",
      ["ready", "words new phrase", "final"],
      undefined,
      [ready, { words: "new phrase" }, { failed: "There was a long pause." }],
    ],
    [
      "an empty settle after a settled piece keeps both",
      ["ready", "final first phrase", "words new phrase", "final"],
      undefined,
      [
        ready,
        { words: "first phrase" },
        { words: "first phrase new phrase" },
        { failed: "There was a long pause." },
      ],
    ],
    [
      "an empty settle after Done sends the words heard",
      ["ready", "words new phrase"],
      ["final"],
      [ready, { words: "new phrase" }, { final: "new phrase" }],
    ],
    [
      "an empty settle after Done keeps the settled piece too",
      ["ready", "final first phrase", "words new phrase"],
      ["final"],
      [
        ready,
        { words: "first phrase" },
        { words: "first phrase new phrase" },
        { final: "first phrase new phrase" },
      ],
    ],
    [
      "the word that comes after Done still lands",
      ["ready", "words new phrase"],
      ["final new phrase complete"],
      [
        ready,
        { words: "new phrase" },
        { words: "new phrase complete" },
        { final: "new phrase complete" },
      ],
    ],
    [
      "a revision replaces the words, and Done sends them once they settle",
      ["ready", "words new frase", "words new phrase"],
      ["final new phrase"],
      [ready, { words: "new frase" }, { words: "new phrase" }, { final: "new phrase" }],
    ],
    [
      "silence at the start",
      ["ready", "silence"],
      undefined,
      [ready, { failed: "Nothing was heard." }],
    ],
    [
      "an empty settle at the start",
      ["ready", "final"],
      undefined,
      [ready, { failed: "Nothing was heard." }],
    ],
    [
      "a recognizer error",
      ["ready", "words hello", "error"],
      undefined,
      [ready, { words: "hello" }, { failed: "Speech recognition ran into a problem." }],
    ],
    [
      "words that come with an error",
      ["ready", "words+error hello"],
      undefined,
      [ready, { words: "hello" }, { failed: "Speech recognition ran into a problem." }],
    ],
    ["a refusal", ["refused microphone"], undefined, [{ refused: "microphone" }]],
  ])("%s", async (_, before, after, expected) => {
    const { lines } = await script(before, after);
    expect(lines).toEqual(expected);
  });

  it.each([
    [
      "words, a pause and more words",
      ["words Water the", "ended Water the beds.", "words Then", "words Then weed them"],
      ["final Then weed them."],
      "Water the beds. Then weed them.",
    ],
    [
      "a pause and nothing after it",
      ["words Water the beds", "ended Water the beds"],
      ["final Water the beds."],
      "Water the beds.",
    ],
    [
      "two pauses",
      ["ended Water the beds.", "words Weed", "ended Weed them.", "words Rest"],
      ["final Rest."],
      "Water the beds. Weed them. Rest.",
    ],
    ["the same word on each side", ["ended No", "words No"], ["final No."], "No No."],
    [
      "a number written another way as it settles",
      ["ended I have twenty dollars"],
      ["final I have $20."],
      "I have $20.",
    ],
    [
      "a word heard anew as it settles",
      ["ended Meet me their at noon"],
      ["final Meet me there at noon."],
      "Meet me there at noon.",
    ],
    [
      "Chinese with a word heard anew",
      ["ended 请给花园浇水"],
      ["final 请给公园浇水。"],
      "请给公园浇水。",
    ],
    [
      "new words that come at once as the last",
      ["ended I have eggs in the fridge."],
      ["final We need some milk."],
      "I have eggs in the fridge. We need some milk.",
    ],
    [
      "a question mark after the pause",
      ["ended Do you have milk", "words ?"],
      ["final ?"],
      "Do you have milk?",
    ],
    [
      "a comma after the pause",
      ["ended Milk", "words , eggs"],
      ["final , eggs and bread."],
      "Milk, eggs and bread.",
    ],
    ["Japanese", ["ended コーヒー", "words を"], ["final をください。"], "コーヒーをください。"],
    [
      "a system that keeps the words before the pause",
      ["ended Water the beds.", "words Water the beds then"],
      ["final Water the beds, then weed them."],
      "Water the beds, then weed them.",
    ],
    [
      "Chinese",
      ["ended 请给花园浇水。", "words 然后"],
      ["final 然后休息。"],
      "请给花园浇水。然后休息。",
    ],
  ])(
    "#8554: a pause while dictating loses nothing said before it: %s",
    async (_, before, after, words) => {
      const { lines } = await script(["ready", ...before], after);
      expect(lines.at(-1)).toEqual({ final: words });
    },
  );

  it.each([
    ["words heard", ["words Tomorrow"], [], [{ words: "Tomorrow" }]],
    ["nothing heard", [], [], []],
    [
      "a settled phrase and more after it",
      ["final Send the order.", "words Tomorrow"],
      [],
      [{ words: "Send the order." }, { words: "Send the order. Tomorrow" }],
    ],
    [
      "a word that comes after Done and doesn't settle",
      ["words Tomorrow"],
      ["words Tomorrow before"],
      [{ words: "Tomorrow" }, { words: "Tomorrow before" }],
    ],
  ])(
    "#6486: a recognizer that never answers Done leaves %s unconfirmed",
    async (_, before, after, words) => {
      const { lines } = await script(["ready", ...before], after);
      expect(lines).toEqual([ready, ...words, unsettled]);
    },
  );

  it("starts a new piece when the recognizer settles one at a pause", async () => {
    const { run } = await script(["ready", "final first phrase", "words second", "final"]);
    expect(run.notes().filter((note) => note.piece)).toHaveLength(1);
  });

  it("Done before the microphone is on sends nothing heard at once", async () => {
    const run = session();
    run.stop();
    expect(await run.exit).toBe(0);
    expect(run.lines()).toEqual([{ final: "" }]);
  });

  it("turns the microphone off before it reports a failure or the settled words", async () => {
    for (const [before, after, last] of [
      [
        ["ready", "words hello", "fail The microphone changed."],
        undefined,
        { failed: "The microphone changed." },
      ],
      [
        ["ready", "words hello", "error"],
        undefined,
        { failed: "Speech recognition ran into a problem." },
      ],
      [["ready", "words hello"], ["final hello there"], { final: "hello there" }],
    ] as const) {
      const { lines, run } = await script([...before], after && [...after]);
      expect(lines.at(-1)).toEqual(last);
      // When the microphone went off, the last line was not yet queued.
      expect(capture(run)!.queued).toBeLessThan(lines.length);
    }
  });
});

describe.runIf(process.platform === "darwin")(
  "the hint after Done, from the helper's own wait",
  () => {
    it.each([
      ["words it never settled", "Tomorrow", null, ["Tomorrow"], { kind: "unconfirmed" }],
      ["nothing heard", "", null, [], { kind: "unheard" }],
      [
        "words it settled",
        "Tomorrow",
        "final Tomorrow before noon.",
        ["Tomorrow before noon."],
        null,
      ],
      ["an error after a partial", "Tomorrow", "error", ["Tomorrow"], { kind: "unconfirmed" }],
      [
        "an error with more words",
        "Tomorrow",
        "words+error Tomorrow at",
        ["Tomorrow at"],
        { kind: "unconfirmed" },
      ],
      [
        "a silence error after a partial",
        "Tomorrow",
        "silence",
        ["Tomorrow"],
        { kind: "unconfirmed" },
      ],
    ])(
      "#6486: the helper's wait ends before the app's, with %s",
      async (_, heard, result, inserted, line) => {
        const run = session();
        const put: string[] = [];
        const start = (mode: string) => {
          if (mode === "--probe") return capable();
          // Only once the app reads the helper: a line before that would be lost.
          run.event("ready");
          if (heard) run.event(`words ${heard}`);
          return run.child as unknown as Helper;
        };
        const dictation = createDictation(
          {
            listen(report) {
              const active: Dictate = listen(start, (event) => {
                if (event.kind === "hidden") return;
                report(event);
                active.received();
              });
              return active;
            },
          },
          () => {},
          (words) => put.push(words),
        );
        try {
          dictation.start();
          await until(() => {
            const view = dictation.view();
            return view.phase === "listening" && view.words === heard;
          }, "the words heard");
          // The app and the page also stop waiting after a second. "stop" reaches the helper first
          // here, as when they are held up.
          run.stop();
          await until(() => capture(run) !== undefined, "the microphone off");
          await sleep(300);
          dictation.done();
          if (result) run.event(result);
          await until(() => dictation.view().phase === "off", "the end of the dictation");
          expect(put).toEqual(inserted);
          expect(dictation.view()).toEqual({ phase: "off", line });
        } finally {
          run.child.kill();
          await run.exit;
        }
      },
    );
  },
);

describe.runIf(process.platform === "darwin")(
  "the speech helper's output, read slowly or not at all",
  () => {
    /** Enough words, each a different line, to fill the pipe many times over. */
    const flood = "flood 64 16384";

    async function stopAfterFlood(stalled: boolean) {
      const run = session({ stalled });
      run.event("ready");
      run.event(flood);
      run.event("words flooded");
      await marked(run);
      const asked = performance.now();
      run.stop();
      await until(() => capture(run) !== undefined, "the microphone off");
      const off = performance.now() - asked;
      expect(await run.exit).toBe(0);
      const ended = performance.now() - asked;
      if (stalled) await run.drain();
      return { run, off, ended };
    }

    it("turns the microphone off on Done at once, and ends in bounded time, whether the output is read or not", async () => {
      const read = await stopAfterFlood(false);
      const unread = await stopAfterFlood(true);
      console.log(
        `Done to microphone off: read ${read.off.toFixed(1)} ms, unread ${unread.off.toFixed(1)} ms; to exit: read ${read.ended.toFixed(0)} ms, unread ${unread.ended.toFixed(0)} ms`,
      );
      for (const { off, ended } of [read, unread]) {
        expect(off).toBeLessThan(250);
        // One second for the settled words, half a second for the last line, and room for a busy runner.
        expect(ended).toBeLessThan(3_000);
      }
      // Read, the last words and the reason it ended arrive whole.
      expect(read.run.lines().slice(-2)).toEqual([
        { words: "flooded" },
        { failed: "The last words weren’t confirmed." },
      ]);
      // Unread, the lines that were written are whole and in order, and newer words replaced unsent ones.
      const lines = unread.run.lines();
      expect(lines[0]).toEqual({ ready: true });
      const words = lines.filter((line) => (line as { words?: string }).words !== undefined);
      expect(words.length).toBeLessThan(64);
      const numbers = words.map((line) => Number((line as { words: string }).words.split(" ")[0]));
      expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    });

    it("ends at once when its input closes, whether the output is read or not", async () => {
      const times: number[] = [];
      for (const stalled of [false, true]) {
        const run = session({ stalled });
        run.event("ready");
        run.event(flood);
        await marked(run);
        const asked = performance.now();
        run.child.stdin!.end();
        expect(await run.exit).toBe(0);
        times.push(performance.now() - asked);
        expect(capture(run)).toBeDefined();
        if (stalled) await run.drain();
        expect(run.lines().some((line) => (line as { final?: string }).final !== undefined)).toBe(
          false,
        );
      }
      console.log(
        `Input closed to exit: read ${times[0]!.toFixed(1)} ms, unread ${times[1]!.toFixed(1)} ms`,
      );
      for (const time of times) expect(time).toBeLessThan(250);
    });

    it("sends a long final line whole to a reader that drains", async () => {
      const long = "word ".repeat(20_000).trim();
      const { lines } = await script(["ready", "words start"], [`final ${long}`]);
      expect(lines.at(-1)).toEqual({ final: long });
    });
  },
);

/** Keep the input open, as the app does until the reply finishes or the person hangs up. */
async function reading(request: string, close?: "now" | "playing") {
  const child = spawn(sessionDriver("voice"), [], { timeout: 5_000 });
  let notes = "";
  let text = "";
  child.stderr.setEncoding("utf8").on("data", (part: string) => {
    notes += part;
    if (close === "playing" && notes === "reading\n") child.stdin.end();
  });
  child.stdout.setEncoding("utf8").on("data", (part: string) => (text += part));
  const done = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
  child.stdin.write(request);
  if (close === "now") child.stdin.end();
  expect(await done, notes).toBe(0);
  return {
    notes: notes.trim().split("\n"),
    lines: text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown),
  };
}

describe.runIf(process.platform === "darwin")("a reply read on this Mac", () => {
  const request = { text: "  go 😀 go. ", voice: null, pace: 1.25 };
  const line = (value: unknown) => JSON.stringify(value) + "\n";

  it("#3655: the app and helper agree on the reply, its pace and the position heard", async () => {
    const controller = new AbortController();
    const voice = await macVoice(
      (mode) => spawn(sessionDriver("voice"), [mode], { timeout: 5_000 }),
      controller.signal,
    );
    expect(voice).not.toBeNull();
    expect(await voice!.voices()).toEqual(["Amélie", "Tom"]);
    const updates: unknown[] = [];
    const ended = Promise.withResolvers<void>();
    const playback = voice!.speak(request.text, request, (event) => {
      updates.push(event);
      if (event.kind === "done" || event.kind === "failed") ended.resolve();
    });
    try {
      await ended.promise;
      expect(updates).toEqual([
        { kind: "spoken", upTo: 4 },
        { kind: "spoken", upTo: 7 },
        { kind: "done" },
      ]);
      expect(playback.stop()).toBe(request.text.length);
    } finally {
      controller.abort();
    }
  });

  it("#3655: playback reports only completed words in the original text and ends once", async () => {
    const result = await reading(line(request));
    expect(result.notes).toEqual(["reading", "stopped"]);
    expect(result.lines).toEqual([{ spoken: 4 }, { spoken: 7 }, { done: true }]);
  });

  it("#3655: a missing or interrupted voice never reports the whole reply as heard", async () => {
    for (const voice of ["missing", "invalid", "split", "interrupted"]) {
      const result = await reading(line({ ...request, voice }));
      expect(result.notes).toEqual(["reading", "stopped"]);
      const heard = voice === "interrupted" ? [{ spoken: 4 }, { spoken: 7 }] : [];
      expect(result.lines).toEqual([...heard, { failed: true }]);
    }
  });

  it("#3655: closing the pipe cancels a partial request or an active voice without a late reply", async () => {
    expect(await reading('{"text":"unfin', "now")).toEqual({ notes: ["stopped"], lines: [] });
    expect(await reading(line({ ...request, voice: "wait" }), "playing")).toEqual({
      notes: ["reading", "stopped"],
      lines: [],
    });
  });

  it("#3655: malformed requests, oversized text and invalid settings cannot start playback", async () => {
    for (const bad of [
      "unexpected\n",
      line(null),
      line({ ...request, extra: true }),
      line({ ...request, text: "a\0b" }),
      line({ ...request, text: "a".repeat(64_001) }),
      line({ ...request, text: false }),
      line({ ...request, pace: 0.49 }),
      line({ ...request, pace: 2.01 }),
      line({ ...request, pace: true }),
      line({ ...request, voice: "one\ntwo" }),
      line({ ...request, voice: "" }),
      line({ ...request, voice: 1 }),
    ])
      expect(await reading(bad)).toEqual({ notes: ["stopped"], lines: [{ failed: true }] });
  });

  it("#3655: whitespace finishes without a voice and a long reply keeps progress in order", async () => {
    expect(await reading(line({ ...request, text: " \t\n" }))).toEqual({
      notes: ["stopped"],
      lines: [{ done: true }],
    });
    const result = await reading(
      line({ text: "word ".repeat(800), pace: 2, voice: "slow-reader" }),
    );
    expect(result.lines.pop()).toEqual({ done: true });
    const positions = result.lines.map((entry) => (entry as { spoken: number }).spoken);
    expect(positions.length).toBeGreaterThan(0);
    expect(positions.every((n, i) => n > (positions[i - 1] ?? 0) && n < 4000)).toBe(true);
  });
});

describe.runIf(process.platform === "darwin")("listening between turns on this Mac", () => {
  const ready = { ready: true };

  async function call(lines: string[]) {
    const run = session({ call: true });
    for (const line of lines) run.event(line);
    await marked(run);
    run.stop();
    expect(await run.exit).toBe(0);
    expect(capture(run)).toBeDefined();
    return run;
  }

  it("#3662: each pause in a call settles one phrase, even when the person repeats it", async () => {
    const run = await call([
      "ready",
      "words green",
      "words green",
      "words green light",
      "final Green light.",
      "silence",
      "final",
      "time 90",
      "level 0",
      "final Green light.",
      "final Last one.",
    ]);
    expect(run.lines().filter((line) => !("level" in (line as object)))).toEqual([
      ready,
      { words: "green" },
      { words: "green light" },
      { utterance: "Green light." },
      { utterance: "Green light." },
      { utterance: "Last one." },
    ]);
    expect(run.notes().filter((n) => n.piece)).toHaveLength(5);
    expect(run.notes().filter((n) => n.settle)).toHaveLength(0);
  });

  it("#3662: a quiet gap asks for a final result once and never sends the caption on its own", async () => {
    const run = await call([
      "ready",
      "time 10",
      "words first",
      "time 11",
      "level 0.5",
      "time 12",
      "level 0",
      "time 12.25",
      "level 0",
      "time 14",
      "level 0",
      "words first draft",
      "final First.",
      "words second",
      "time 15.25",
      "level 0",
      "silence",
      "words unfinished",
    ]);
    expect(run.notes().filter((n) => n.settle)).toHaveLength(2);
    expect(run.lines().filter((line) => !("level" in (line as object)))).toEqual([
      ready,
      { words: "first" },
      { utterance: "First." },
      { words: "second" },
      { utterance: "" },
      { words: "unfinished" },
    ]);
  });

  it("#3662: an empty result clears one caption and listening continues after a long pause", async () => {
    const run = await call([
      "ready",
      "words maybe",
      "final",
      "time 120",
      "silence",
      "final Ready now.",
    ]);
    expect(run.lines()).toEqual([
      ready,
      { words: "maybe" },
      { utterance: "" },
      { utterance: "Ready now." },
    ]);
  });

  it("#3662: a refusal, lost input or broken recognition ends the call without sending a partial phrase", async () => {
    for (const [events, expected] of [
      [["refused speech"], [{ refused: "speech" }]],
      [["refused microphone"], [{ refused: "microphone" }]],
      [
        ["ready", "words+error part"],
        [ready, { failed: "Speech recognition ran into a problem." }],
      ],
      [
        ["ready", "words uncertain", "fail The microphone changed."],
        [ready, { words: "uncertain" }, { failed: "The microphone changed." }],
      ],
      [
        ["ready", "final " + "x".repeat(32001)],
        [ready, { failed: "Speech recognition ran into a problem." }],
      ],
    ] as const) {
      const run = session({ call: true });
      for (const line of events) run.event(line);
      expect(await run.exit).toBe(0);
      expect(run.lines()).toEqual(expected);
      expect(capture(run)?.queued).toBe(expected.length - 1);
    }
  });

  it("#3662: hanging up while permission is pending or words are changing cancels without a last message", async () => {
    for (const lines of [[], ["ready", "words still speaking"]]) {
      const run = session({ call: true });
      for (const line of lines) run.event(line);
      await marked(run);
      run.child.stdin!.end();
      expect(await run.exit).toBe(0);
      expect(capture(run)).toBeDefined();
      expect(run.lines()).toEqual(lines.length ? [ready, { words: "still speaking" }] : []);
    }
  });

  it("#3662: recognition pauses before the bot speaks and starts with a clean phrase afterwards", async () => {
    const run = session({ call: true });
    try {
      run.event("ready");
      run.event("words earlier");
      await marked(run);
      run.child.stdin!.write("pa");
      run.child.stdin!.write("use\npause\n");
      await until(() => run.out.includes('"paused"'), "the pause acknowledgement");
      run.event("final An earlier reply");
      run.event("words Echo");
      run.event("final Echo");
      run.event("level 0.8");
      run.event("mark");
      await until(() => run.notes().filter((n) => n.mark).length === 2, "all playback callbacks");
      run.child.stdin!.write("resume\nresume\n");
      await until(() => run.out.includes('"resumed"'), "the new request");
      run.event("final Another question");
      await until(() => run.out.includes("Another question"), "words after the reply");
      run.stop();
      expect(await run.exit).toBe(0);
      expect(run.notes().filter((n) => "recognizing" in n)).toEqual([
        { recognizing: false },
        { recognizing: true },
      ]);
      expect(run.lines()).toEqual([
        ready,
        { words: "earlier" },
        { paused: true },
        { resumed: true },
        { utterance: "Another question" },
      ]);
    } finally {
      run.child.stdin!.end();
    }
  });

  it("#3662: a pause with no final response stops input instead of sending the last caption", async () => {
    const run = session({ call: true });
    try {
      for (const line of ["ready", "words a draft", "time 2", "level 0"]) run.event(line);
      await until(() => !!capture(run), "the stalled recognition ending", 8000);
      expect(await run.exit).toBe(0);
      expect(run.lines()).toEqual([
        ready,
        { words: "a draft" },
        { level: 0 },
        { failed: "Speech recognition ran into a problem." },
      ]);
    } finally {
      run.child.stdin!.end();
    }
  });

  it("#3662: unread pause and resume replies cannot keep a call open without a reader", async () => {
    const run = session({ call: true, stalled: true });
    try {
      run.event("ready");
      // Fill the pipe with complete turns while leaving room in the helper's queue.
      run.event("turns 12 30000");
      await marked(run);
      expect(capture(run)).toBeUndefined();
      run.child.stdin!.write("pause\nresume\n".repeat(64));
      await until(
        () =>
          run.err.includes('"capture"') || (run.err.match(/"recognizing"/g)?.length ?? 0) === 128,
        "a bounded stop or all the playback switches",
      );
      expect(capture(run)).toBeDefined();
      // One ready line, twelve turns and at most sixteen unread replies.
      expect(capture(run)?.queued).toBeLessThanOrEqual(1 + 12 + 16);
      expect(await run.exit).toBe(0);
    } finally {
      run.child.stdin!.end();
      await run.exit;
      await run.drain();
    }
  });

  it("#3662: a reader that stops taking settled phrases cannot leave the microphone on or grow the queue forever", async () => {
    const run = session({ call: true, stalled: true });
    run.event("ready");
    run.event("turns 128 30000");
    try {
      await until(() => capture(run) !== undefined, "the microphone off");
      expect(capture(run)?.queued).toBeLessThan(128);
      expect(await run.exit).toBe(0);
    } finally {
      run.child.stdin!.end();
      await run.drain();
    }
    const received = run.lines();
    expect(received[0]).toEqual(ready);
    for (const [i, line] of received.slice(1).entries())
      expect(line).toEqual({ utterance: i + " " + "x".repeat(30000) });
  });
});
