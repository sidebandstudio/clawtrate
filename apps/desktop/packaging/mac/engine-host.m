// No windows or menu. A launch without an authenticated engine exits before any Mac checks.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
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

static int probe(void) {
    int command;
    while ((command = getchar()) != EOF) {
        @autoreleasepool {
            const char *state = check(CGMainDisplayID()) ?: "ready";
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
            if (command != '?' || strcmp(state, "ready")) break;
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
    driver.environment = @{@"HOME": home, @"TMPDIR": home, @"PATH": @"/usr/bin:/bin",
        @"CUA_DRIVER_RS_TELEMETRY_ENABLED": @"false", @"CUA_DRIVER_RS_UPDATE_CHECK": @"false",
        @"CUA_DRIVER_EMBEDDED_HOST_PID": @(getpid()).stringValue};
    driver.standardInput = [NSPipe pipe];
    driver.standardOutput = driver.standardError = NSFileHandle.fileHandleWithNullDevice;
    CGDirectDisplayID display = CGMainDisplayID();
    if (check(display) || ![driver launchAndReturnError:nil]) return 1;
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
