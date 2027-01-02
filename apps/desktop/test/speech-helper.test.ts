// The Mac app's speech helper as packaging sets it up, on any computer: the usage strings, the
// entitlement files, the one path whose signing options change on Developer ID builds, and the
// checks a packaged build runs on the helper's imports and its probe line. On a Mac,
// test/mac/speech-helper.test.ts builds and signs the helper itself.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { builderConfig, FOLDER_USAGE } from "../packaging/config.ts";
import {
  APP_ENTITLEMENTS,
  AUDIO_INPUT,
  SPEECH_ENTITLEMENTS,
  speechOptions,
} from "../packaging/mac-sign.ts";
import { checkSpeechImports, probeLine, USAGE_STRINGS } from "../packaging/speech.ts";
import { CALLS } from "../../../packages/engine/src/calls/on.ts";

/** The keys of an entitlements file, each set to true, read without the Mac's tools. */
function keys(file: string): string[] {
  const text = readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const found = [...text.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map(([, key]) => key!);
  expect(found.length, file).toBe([...text.matchAll(/<key>/g)].length);
  return found.sort();
}

const builder = createRequire(join(import.meta.dirname, "../package.json")).resolve(
  "electron-builder",
);
/** electron-builder's default entitlements, which nested code keeps on Developer ID builds. */
const DEFAULTS = join(
  createRequire(builder).resolve("app-builder-lib/package.json"),
  "..",
  "templates",
  "entitlements.mac.plist",
);

describe("the speech helper's packaging", () => {
  it("puts both usage strings in the app's Info.plist, word for word", () => {
    expect(USAGE_STRINGS).toEqual({
      NSMicrophoneUsageDescription: CALLS
        ? "Clawtrate listens only while you call or dictate to a bot."
        : "Clawtrate listens only while you dictate to a bot.",
      NSSpeechRecognitionUsageDescription: "Clawtrate turns what you say into text on this Mac.",
    });
    for (const env of [{}, { CSC_NAME: "Some Developer (TEAMID)" }])
      expect(builderConfig(env, "45.3.2").mac!.extendInfo).toMatchObject(USAGE_STRINGS);
  });

  it("#5423: says in the app's Info.plist alone why the app connects to the local network", () => {
    const why = {
      NSLocalNetworkUsageDescription: "Clawtrate connects to your other computers on this network.",
    };
    expect(builderConfig({}, "45.3.2").mac!.extendInfo).toEqual({
      ...USAGE_STRINGS,
      ...why,
      ...FOLDER_USAGE,
    });
    // The helper, whose Info.plist holds `USAGE_STRINGS`, reaches no network.
    expect(USAGE_STRINGS).not.toHaveProperty("NSLocalNetworkUsageDescription");
  });

  it("#9594: says in the app's Info.plist why macOS asks for the Desktop, Documents and Downloads", () => {
    const why = "Your bots open and save files here when you ask them to.";
    for (const env of [{}, { CSC_NAME: "Some Developer (TEAMID)" }])
      expect(builderConfig(env, "45.3.2").mac!.extendInfo).toMatchObject({
        NSDesktopFolderUsageDescription: why,
        NSDocumentsFolderUsageDescription: why,
        NSDownloadsFolderUsageDescription: why,
      });
  });

  it("gives the app electron-builder's default entitlements and the microphone, and the helper only the microphone", () => {
    expect(keys(APP_ENTITLEMENTS)).toEqual([...keys(DEFAULTS), AUDIO_INPUT].sort());
    expect(keys(DEFAULTS)).not.toContain(AUDIO_INPUT);
    expect(keys(SPEECH_ENTITLEMENTS)).toEqual([AUDIO_INPUT]);
    for (const env of [{}, { CSC_NAME: "Some Developer (TEAMID)" }]) {
      const mac = builderConfig(env, "45.3.2").mac!;
      expect(mac.entitlements).toBe(APP_ENTITLEMENTS);
      // Nested code keeps the defaults: no inherit file of the app's own.
      expect(mac.entitlementsInherit).toBeUndefined();
    }
  });

  it("signs through electron-builder's own signing only on Developer ID builds", () => {
    const unsigned = builderConfig({}, "45.3.2").mac!;
    expect(unsigned.identity).toBeNull();
    expect(unsigned.sign).toBeUndefined();
    const signed = builderConfig({ CSC_LINK: "cert.p12" }, "45.3.2").mac!;
    expect(typeof signed.sign).toBe("function");
  });

  it("changes the signing options of exactly the speech helper, and keeps every other option", () => {
    const app = "/build/mac-arm64/Clawtrate.app";
    const given = (file: string) => ({
      entitlements: file === app ? "app.plist" : "defaults.plist",
      hardenedRuntime: true,
      timestamp: "http://timestamp.example",
      requirements: "=designated",
      additionalArguments: ["--extra"],
    });
    const options = { app, identity: "HASH", keychain: "release.keychain", optionsForFile: given };
    const wrapped = speechOptions(options);
    expect({ ...wrapped, optionsForFile: undefined }).toEqual({
      ...options,
      optionsForFile: undefined,
    });
    const helper = `${app}/Contents/Helpers/ClawtrateSpeech`;
    for (const file of [helper, `${app}/Contents/Helpers/../Helpers/ClawtrateSpeech`])
      expect(wrapped.optionsForFile(file)).toEqual({
        ...given(file),
        entitlements: SPEECH_ENTITLEMENTS,
      });
    for (const file of [
      app,
      `${app}/Contents/MacOS/Clawtrate`,
      `${app}/Contents/Helpers/ClawtrateConsole`,
      `${app}/Contents/Helpers/ClawtrateHaptics.node`,
      `${app}/Contents/Helpers/ClawtrateSpeech.dSYM`,
      `${app}/Contents/Frameworks/Clawtrate Helper.app`,
      `${app}/Contents/Frameworks/Clawtrate Helper (Renderer).app/Contents/Helpers/ClawtrateSpeech`,
    ])
      expect(wrapped.optionsForFile(file), file).toEqual(given(file));
  });
});

const LINKED = `ClawtrateSpeech (architecture x86_64):
\t/System/Library/Frameworks/Foundation.framework/Versions/C/Foundation (compatibility version 300.0.0, current version 3502.1.255)
\t/System/Library/Frameworks/AVFoundation.framework/Versions/A/AVFoundation (compatibility version 1.0.0, current version 2.0.0)
\t/System/Library/Frameworks/Speech.framework/Versions/A/Speech (compatibility version 1.0.0, current version 1.0.0)
\t/usr/lib/libobjc.A.dylib (compatibility version 1.0.0, current version 228.0.0)
\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1351.0.0)
\t/System/Library/Frameworks/AVFAudio.framework/Versions/A/AVFAudio (compatibility version 1.0.0, current version 1.0.0)
\t/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation (compatibility version 150.0.0, current version 3502.1.255)
`;
const SYMBOLS = `                 (undefined) external _OBJC_CLASS_$_AVAudioEngine (from AVFAudio)
                 (undefined) external _OBJC_CLASS_$_AVCaptureDevice (from AVFoundation)
                 (undefined) external _OBJC_CLASS_$_SFSpeechRecognizer (from Speech)
                 (undefined) external _OBJC_CLASS_$_NSJSONSerialization (from Foundation)
                 (undefined) external _OBJC_CLASS_$_NSLocale (from CoreFoundation)
                 (undefined) external _objc_msgSend (from libobjc)
                 (undefined) external _getppid (from libSystem)
                 (undefined) external _read (from libSystem)
`;

describe("the packaged checks of the speech helper", () => {
  it("takes the system's audio, speech and JSON libraries", () => {
    expect(() => checkSpeechImports(LINKED, SYMBOLS)).not.toThrow();
  });

  it("refuses another library, an import from one, or a way to the network", () => {
    const network =
      "\t/System/Library/Frameworks/Network.framework/Versions/A/Network (compatibility version 1.0.0, current version 1.0.0)\n";
    expect(() => checkSpeechImports(LINKED + network, SYMBOLS)).toThrow(/links .*Network/);
    expect(() => checkSpeechImports("", SYMBOLS)).toThrow(/links no library/);
    for (const symbol of [
      "_CFReadStreamOpen (from CFNetwork)",
      "_socket (from libSystem)",
      "_connect (from libSystem)",
      "_getaddrinfo (from libSystem)",
      "_OBJC_CLASS_$_NSURLSession (from Foundation)",
    ])
      expect(() => checkSpeechImports(LINKED, `${SYMBOLS} external ${symbol}\n`), symbol).toThrow(
        /imports/,
      );
  });

  it("takes one probe line in its shape, and nothing else", () => {
    const line = {
      locale: "en-US",
      onDevice: true,
      input: false,
      microphone: "not-determined",
      speech: "denied",
    };
    expect(probeLine(`${JSON.stringify(line)}\n`)).toBe(true);
    for (const output of [
      JSON.stringify(line),
      `${JSON.stringify(line)}\n${JSON.stringify(line)}\n`,
      `${JSON.stringify({ ...line, onDevice: 1 })}\n`,
      `${JSON.stringify({ ...line, input: 0 })}\n`,
      `${JSON.stringify({ ...line, microphone: "granted" })}\n`,
      `${JSON.stringify({ ...line, locale: "" })}\n`,
      `${JSON.stringify({ ...line, extra: true })}\n`,
      `${JSON.stringify([line])}\n`,
      "{\n",
      "",
    ])
      expect(probeLine(output), output).toBe(false);
  });
});
