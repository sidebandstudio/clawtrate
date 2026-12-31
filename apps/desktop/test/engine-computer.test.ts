import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const native = (name: string) =>
  readFileSync(join(import.meta.dirname, "../packaging/mac", name), "utf8");

it("#3348: the Mac host checks its parent and exits on a manual launch", () => {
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

it("#3348: the native Mac computer code never accesses the keychain", () => {
  for (const name of [
    "engine-host.m",
    "engine-peer.m",
    "console.m",
    "preview.m",
    "console-user.h",
    "engine-link.m",
    "link-channel.c",
    "link-channel.h",
    "link-trust.h",
    "link-policy.h",
    "link-module.m",
    "permission-probe.h",
    "person-dialog.h",
    "paired-frame.h",
    "own-window.h",
    "front-window.h",
    "release-input.h",
    "sharing-sessions.h",
    "own-window-rule.h",
  ]) {
    expect(native(name)).not.toMatch(/keychain|SecItem|SecAccessControl|dlsym|dlopen/i);
  }
});

it("#3348: paired checks and previews require the signed parent even in a build with hosting", () => {
  const consoleSource = native("console.m");
  expect(consoleSource).toMatch(
    /getppid\(\).*MacOS\/Clawtrate.*signedGuest\(.*kSecGuestAttributePid.*@APP_ID.*getppid\(\) == parent/s,
  );
  expect(consoleSource).toMatch(
    /if \(paired\).*#if LINK_ENABLED.*if \(!desktopParent\(\)\) return 1;.*return probe\(\);.*#else\s+return 1;.*CGMainDisplayID\(\)/s,
  );
  expect(consoleSource).toContain("watchDisplay(display, full, paired)");
  const preview = native("preview.m");
  expect(preview).toMatch(/if \(!includeApp\).*app\.processID == parent.*addObject:app/s);
  expect(consoleSource).toContain("if (includeApp) return check(display);");
  expect(native("permission-probe.h")).toContain("AXIsProcessTrusted()");
  expect(preview).toMatch(/while \(getchar.*previewBlocked\(display, includeApp\).*puts\(blocked/s);
  expect(preview).toContain("if (includeApp && full) output.paired = [PairedFrame new]");
  expect(preview).toMatch(/SCStreamFrameInfoDisplayTime.*receive:frame idle:NO sampled:sampled/s);
  expect(preview).toMatch(/while \(getchar.*after:mach_absolute_time\(\).*: output.frame/s);
});

it("#3348: Apple's Stop stays available without encoding a viewer frame for the bot", () => {
  const consoleSource = native("console.m");
  expect(consoleSource).toMatch(
    /if \(!desktopParent\(\)\) return 1;.*session = paired && !strcmp\(role, "session"\).*previewBlocked\(display, paired\).*if \(session\) exit\(watchSession\(display\)\)/s,
  );
  const preview = native("preview.m");
  expect(preview).toContain("return captureDisplay(display, NO, YES, YES);");
  expect(preview).toMatch(/SCStreamErrorUserStopped\)\s*_exit\(2\)/);
  expect(preview).toMatch(/if \(self.statusOnly\) return;\s*@autoreleasepool/s);
  expect(preview).toMatch(
    /startCaptureWithCompletionHandler:.*if \(failure\) exit\(1\);.*if \(statusOnly\) dispatch_semaphore_signal/s,
  );
  expect(preview).toMatch(
    /while \(getchar.*if \(statusOnly\).*previewBlocked\(display, YES\).*continue;.*NSString \*frame/s,
  );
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
  const guard = native("person-dialog.h");
  const source = native("permission-probe.h");
  expect(source).toContain(`command == 'i' && !blocked && needsPerson()`);
  expect(source.match(/needsPerson\(\)/g)).toHaveLength(1);
  // The app's own engine asks the same, in every build: no signature is needed for it.
  expect(native("own-window.h")).toMatch(/if \(command == 'i'\) \{\s+puts\(personAnswer\(\)\);/);
  expect(native("own-window.h")).toContain('#import "person-dialog.h"');
  expect(guard).not.toContain("LINK_ENABLED");
  // A helper without a run loop never hears from it that another app came forward.
  expect(guard).not.toMatch(/NSWorkspace\./);
  expect(guard).toContain("com.apple.UserNotificationCenter");
  expect(guard).toContain("com.apple.SecurityAgent");
  expect(guard).toContain("kAXFocusedApplicationAttribute");
  expect(guard).toContain("kAXSystemDialogSubrole");
  expect(guard).toMatch(/return settings && .*kAXDialogSubrole.*kAXSheetRole/s);
  expect(guard).toMatch(
    /com\.apple\.systempreferences.*if \(settings\).*kAXTopLevelUIElementAttribute/s,
  );
  // The programs that only ask, and no other: a bot may use the Wi-Fi menu.
  expect(guard.match(/@"com\.apple\.[\w.]+": @"\w+"/g)).toEqual([
    '@"com.apple.SecurityAgent": @"SecurityAgent"',
    '@"com.apple.UserNotificationCenter": @"UserNotificationCenter"',
    '@"com.apple.coreservices.uiagent": @"CoreServicesUIAgent"',
    '@"com.apple.accessibility.universalAccessAuthWarn": @"universalAccessAuthWarn"',
    '@"com.apple.LocalAuthentication.UIAgent": @"coreautha"',
    '@"com.apple.CoreLocationAgent": @"CoreLocationAgent"',
    '@"com.apple.NetAuthAgent": @"NetAuthAgent"',
  ]);
  // The windows on the screen by owner, level, place and whether they can be seen alone.
  expect(new Set(guard.match(/kCGWindow(?!List)\w+/g))).toEqual(
    new Set(["kCGWindowOwnerPID", "kCGWindowBounds", "kCGWindowLayer", "kCGWindowAlpha"]),
  );
  expect(guard).not.toMatch(
    /kAX(Title|Value(?!CG)|Description)|PerformAction|SetAttributeValue|Prompt|RequestAccess/,
  );
});

it("#4657: macOS is asked for a permission only by the command a person's press sends, and only for one that is missing", () => {
  const source = native("permission-probe.h");
  const asks = source.slice(source.indexOf("NSString *pane = nil;"), source.indexOf("if (pane)"));
  expect(asks).toMatch(
    /command == 'a' && missing && !AXIsProcessTrusted\(\).*AXTrustedCheckOptionPrompt: @YES.*command == 'r' && missing && !CGPreflightScreenCaptureAccess\(\).*CGRequestScreenCaptureAccess\(\)/s,
  );
  // Nowhere else in the helper.
  expect(source.match(/CGRequestScreenCaptureAccess|TrustedCheckOptionPrompt/g)).toHaveLength(2);
  expect(native("console.m")).not.toMatch(/CGRequestScreenCaptureAccess|TrustedCheckOptionPrompt/);
});

/** The one part of the check that reads the input itself: how often, and how long ago. */
const countsOf = (source: string) => {
  const from = source.indexOf("static void inputUse(void) {");
  expect(from).toBeGreaterThan(0);
  return source.slice(from, source.indexOf("\n}\n", from) + 3);
};

it("#4192: the check before input reads where windows are, never what they say, and operates nothing", () => {
  const source = native("own-window.h");
  const guard = source.replace(countsOf(source), "");
  expect(guard).not.toMatch(
    /kCGWindowName|kCGWindowOwnerName|CGWindowListCreateImage|ScreenCapture|kAX(Title|Value|Description)Attribute|PerformAction|SetAttributeValue|CGEvent|Prompt|RequestAccess|NSLog|printf/,
  );
  expect(guard).toContain('hasPrefix:@"dev.clawtrate."');
  // Both the app's own engine and the installed app ask the same question.
  expect(native("console.m")).toMatch(
    /if \(!paired && role && !strcmp\(role, "input"\)\) \{\s+fromApp = appParent\(\);\s+return answerInputs\(\);/,
  );
  expect(native("permission-probe.h")).toContain("if (answerInput(command)) continue;");
});

it("#7298: only the app can ask for releases, with no press or input monitoring", () => {
  expect(native("console.m")).toMatch(
    /!paired && role && !strcmp\(role, "release"\).*appParent\(\) && unlocked\(\) && AXIsProcessTrusted\(\) \? releaseInput\(\) : 1/s,
  );
  const release = native("release-input.h");
  expect(release).not.toMatch(/MouseDown|KeyDown|TapCreate|RequestAccess|printf|NSLog/);
  expect(release).toContain("CGEventCreateKeyboardEvent(NULL, code, false)");
  expect(release).toContain("CGEventGetLocation(cursor)");
});

it("#4626: what the person does is only counted, never which key, where or in which app", () => {
  const counts = countsOf(native("own-window.h"));
  // Every call in it. Making, sending, watching or reading an event would add one.
  const calls = counts.match(/\b(?!for\b|sizeof\b)\w+(?=\()/g);
  expect(new Set(calls)).toEqual(
    new Set([
      "inputUse",
      "printf",
      "CGEventSourceCounterForEventType",
      "CGEventSourceSecondsSinceLastEventType",
    ]),
  );
  expect(counts).not.toMatch(/\[NS|\[\w+ \w|@"|kAX/);
  expect(counts.match(/printf\("[^"]*"/g)).toEqual(['printf("%u "', 'printf("%u %.3f "']);
});

it("#7296: of the windows in front the helper says only numbers, never a title or an app's name", () => {
  const front = native("front-window.h");
  // Every format it prints, and nothing that is no number.
  expect(front.match(/(?:printf|puts)\("[^"]*"/g)).toEqual([
    'printf("-"',
    'printf("~"',
    'printf("%d %lld %u %u"',
    'printf(";%u %.0f %.0f %.0f %.0f %d"',
  ]);
  // Nothing of Clawtrate's own is ever where an input may go, asked as late as the rest.
  expect(front).toMatch(
    /clear = !strcmp\(pressAt\(x\[i\], y\[i\], &hit\), "clear"\);\s+printf\(i \? " %u" : "%u", clear \? hit : 0\);/,
  );
  expect(front).toContain("if (!mayType(all, count, ownerOf(app))) keyboard = -1;");
  expect(front.match(/kAX\w+/g)).toEqual([
    "kAXFocusedWindowAttribute",
    "kAXPositionAttribute",
    "kAXValueCGPointType",
    "kAXSizeAttribute",
    "kAXValueCGSizeType",
  ]);
  expect(front).not.toMatch(/@"|kCGWindow|CGEvent|bundleIdentifier|localizedName|programOf/);
  // The routines it calls read no title either, and say nothing by themselves.
  const helper = native("own-window.h");
  const called = [
    "focusedApp",
    "frontApp",
    "screenWindows",
    "packagedDriver",
    "valueOf",
    "hitAt",
    "pressAt",
  ];
  for (const name of called) {
    const from = helper.search(new RegExp(`^static [^\\n]*\\b${name}\\(`, "m"));
    expect(from, name).toBeGreaterThan(0);
    const body = helper.slice(from, helper.indexOf("\n}\n", from));
    expect(body, name).not.toMatch(/Name\b|Title|printf|puts|NSLog/);
  }
  // Windows, points and use in one answer: nothing is asked in between.
  expect(front).toMatch(
    /windowsInFront\(\);\s+putchar\('\|'\);.*pressAt.*putchar\('\|'\);\s+inputUse\(\);\s+sharingSessions\(\);/s,
  );
});

it("#7296: only the app the helper is packaged in is told which windows are in front, on both ways in", () => {
  expect(native("own-window.h")).toContain(
    "else if (command == 'w') { if (!fromApp || !answerLast()) return NO; }",
  );
  const console = native("console.m");
  // Nothing else says yes: the signed parent of a paired helper, and that of the app's own.
  expect(console.match(/fromApp = .*;/g)).toEqual(["fromApp = YES;", "fromApp = appParent();"]);
  expect(console).toMatch(/if \(!desktopParent\(\)\) return 1;\s+fromApp = YES;/);
  expect(console).toMatch(
    /static BOOL appParent\(void\) \{\s+#if LINK_ENABLED\s+return desktopParent\(\);\s+#else/,
  );
});

it("#4830: of screen sharing the helper says only how many sessions are open, never whose", () => {
  const sessions = native("sharing-sessions.h");
  expect(sessions.match(/(?:printf|puts)\([^)]*\)/g)).toEqual([
    'puts("-")',
    'printf("%u\\n", sessions)',
  ]);
  expect(sessions.match(/@"[^"]*"/g)).toEqual([
    '@"Process Name"',
    '@"screensharingd"',
    '@"AssertType"',
    '@"PreventSystemSleep"',
  ]);
});

it("#3348: a separate setup command captures a single small frame and returns only status", () => {
  const source = native("permission-probe.h");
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
