import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { stableProgram } from "../../../../packages/engine/src/service.ts";
import { swapLink } from "../../../../packages/engine/src/update.ts";

function originalInfo(early: boolean) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key><string>${early ? "dev.clawtrate.engine.computer" : "dev.clawtrate.desktop"}</string>
    <key>CFBundleName</key><string>Clawtrate</string>
    <key>CFBundleDisplayName</key><string>Clawtrate</string>
    <key>CFBundleExecutable</key><string>Clawtrate</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>${early ? "1" : "0.0.1"}</string>
    <key>LSBackgroundOnly</key><true/>
    <key>LSUIElement</key><true/>
    <key>LSMinimumSystemVersion</key><string>13.5</string>
</dict>
</plist>
`;
}

function fixture() {
  const root = realpathSync(tempDir("retire-engine-"));
  const link = join(root, "0.3.1/lib/ClawtrateLink");
  mkdirSync(join(root, "0.3.1/lib"), { recursive: true });
  writeFileSync(link, "link");
  symlinkSync("0.3.1", join(root, "current"));
  function legacy(version = "0.2.97", early = false) {
    const release = join(root, version);
    const lib = join(release, "lib");
    const stage = join(lib, "staged.noindex");
    const app = join(stage, "Clawtrate.app");
    const retired = join(stage, "retired.noindex");
    const contents = join(app, "Contents");
    const info = join(contents, "Info.plist");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    mkdirSync(join(contents, "_CodeSignature"));
    writeFileSync(
      join(release, "manifest.json"),
      JSON.stringify({ version, target: early ? "darwin-x64" : "darwin-arm64" }),
    );
    writeFileSync(join(lib, "node"), "previous node");
    writeFileSync(join(lib, "engine.mjs"), "previous engine");
    writeFileSync(info, originalInfo(early));
    writeFileSync(join(contents, "MacOS/Clawtrate"), "old helper");
    writeFileSync(join(contents, "MacOS/cua-driver"), "old driver");
    writeFileSync(join(contents, "_CodeSignature/CodeResources"), "old signature");
    return { release, lib, stage, app, retired, info, contents };
  }
  return { root, link, legacy };
}

export function checkRetirement() {
  const bin = join(tempDir("retire-test-"), "fixture");
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-fobjc-arc",
    "-O2",
    "-Wall",
    "-Werror",
    "-framework",
    "Foundation",
    join(import.meta.dirname, "retire-host.m"),
    "-o",
    bin,
  ]);
  const check = (link: string, action = "accept") =>
    execFileSync(bin, [link, action], { encoding: "utf8", timeout: 5000 }).trim();
  {
    const { root, link, legacy } = fixture();
    expect(check(link)).toBe("ready 0");
    const earlier = legacy("0.2.95", true);
    const previous = legacy("0.2.112");
    const elsewhere = join(root, "Clawtrate.app");
    mkdirSync(elsewhere);
    symlinkSync("0.2.112", join(root, "previous"));
    expect(check(link)).toBe("ready 2");
    expect(check(link, "reject")).toBe("ready 0");
    expect(existsSync(elsewhere)).toBe(true);
    expect(readlinkSync(join(root, "current"))).toBe("0.3.1");
    expect(readlinkSync(join(root, "previous"))).toBe("0.2.112");
    for (const item of [earlier, previous]) {
      expect(existsSync(item.app)).toBe(false);
      expect(existsSync(join(item.retired, "Contents/Info.plist"))).toBe(false);
      expect(readFileSync(join(item.retired, "Contents/Retired.plist"), "utf8")).toBe(
        originalInfo(item === earlier),
      );
      expect(readFileSync(join(item.retired, "Contents/MacOS/Clawtrate"), "utf8")).toBe(
        "old helper",
      );
    }
    swapLink(root, "current", "0.2.112");
    const rolled = stableProgram(join(previous.lib, "node"), join(previous.lib, "engine.mjs"));
    expect(rolled.current).toBe(true);
    expect(readFileSync(rolled.node, "utf8")).toBe("previous node");
    expect(readFileSync(rolled.entry, "utf8")).toBe("previous engine");
    expect(existsSync(previous.app)).toBe(false);
    expect(check(link)).toBe("blocked 0"); // no longer serving the active version
    swapLink(root, "current", "0.3.1");
    expect(check(link)).toBe("ready 0");
  }
  {
    const { link, legacy } = fixture();
    const { app, retired } = legacy();
    renameSync(app, retired); // stopped after the first exclusive rename
    expect(check(link, "reject")).toBe("blocked 1");
    expect(check(link)).toBe("ready 1");
    expect(existsSync(join(retired, "Contents/Info.plist"))).toBe(false);
    expect(check(link)).toBe("ready 0");
  }
  for (const action of ["reject", "replace", "compete", "switch"]) {
    const { link, legacy } = fixture();
    const { app, info } = legacy();
    expect(check(link, action), action).toBe("blocked 1");
    expect(existsSync(app)).toBe(true);
    expect(existsSync(info)).toBe(true);
  }
  for (const target of ["0.2.113", "../outside", "retained"]) {
    const { link, root, legacy } = fixture();
    const { app } = legacy("0.2.113");
    symlinkSync(target, join(root, "previous"));
    expect(check(link), target).toBe("blocked 0");
    expect(existsSync(app)).toBe(true);
    expect(readlinkSync(join(root, "previous"))).toBe(target);
  }
  {
    const { root, link, legacy } = fixture();
    const clean = "0.2.130-beta.20261219.1";
    mkdirSync(join(root, clean, "lib"), { recursive: true });
    symlinkSync(clean, join(root, "previous"));
    expect(check(link)).toBe("ready 0");
    const { app } = legacy("0.2.96", true);
    unlinkSync(join(root, "current"));
    expect(check(link)).toBe("blocked 0"); // an incomplete update
    expect(existsSync(app)).toBe(true);
    const standalone = join(root, "clawtrate-engine-0.3.1-darwin-arm64/lib/ClawtrateLink");
    mkdirSync(join(standalone, ".."), { recursive: true });
    writeFileSync(standalone, "link");
    expect(check(standalone)).toBe("ready 0"); // no installed root to manage
    expect(existsSync(app)).toBe(true);
    symlinkSync(join(root, "0.3.1"), join(root, "current"));
    expect(check(link)).toBe("ready 1");
  }
  for (const issue of [
    "extra",
    "link",
    "hard link",
    "wrong metadata",
    "wrong release",
    "wrong package",
    "unexpected active bundle",
    "outside",
  ]) {
    const { root, link, legacy } = fixture();
    const { release, app, info, contents } = legacy();
    if (issue === "extra") writeFileSync(join(contents, "Note.txt"), "keep me");
    if (issue === "link") {
      renameSync(info, join(root, "info"));
      symlinkSync(join(root, "info"), info);
    }
    if (issue === "hard link") linkSync(info, join(root, "info"));
    if (issue === "wrong metadata") writeFileSync(info, originalInfo(true));
    if (issue === "wrong release")
      writeFileSync(join(release, "manifest.json"), '{"target":"darwin-arm64","version":"0.2.96"}');
    if (issue === "wrong package") unlinkSync(join(release, "lib/node"));
    if (issue === "unexpected active bundle") mkdirSync(join(root, "0.3.1/lib/staged.noindex"));
    if (issue === "outside") {
      renameSync(release, join(root, "elsewhere"));
      symlinkSync("elsewhere", release);
    }
    expect(check(link), issue).toBe("blocked 0");
    expect(existsSync(app)).toBe(true);
    expect(existsSync(info)).toBe(true);
  }
}
