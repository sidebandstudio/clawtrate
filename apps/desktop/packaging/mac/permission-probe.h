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

// macOS asks in a window of its own. System Settings would cover it, and while it waits there unseen
// macOS drops the next permission the app asks for, so the app never gets on that page's list. The
// window's own button opens the same page. Screen Recording is asked for once, and then there is none.
static BOOL macOSAsks(void) {
    for (int look = 0; look < 15; look++) {
        usleep(100000);
        NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
        for (NSDictionary *window in list) {
            pid_t owner = [window[(__bridge NSString *)kCGWindowOwnerPID] intValue];
            if (![bundleOf(owner) isEqualToString:@"com.apple.accessibility.universalAccessAuthWarn"]) continue;
            // One from before can lie under other windows.
            [[NSRunningApplication runningApplicationWithProcessIdentifier:owner] activateWithOptions:0];
            return YES;
        }
    }
    return NO;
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
            } else if (command == 'r' && missing && !CGPreflightScreenCaptureAccess()) {
                CGRequestScreenCaptureAccess();
                pane = @"Privacy_ScreenCapture";
            }
            if (pane && !macOSAsks()) {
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
