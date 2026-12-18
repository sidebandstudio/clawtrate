// The speech helper on a Mac, built as packaging builds it, and the ad hoc signing of an app that
// carries it. The helper's listening mode is never run: it asks the system for the microphone. Its
// probe reads the system's current answers and asks for nothing. The macos job runs this file.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkMicrophone, entitlementKeys, signAdHoc } from "../../packaging/mac-sign.ts";
import {
  buildSpeech,
  checkSpeechImports,
  probeLine,
  SPEECH_FILE,
  SPEECH_ID,
  USAGE_STRINGS,
} from "../../packaging/speech.ts";
import { HAPTICS_FILE } from "../../src/main/haptics.ts";
import { tempDir } from "../../../../test/temp-dir.ts";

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
  buildSpeech(join(contents, "Helpers"));
  // Any Mach-O executable stands in for the app's own and for the trackpad module.
  copyFileSync("/usr/bin/true", join(contents, "MacOS", "Clawtrate"));
  copyFileSync("/usr/bin/true", join(contents, "Helpers", HAPTICS_FILE));
  return { app, helper: join(contents, "Helpers", SPEECH_FILE) };
}

describe.runIf(process.platform === "darwin")(
  "the speech helper, built as packaging builds it",
  () => {
    it("is universal, carries both usage strings in its own Info.plist, and imports only what it should", () => {
      const helpers = tempDir("speech-");
      buildSpeech(helpers);
      const file = join(helpers, SPEECH_FILE);
      execFileSync("/usr/bin/lipo", [file, "-verify_arch", "arm64", "x86_64"]);
      const binary = readFileSync(file, "latin1");
      for (const text of [SPEECH_ID, ...Object.values(USAGE_STRINGS)])
        expect(binary).toContain(`<string>${text}</string>`);
      checkSpeechImports(
        execFileSync("/usr/bin/otool", ["-L", "-arch", "all", file], { encoding: "utf8" }),
        execFileSync("/usr/bin/nm", ["-arch", "all", "-um", file], { encoding: "utf8" }),
      );
    });

    it("answers --probe with one line, and does nothing without a mode", () => {
      const helpers = tempDir("speech-");
      buildSpeech(helpers);
      const file = join(helpers, SPEECH_FILE);
      const probe = spawnSync(file, ["--probe"], { encoding: "utf8", timeout: 30_000 });
      expect(probe.status, probe.stderr).toBe(0);
      expect(probeLine(probe.stdout), probe.stdout).toBe(true);
      for (const args of [[], ["--listen", "--probe"], ["listen"], ["--help"]]) {
        const run = spawnSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        expect(run.status, args.join(" ")).toBe(2);
        expect(run.stdout).toBe("");
      }
    });
  },
);

describe.runIf(process.platform === "darwin")("an app signed ad hoc with the speech helper", () => {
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

  it("stops before signing anything that is not accounted for", () => {
    const cases: [string, (contents: string) => void, RegExp][] = [
      [
        "a helper nobody staged",
        (c) => copyFileSync("/usr/bin/true", join(c, "Helpers", "Other")),
        /Helpers: Other/,
      ],
      [
        "a second executable",
        (c) => copyFileSync("/usr/bin/true", join(c, "MacOS", "Other")),
        /MacOS: Other/,
      ],
      [
        "a loose file in Frameworks",
        (c) => copyFileSync("/usr/bin/true", join(c, "Frameworks", "lib.dylib")),
        /Frameworks: lib\.dylib/,
      ],
      ["plug-ins", (c) => mkdirSync(join(c, "PlugIns")), /Contents: PlugIns/],
    ];
    for (const [name, add, message] of cases) {
      const { app: bundle, helper } = app();
      add(join(bundle, "Contents"));
      expect(() => signAdHoc(bundle, [HAPTICS_FILE, SPEECH_FILE]), name).toThrow(message);
      // Nothing was signed: the helper still has only the linker's signature.
      expect(entitlementKeys(helper, "arm64"), name).toEqual([]);
    }
    const { app: bundle } = app();
    expect(() => signAdHoc(bundle, [HAPTICS_FILE, SPEECH_FILE, "ClawtrateConsole"])).toThrow(
      /Helpers \(missing\): ClawtrateConsole/,
    );
  });
});
