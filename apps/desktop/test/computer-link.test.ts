import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { checkRetirement } from "./mac/retire-host.ts";
import { checkComputerProof } from "../packaging/computer-proof.ts";
import { packagedMac } from "../../../packages/engine/src/mac/packaged.ts";
import {
  buildEngineLink,
  buildLinkModule,
  checkLinkImports,
  checkLinkModule,
  LINK_FILE,
  LINK_MODULE,
} from "../packaging/computer-link.ts";

const source = join(import.meta.dirname, "../packaging/mac");
const fixture = join(import.meta.dirname, "mac");
const read = (name: string) => readFileSync(join(source, name), "utf8");
const digest = createHash("sha256").update("engine").digest("hex");

/** The rules on which installed app is used, built to run on files and lists the test makes. */
function linkPolicy() {
  const dir = tempDir("link-policy-");
  const test = join(dir, "policy");
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-fobjc-arc",
    "-Wall",
    "-Werror",
    "-O2",
    "-framework",
    "Foundation",
    join(fixture, "link-policy.m"),
    "-o",
    test,
  ]);
  return { dir, test };
}

it("#3348: a Mac engine with or without Link stays idle, including beside an older staged package", () => {
  const lib = tempDir("link-off-");
  const node = join(lib, "node"),
    entry = join(lib, "engine.mjs");
  const launched = join(lib, "launched");
  const older = join(lib, "staged.noindex", "Clawtrate.app", "Contents", "MacOS");
  expect(packagedMac("darwin", node, entry)).toEqual({});
  writeFileSync(
    join(lib, LINK_FILE),
    `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(launched)},'yes')`,
    { mode: 0o755 },
  );
  expect(packagedMac("darwin", node, entry)).toEqual({});
  mkdirSync(older, { recursive: true });
  for (const file of ["Clawtrate", "cua-driver"])
    writeFileSync(join(older, file), "", { mode: 0o755 });
  expect(packagedMac("darwin", node, entry)).toEqual({});
  expect(packagedMac("linux", node, entry)).toEqual({});
  expect(existsSync(launched)).toBe(false);
});

it("#3348: a running Mac app's invitation cannot pass to a replacement at the same path", () => {
  const program = read("engine-link.m");
  expect(program).toContain("engine, prepare, wake, desktop");
  expect(program).toContain("installed(raw) && selectRecipient(raw)");
  expect(program).toContain("if (connection->recipient) return !connection->recipient.terminated;");
  expect(program).toContain("runningApplicationWithProcessIdentifier:pid");
  expect(program).toContain('stringWithFormat:@"--computer-link=%s", marker');
  const channel = read("link-channel.c");
  expect(channel).toMatch(/checks->installed\(.*marker = open\(/s);
  expect(channel).toContain("checks->wake(checks->context, offer + strlen(root) + 1)");
});

it("#3348: both ends require a signed peer from the same user and remain disabled at startup", () => {
  const program = read("engine-link.m");
  const module = read("link-module.m");
  const trust = read("link-trust.h");
  expect(program).toMatch(/!linkEnabled .*return 1;.*offerLink/s);
  expect(program).toMatch(
    /pid == getppid\(\).*signedGuest\(.*@NODE_ID.*serving\(.*matchingEngine\(.*unlocked\(\)/s,
  );
  expect(program).toMatch(
    /SecStaticCodeCheckValidity.*kSecCSStrictValidate.*kSecCSCheckAllArchitectures.*supportsLink\(info, @APP_ID\)/s,
  );
  expect(program).toContain("config.allowsRunningApplicationSubstitution = NO;");
  expect(program).toContain(
    "config.activates = config.addsToRecentItems = config.promptsUserIfNeeded = NO;",
  );
  expect(program).toContain("signedPeerProcess(fd, @APP_ID, &pid)");
  expect(program).toContain("matchingDesktop(expected, path, connection->recipient, peer)");
  expect(module).toContain("signedPeer(fd, @LINK_ID)");
  expect(module).toMatch(/linkEnabled && getuid\(\).*signedGuest\(.*@APP_ID/s);
  expect(trust).toMatch(/getpeereid.*uid != getuid\(\).*LOCAL_PEERTOKEN.*kSecGuestAttributeAudit/s);
  for (const code of [
    program,
    module,
    trust,
    read("link-channel.c"),
    read("link-policy.h"),
    read("first-app.h"),
    read("app-archive.h"),
  ])
    expect(code).not.toMatch(
      /AF_INET|NSAppleScript|NSTask|posix_spawn|CGEvent|AXUIElement|ScreenCapture|cua-driver|system\s*\(/,
    );
});

it("#3348: only the serving parent can request a first install at the fixed Mac destination", () => {
  const source = read("engine-link.m");
  expect(source).toMatch(
    /!linkEnabled.*#if LINK_ENABLED\s+if \(argc == 2\) return firstUse.*#endif.*argc != 1/s,
  );
  const mode = source.slice(
    source.indexOf("static int firstUse"),
    source.indexOf("static bool wake"),
  );
  expect(mode).toMatch(
    /!connected\(connection\).*?!parent\(connection\).*?"--inspect".*?blocked\(\).*?inspectDesktop.*?return 0;.*?"--install"/s,
  );
  expect(mode).toMatch(
    /\.permitted.*engine\(connection\).*inspectDesktop\(connection\).*?"missing".*?\.trusted.*?trusted\(url\)/s,
  );
  expect(mode).toContain(".available = ^BOOL { return !blocked(); }");
  expect(source).toMatch(
    /static const char \*blocked\(void\).*?!unlocked\(\).*?!CGDisplayIsActive\(screen\).*?CGDisplayIsAsleep\(screen\)/s,
  );
  expect(mode).toContain(
    'installFirstApp(3, @"/Applications", @APP_ID, @INSTALL_VERSION, arch, &checks)',
  );
  expect(mode).not.toMatch(/offerLink|openApplication|openURL|launch|argv|getenv/);
  expect(source).toMatch(
    /kSecCSStrictValidate.*kSecCSCheckAllArchitectures.*kSecCSCheckNestedCode.*kSecCSNoNetworkAccess/s,
  );
  expect(source).toMatch(
    /onlyDesktop\(.*uniqueDesktop\(path\).*access\("\/Applications", W_OK \| X_OK\).*?"missing"/s,
  );
});

it("#3348: the connection can import only code verification from Security", () => {
  const allowed = "_SecCodeCheckValidity (from Security)";
  expect(() => checkLinkImports(allowed)).not.toThrow();
  expect(() => checkLinkImports("")).toThrow("unexpected security imports");
  expect(() => checkLinkImports(allowed + "\n_SecItemCopyMatching (from Security)")).toThrow(
    "unexpected security imports",
  );
  expect(() => buildEngineLink("unused", "linux-x64", null, digest)).toThrow("matching engine");
  expect(() => buildEngineLink("unused", "darwin-x64", "invalid", digest)).toThrow(
    "valid release team",
  );
});

it("#3348: only the staged Mac connection may retire a signed background copy", () => {
  const program = read("engine-link.m");
  expect(program).toMatch(
    /static const char \*inspectDesktop.*?#if LINK_ENABLED.*?if \(!retireEngineHosts\(pathOf\(getpid\(\)\).*?verifiedProgram\(node, @NODE_ID\).*?verifiedProgram\(bundle, @APP_ID\).*?connected\(connection\).*?engine\(connection\).*?return "failed";\s+#endif.*?onlyDesktop\(.*?uniqueDesktop\(path\)/s,
  );
  expect(program).toContain("kSecCSCheckNestedCode | kSecCSNoNetworkAccess");
  expect(read("retire-host.h")).not.toMatch(
    /NSWorkspace|NSTask|posix_spawn|\b(?:unlink|remove|exec|system)\w*\s*\(|SecItem/,
  );
});

it.skipIf(process.platform === "win32")(
  "#3348: a private invitation needs a receipt and closes on Stop, timeout or either exit",
  () => {
    // Keep the Unix socket address short even when the runner's temporary path is long.
    const dir = tempDir("ct-link-", "/tmp");
    const test = join(dir, "channel");
    execFileSync("cc", [
      "-std=gnu17",
      "-DLINK_ENABLED=0",
      "-O2",
      join(source, "link-channel.c"),
      join(fixture, "link-channel.c"),
      "-o",
      test,
    ]);
    const inbox = join(dir, "inbox");
    execFileSync(test, [inbox], { cwd: dir, timeout: 15_000 });
    expect(readdirSync(inbox)).toEqual([]);
  },
  20_000,
);

it.runIf(process.platform === "darwin")(
  "#3348: only the serving sibling, matching release and one compatible installed desktop qualify",
  () => {
    const { dir, test } = linkPolicy();
    execFileSync(test, [dir, digest], { cwd: dir });
  },
  20_000,
);

it.runIf(process.platform === "darwin")(
  "#4270: a second copy, and one outside Applications, each get an answer, and any other refusal keeps its own",
  () => {
    const { dir, test } = linkPolicy();
    execFileSync(test, [dir], { cwd: dir });
    // The answer names a refusal the two rules made. It never makes one, or takes one back.
    expect(read("engine-link.m")).toMatch(
      /if \(!uniqueDesktop\(path\) \|\| \(!path && !missing\)\)\s+return whyRefused\(folders, knownDesktops\(\), runningDesktops\(\)\);/,
    );
  },
  20_000,
);

it("#4747: no app this account could install, and one from before bots used a Mac, each get an answer", () => {
  const program = read("engine-link.m");
  // Only an app that is certainly ours is called too old. The installer still needs "missing".
  expect(program).toMatch(
    /static NSDictionary \*verifiedInfo.*?if \(!verifiedProgram\(url, @APP_ID\)\) return nil;/s,
  );
  expect(program).toContain(
    'if (!path) return !access("/Applications", W_OK | X_OK) ? "missing" : "absent";',
  );
  expect(program).toContain(
    'if (!trusted(app)) return beforeLink(verifiedInfo(app), @APP_ID) ? "old" : "failed";',
  );
});

it.runIf(process.platform === "darwin")(
  "#3348: retiring a verified Mac helper survives interruption and keeps rollback usable",
  checkRetirement,
  30_000,
);

it.runIf(process.platform === "darwin")(
  "#3348: a full paired view waits for fresh display evidence and drops delayed or empty samples",
  () => {
    const dir = tempDir("paired-frame-");
    const test = join(dir, "frames");
    execFileSync("/usr/bin/xcrun", [
      "clang",
      "-fobjc-arc",
      "-Wall",
      "-Werror",
      "-framework",
      "Foundation",
      join(fixture, "paired-frame.m"),
      "-o",
      test,
    ]);
    execFileSync(test, [], { cwd: dir, timeout: 8000 });
  },
  20_000,
);

it.runIf(process.platform === "darwin")(
  "#4582: a bot can type in Spotlight, and every prompt for a person still stops it",
  () => {
    const test = join(tempDir("person-dialog-"), "dialog");
    execFileSync("/usr/bin/xcrun", [
      "clang",
      "-fobjc-arc",
      "-Wall",
      "-Werror",
      // The header's other checks aren't called here.
      "-Wno-unused-function",
      "-mmacosx-version-min=12.0",
      "-framework",
      "AppKit",
      "-framework",
      "ApplicationServices",
      "-framework",
      "ScreenCaptureKit",
      join(fixture, "person-dialog.m"),
      "-o",
      test,
    ]);
    execFileSync(test, [], { timeout: 8000 });
  },
  20_000,
);

it.runIf(process.platform === "darwin")(
  "#7298: the helper lets go only at the current pointer and spares physical and released keys",
  () => {
    const test = join(tempDir("release-input-"), "release");
    execFileSync("/usr/bin/xcrun", [
      "clang",
      "-fobjc-arc",
      "-Wall",
      "-Werror",
      "-mmacosx-version-min=12.0",
      "-framework",
      "CoreGraphics",
      join(fixture, "release-input.m"),
      "-o",
      test,
    ]);
    const release = (scenario: string, ...codes: number[]) => {
      const result = spawnSync(test, [scenario], { input: Buffer.from(codes), timeout: 8000 });
      return { status: result.status, posted: [...result.stdout] };
    };
    expect(release("", 128)).toEqual({ status: 0, posted: [128] });
    expect(release("", 129)).toEqual({ status: 1, posted: [] });
    expect(release("", 48, 56, 55)).toEqual({ status: 1, posted: [48, 55] });
    expect(release("", 0, 36)).toEqual({ status: 0, posted: [] });
    expect(release("", 55, 128)).toEqual({ status: 1, posted: [] });
    expect(release("", 48, 55, 56, 58, 59, 0)).toEqual({ status: 1, posted: [] });
    for (const code of [48, 128]) {
      for (const change of ["press", "lock", "deny"])
        expect(release(change, code)).toEqual({ status: 1, posted: [] });
      expect(release("up", code)).toEqual({ status: 0, posted: [] });
      expect(release("stuck", code)).toEqual({ status: 1, posted: [code] });
    }
    expect(release("between", 48, 55)).toEqual({ status: 1, posted: [48] });
  },
  20_000,
);

it.runIf(process.platform === "darwin")(
  "#4626: the helper says how much the keyboard and mouse were used in counts and seconds alone",
  () => {
    const test = join(tempDir("input-use-"), "use");
    execFileSync("/usr/bin/xcrun", [
      "clang",
      "-fobjc-arc",
      "-Wall",
      "-Werror",
      // The header's other answers aren't asked for here.
      "-Wno-unused-function",
      "-mmacosx-version-min=12.0",
      "-framework",
      "AppKit",
      "-framework",
      "ApplicationServices",
      join(fixture, "input-use.m"),
      "-o",
      test,
    ]);
    const says = (env = {}) =>
      execFileSync(test, [], { encoding: "utf8", input: "u", timeout: 8000, env });
    // The last one is the number of open screen sharing sessions (#4830).
    expect(says()).toBe("31 7 2 1 480 1234 1.250 2\n");
    expect(says({ NO_ASSERTIONS: "1" })).toBe("31 7 2 1 480 1234 1.250 -\n");
  },
  20_000,
);

it.runIf(process.platform === "darwin")(
  "#3348: the paired permission checks and preview compile on both Mac architectures",
  () => {
    // Exercise the code omitted from ordinary builds without creating a capture program.
    const paired = ["-DLINK_ENABLED=1", '-DAPP_ID="test.desktop"', '-DTEAM_REQUIREMENT="never"'];
    for (const [arch, build] of [
      ["arm64", paired],
      ["x86_64", paired],
      ["arm64", []],
    ] as const)
      execFileSync("/usr/bin/xcrun", [
        "clang",
        "-fobjc-arc",
        "-Wall",
        "-Werror",
        "-fsyntax-only",
        "-arch",
        arch,
        "-mmacosx-version-min=12.0",
        ...build,
        join(source, "console.m"),
        join(source, "preview.m"),
      ]);
  },
  30_000,
);

it.runIf(process.platform === "darwin")(
  "#3348: both Mac targets check the installed app without carrying an installer",
  () => {
    const folder = tempDir("link-trial-");
    const kind = "engine-darwin";
    const commit = "a".repeat(40);
    const team = "ABCDE12345";
    const origin = "https://trial.test";
    const version = "0.1.0-beta.20260101.1";
    const request = { format: 1, mode: "computer-use-proof", kind, commit, version, origin };
    const proof = checkComputerProof(
      { kind, platform: "darwin", commit, team, sessionTeam: team },
      {
        CLAWTRATE_MAC_COMPUTER_PROOF: "1",
        CLAWTRATE_MAC_PROOF_ORIGIN: origin,
        CLAWTRATE_ENGINE_FEED_URL: origin + "/engine/feed.json",
        CLAWTRATE_ENGINE_VERSION: version,
        CLAWTRATE_COMMIT: commit,
      },
      Buffer.from(JSON.stringify(request) + "\n"),
    );
    for (const target of ["darwin-arm64", "darwin-x64"] as const) {
      const program = join(folder, target);
      buildEngineLink(program, target, team, digest, proof);
      const arch = execFileSync("/usr/bin/lipo", ["-archs", program], { encoding: "utf8" });
      expect(arch.trim()).toBe(target === "darwin-arm64" ? "arm64" : "x86_64");
      const bytes = readFileSync(program);
      for (const value of [digest, "--inspect"]) expect(bytes.includes(value), value).toBe(true);
      for (const value of [version, origin, "--install", "_archive_read_open_fd"])
        expect(bytes.includes(value), value).toBe(false);
    }
  },
  30_000,
);

it.runIf(process.platform === "darwin")(
  "#3348: compile both bare Mac executables and load only the universal desktop module",
  () => {
    const app = tempDir("link-load-");
    const helpers = join(app, "Contents", "Helpers");
    for (const target of ["darwin-arm64", "darwin-x64"] as const) {
      const program = join(app, target);
      buildEngineLink(program, target, null, digest);
      const arch = execFileSync("/usr/bin/lipo", ["-archs", program], { encoding: "utf8" });
      expect(arch.trim()).toBe(target === "darwin-arm64" ? "arm64" : "x86_64");
      const bytes = readFileSync(program);
      expect(bytes.includes(digest)).toBe(true);
      expect(bytes.includes("--install")).toBe(false);
      expect(bytes.includes("--inspect")).toBe(false);
      expect(bytes.includes("retired.noindex")).toBe(false);
    }
    buildLinkModule(helpers, null);
    expect(readdirSync(helpers)).toEqual([LINK_MODULE]);
    const before = process.getActiveResourcesInfo().sort();
    checkLinkModule(app);
    expect(process.getActiveResourcesInfo().sort()).toEqual(before);
  },
  30_000,
);
