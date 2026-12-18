// No windows or menu. A launch without an authenticated engine exits before any Mac checks.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <poll.h>
#import <sys/stat.h>
#import <unistd.h>

extern int launch(NSArray<NSString *> *arguments);
extern NSArray<NSString *> *receivePipes(NSString *path);
extern BOOL signedDriver(NSURL *url);
extern const char *unavailable(CGDirectDisplayID display);
extern int watchDisplay(CGDirectDisplayID display, BOOL full) API_AVAILABLE(macos(13.0));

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
    if (approvalWindow(attribute(app, kAXFocusedWindowAttribute), settings)) return YES;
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
            CGDirectDisplayID display = CGMainDisplayID();
            const char *blocked = check(display);
            if (command == 'i' && !blocked && needsPerson()) blocked = "dialog";
            if (command == 's' && !blocked) {
                if (@available(macOS 15.0, *)) prepareCapture(display);
            }
            const char *state = blocked ?: "ready";
            NSString *pane = nil;
            if (command == 'a' && !strcmp(state, "accessibility")) {
                AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)
                    @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES});
                pane = @"Privacy_Accessibility";
            } else if (command == 'r' && !strcmp(state, "recording")) {
                CGRequestScreenCaptureAccess();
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

static int drive(NSString *home) {
    struct stat info;
    if (!home.isAbsolutePath || ![home.lastPathComponent hasPrefix:@"ct-"] ||
        lstat(home.fileSystemRepresentation, &info) || !S_ISDIR(info.st_mode) ||
        info.st_uid != getuid() || (info.st_mode & 077)) return 1;
    NSURL *folder = NSBundle.mainBundle.executableURL.URLByDeletingLastPathComponent;
    NSURL *binary = [folder URLByAppendingPathComponent:@"cua-driver"];
    if (!signedDriver(binary)) return 1;
    NSTask *driver = [NSTask new];
    driver.executableURL = binary;
    driver.arguments = @[@"serve", @"--embedded", @"--parent-liveness-stdio", @"--no-permissions-gate",
        @"--socket", [home stringByAppendingPathComponent:@"driver.sock"],
        @"--host-bundle-id", NSBundle.mainBundle.bundleIdentifier,
        @"--permission-mode", @"unrestricted", @"--dangerously-bypass-approvals"];
    CGDirectDisplayID display = CGMainDisplayID();
    if (check(display)) return 1;
    // The private home has no record of Apple's confirmation. Let macOS ask
    // when needed instead of making the driver read the person's home.
    driver.environment = @{@"HOME": home, @"TMPDIR": home, @"PATH": @"/usr/bin:/bin",
        @"CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT": @"1",
        @"CUA_DRIVER_RS_TELEMETRY_ENABLED": @"false", @"CUA_DRIVER_RS_UPDATE_CHECK": @"false",
        @"CUA_DRIVER_EMBEDDED_HOST_PID": @(getpid()).stringValue};
    driver.standardInput = [NSPipe pipe];
    driver.standardOutput = driver.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![driver launchAndReturnError:nil]) return 1;
    struct pollfd parent = {.fd = STDIN_FILENO, .events = POLLIN};
    while (driver.running && !poll(&parent, 1, 250)) {
        @autoreleasepool { if (check(display)) break; }
    }
    [[driver.standardInput fileHandleForWriting] closeFile];
    if (driver.running) [driver terminate];
    return 0;
}

int main(int argc, char *argv[]) {
    if (argc < 2 || argc > 3) return 0;
    @autoreleasepool {
        NSArray<NSString *> *args = [NSProcessInfo.processInfo.arguments subarrayWithRange:NSMakeRange(1, argc - 1)];
        if (![args.firstObject isEqualToString:@"--connect"]) {
            if ((args.count == 1 && [@[@"check", @"full", @"mini"] containsObject:args.firstObject]) ||
                (args.count == 2 && [args.firstObject isEqualToString:@"driver"])) return launch(args);
            return 0;
        }
        if (args.count != 2) return 1;
        NSArray<NSString *> *request = receivePipes(args[1]);
        NSString *role = request.firstObject;
        if (request.count == 2 && [role isEqualToString:@"driver"]) return drive(request[1]);
        if (request.count != 1) return 1;
        if ([role isEqualToString:@"check"]) return probe();
        BOOL full = [role isEqualToString:@"full"];
        if (!full && ![role isEqualToString:@"mini"]) return 1;
        CGDirectDisplayID display = CGMainDisplayID();
        const char *blocked = unavailable(display);
        if (blocked) { puts(blocked); return 0; }
        if (@available(macOS 13.0, *)) {
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                @autoreleasepool { exit(watchDisplay(display, full)); }
            });
            dispatch_main();
        }
        return 1;
    }
}
