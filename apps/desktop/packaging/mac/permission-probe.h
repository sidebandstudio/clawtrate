// The capture owner checks access on every action. Only an explicit setup command takes a frame.
#pragma once
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <poll.h>
#import <unistd.h>
#import "own-window.h"

extern const char *unavailable(CGDirectDisplayID display);

static const char *check(CGDirectDisplayID display) {
    const char *blocked = unavailable(display);
    if (blocked && strcmp(blocked, "recording")) return blocked;
    return AXIsProcessTrusted() ? blocked : "accessibility";
}

// Query only app identity and accessibility roles. Never read prompt text or operate its controls.
static id attribute(id element, CFStringRef name) {
    CFTypeRef value = NULL;
    AXUIElementRef item = (__bridge AXUIElementRef)element;
    if (!item || CFGetTypeID(item) != AXUIElementGetTypeID()) return nil;
    if (AXUIElementCopyAttributeValue(item, name, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

static BOOL approvalAgent(NSString *bundle) {
    return [bundle isEqualToString:@"com.apple.UserNotificationCenter"] ||
        [bundle isEqualToString:@"com.apple.SecurityAgent"] ||
        [bundle isEqualToString:@"com.apple.coreservices.uiagent"];
}

static BOOL approvalWindow(id window, BOOL settings) {
    id subrole = attribute(window, kAXSubroleAttribute);
    if ([subrole isEqual:(__bridge NSString *)kAXSystemDialogSubrole]) return YES;
    return settings && ([subrole isEqual:(__bridge NSString *)kAXDialogSubrole] ||
        [attribute(window, kAXRoleAttribute) isEqual:(__bridge NSString *)kAXSheetRole]);
}

static BOOL needsPerson(void) {
    id system = CFBridgingRelease(AXUIElementCreateSystemWide());
    AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)system, 0.2);
    id app = attribute(system, kAXFocusedApplicationAttribute);
    pid_t pid;
    NSString *bundle = nil;
    if (app && CFGetTypeID((__bridge CFTypeRef)app) == AXUIElementGetTypeID() &&
        AXUIElementGetPid((__bridge AXUIElementRef)app, &pid) == kAXErrorSuccess)
        bundle = [NSRunningApplication runningApplicationWithProcessIdentifier:pid].bundleIdentifier;
    if (approvalAgent(bundle)) return YES;
    BOOL settings = [bundle isEqualToString:@"com.apple.systempreferences"];
    // Spotlight's panel has a system dialog's subrole, and a bot opens apps with it.
    BOOL spotlight = [bundle isEqualToString:@"com.apple.Spotlight"];
    if (!spotlight && approvalWindow(attribute(app, kAXFocusedWindowAttribute), settings)) return YES;
    // A Settings sheet can own the focused control while the ordinary window remains focused.
    if (settings) {
        id focus = attribute(app, kAXFocusedUIElementAttribute);
        if (approvalWindow(attribute(focus, kAXTopLevelUIElementAttribute), YES)) return YES;
    }
    return approvalAgent(NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
}

static void finishSetup(const char *status) {
    puts(status);
    fflush(stdout);
    exit(0);
}

// macOS can show its own confirmation on the first direct capture. Ask while the
// person is at Settings. Only the status of this one frame leaves this process.
API_AVAILABLE(macos(15.0))
static void prepareCapture(CGDirectDisplayID display) {
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
        completionHandler:^(SCShareableContent *content, NSError *error) {
        SCDisplay *screen = nil;
        for (SCDisplay *item in content.displays) if (item.displayID == display) screen = item;
        if (error || !screen) finishSetup(check(display) ?: "failed");
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:screen excludingWindows:@[]];
        SCStreamConfiguration *config = [SCStreamConfiguration new];
        config.width = config.height = 16;
        config.showsCursor = NO;
        const char *blocked = check(display);
        if (blocked) finishSetup(blocked);
        struct pollfd parent = {.fd = STDIN_FILENO, .events = POLLIN};
        if (poll(&parent, 1, 0)) exit(1);
        [SCScreenshotManager captureImageWithFilter:filter configuration:config
            completionHandler:^(CGImageRef image, NSError *failure) {
            finishSetup(check(display) ?: (image && !failure ? "ready" : "failed"));
        }];
    }];
    dispatch_main();
}

static int probe(void) {
    int command;
    while ((command = getchar()) != EOF) {
        @autoreleasepool {
            if (answerInput(command)) continue;
            CGDirectDisplayID display = CGMainDisplayID();
            const char *blocked = check(display);
            if (command == 'i' && !blocked && needsPerson()) blocked = "dialog";
            if (command == 's' && !blocked) {
                if (@available(macOS 15.0, *)) prepareCapture(display);
            }
            const char *state = blocked ?: "ready";
            NSString *pane = nil;
            // Only at a person's press. Asking is what puts Clawtrate on that page's list, and
            // either can be asked for while the other is still missing.
            BOOL missing = !strcmp(state, "accessibility") || !strcmp(state, "recording");
            if (command == 'a' && missing && !AXIsProcessTrusted()) {
                AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)
                    @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES});
                pane = @"Privacy_Accessibility";
            } else if (command == 'r' && missing) {
                // Accessibility can still be missing when Screen Recording is already on.
                if (!CGPreflightScreenCaptureAccess()) CGRequestScreenCaptureAccess();
                pane = @"Privacy_ScreenCapture";
            }
            if (pane) {
                NSString *settings = @"x-apple.systempreferences:com.apple.preference.security?";
                [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:[settings stringByAppendingString:pane]]];
            }
            puts(state);
            fflush(stdout);
            if ((command != '?' && command != 'i') || strcmp(state, "ready")) break;
        }
    }
    return 0;
}
