import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkHelperImports, COMPUTER_APP } from "../packaging/computer.ts";
import { APP_ID } from "../src/main/identity.ts";

const native = (name: string) =>
  readFileSync(join(import.meta.dirname, "../packaging/mac", name), "utf8");

it("#3348: the background Mac host uses Clawtrate’s privacy identity without claiming links or files", () => {
  const plist = native("engine-host.plist");
  expect(plist).toContain(`<key>CFBundleIdentifier</key><string>${APP_ID}</string>`);
  expect(plist).toContain("<key>CFBundleVersion</key><string>0.0.1</string>");
  expect(plist).toContain("<key>LSBackgroundOnly</key><true/>");
  expect(plist).toContain("<key>LSUIElement</key><true/>");
  expect(plist).not.toMatch(
    /CFBundleURLTypes|CFBundleDocumentTypes|UT(Ex|Im)portedTypeDeclarations/,
  );
});

it("#3348: the staged Mac host launches a new instance of its own bundle and exits on a manual launch", () => {
  expect(COMPUTER_APP).toBe("lib/staged.noindex/Clawtrate.app");
  const peer = native("engine-peer.m");
  expect(peer).toMatch(
    /createsNewApplicationInstance = YES;.*openApplicationAtURL:NSBundle.mainBundle.bundleURL/s,
  );
  expect(peer).toContain(
    "config.activates = config.addsToRecentItems = config.promptsUserIfNeeded = NO;",
  );
  const main = native("engine-host.m").split("int main(")[1]!;
  expect(main).toMatch(/if \(argc < 2 .*?\) return 0;/);
  expect(main).toMatch(/receivePipes\(.*return probe\(\)/s);
  expect(peer).toMatch(/if \(!engineParent\(\)\) return 1;.*if \(!unlocked\(\)\)/s);
});

it("#3348: the Mac helper imports only code-signing APIs from Security", () => {
  const symbols = " (undefined) external _SecCodeCheckValidity (from Security)\n";
  expect(() => checkHelperImports(symbols)).not.toThrow();
  for (const name of [
    "SecItemAdd",
    "SecItemCopyMatching",
    "SecItemUpdate",
    "SecItemDelete",
    "SecKeychainOpen",
  ]) {
    expect(() =>
      checkHelperImports(symbols + " (undefined) external _" + name + " (from Security)"),
    ).toThrow();
  }
  for (const name of ["engine-host.m", "engine-peer.m", "console.m", "preview.m"]) {
    expect(native(name)).not.toMatch(/keychain|SecItem|SecAccessControl|dlsym|dlopen/i);
  }
});

it("#3348: only the embedded child can ask macOS for confirmation in its private home", () => {
  const source = native("engine-host.m");
  const launch = source.slice(source.indexOf("static int drive("), source.indexOf("int main("));
  expect(source.match(/CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT/g)).toHaveLength(1);
  expect(launch).toMatch(
    /if \(check\(display\)\) return 1;.*driver\.environment = @\{@"HOME": home, @"TMPDIR": home,.*@"CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT": @"1".*launchAndReturnError/s,
  );
  expect(launch).toContain('@"serve", @"--embedded"');
  expect(launch).not.toMatch(/NSHomeDirectory|ScreenCaptureApprovals/);
});

it("#3348: only the bot input probe checks dialog focus, without reading or answering prompts", () => {
  const source = native("engine-host.m");
  const guard = source.slice(
    source.indexOf("static id attribute("),
    source.indexOf("static void finishSetup("),
  );
  expect(source).toContain(`command == 'i' && !blocked && needsPerson()`);
  expect(source.match(/needsPerson\(\)/g)).toHaveLength(1);
  expect(guard).toContain("com.apple.UserNotificationCenter");
  expect(guard).toContain("com.apple.SecurityAgent");
  expect(guard).toContain("kAXFocusedApplicationAttribute");
  expect(guard).toContain("kAXSystemDialogSubrole");
  expect(guard).toMatch(/return settings && .*kAXDialogSubrole.*kAXSheetRole/s);
  expect(guard).toMatch(
    /com\.apple\.systempreferences.*if \(settings\).*kAXTopLevelUIElementAttribute/s,
  );
  expect(guard).not.toMatch(
    /kAX(Title|Value|Description)|PerformAction|SetAttributeValue|Prompt|RequestAccess/,
  );
});

it("#3348: a separate setup command captures a single small frame and returns only status", () => {
  const source = native("engine-host.m");
  const setup = source.slice(
    source.indexOf("static void prepareCapture("),
    source.indexOf("static int probe("),
  );
  expect(source).toMatch(
    /command == 's' && !blocked.*@available\(macOS 15\.0, \*\)\) prepareCapture\(display\)/s,
  );
  expect(setup).toContain("config.width = config.height = 16;");
  expect(setup.match(/captureImageWithFilter:/g)).toHaveLength(1);
  expect(setup).toMatch(
    /check\(display\).*poll\(&parent.*captureImageWithFilter:.*finishSetup\(check\(display\)/s,
  );
  expect(setup).not.toMatch(/base64|JPEG|PNG|writeTo|NSLog|printf|puts\(/);
});
