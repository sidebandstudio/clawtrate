// The default probe reads no windows or pixels. The app requests a separate stream for its view.
// Before input, `input` reads each window's owner, layer and place. Never its title or pixels.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import "console-user.h"
#import "own-window.h"

const char *unavailable(CGDirectDisplayID display) {
    if (!unlocked()) return "locked";
    if (!display || display != CGMainDisplayID() || !CGDisplayIsActive(display) ||
        CGDisplayIsAsleep(display)) return "display";
    if (!CGPreflightScreenCaptureAccess()) return "recording";
    return NULL;
}

#if LINK_ENABLED
#import "link-trust.h"
#import "permission-probe.h"

// Paired modes belong only to the signed desktop that contains this exact console.
static BOOL desktopParent(void) {
    pid_t parent = getppid();
    NSString *contents = pathOf(getpid()).stringByDeletingLastPathComponent.stringByDeletingLastPathComponent;
    return parent > 1 && getuid() && getuid() == geteuid() &&
        [pathOf(parent) isEqualToString:[contents stringByAppendingPathComponent:@"MacOS/Clawtrate"]] &&
        signedGuest(@{(__bridge NSString *)kSecGuestAttributePid: @(parent)}, @APP_ID) &&
        getppid() == parent;
}
#endif

const char *previewBlocked(CGDirectDisplayID display, BOOL includeApp) {
#if LINK_ENABLED
    if (includeApp) return check(display);
#endif
    return unavailable(display);
}

#ifndef ENGINE_HOST
#import "release-input.h"

extern int watchSession(CGDirectDisplayID display) API_AVAILABLE(macos(13.0));
extern int watchDisplay(CGDirectDisplayID display, BOOL full, BOOL includeApp) API_AVAILABLE(macos(13.0));

// The app's own way in to `input`. A build without a team has no signature to go by, only the path.
static BOOL appParent(void) {
#if LINK_ENABLED
    return desktopParent();
#else
    NSString *app = ownApp();
    return app && [programOf(getppid()) isEqualToString:[app stringByAppendingString:@"Contents/MacOS/Clawtrate"]];
#endif
}

int main(int argc, char *argv[]) {
    @autoreleasepool {
        BOOL paired = argc == 3 && !strcmp(argv[1], "--paired");
        if (paired) {
#if LINK_ENABLED
            if (!desktopParent()) return 1;
            fromApp = YES;
            if (!strcmp(argv[2], "check")) return probe();
#else
            return 1;
#endif
        } else if (argc > 2) return 1;
        const char *role = argc > 1 ? argv[argc - 1] : NULL;
        if (!paired && role && !strcmp(role, "release"))
            return appParent() && unlocked() && AXIsProcessTrusted() ? releaseInput() : 1;
        if (!paired && role && !strcmp(role, "input")) {
            fromApp = appParent();
            return answerInputs();
        }
        BOOL session = paired && !strcmp(role, "session");
        if (role && !session && strcmp(role, "full") && strcmp(role, "mini")) return 1;
        CGDirectDisplayID display = CGMainDisplayID();
        const char *blocked = previewBlocked(display, paired);
        if (blocked || !role) puts(blocked ?: "ready");
        else if (@available(macOS 13.0, *)) {
            BOOL full = !strcmp(role, "full");
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                @autoreleasepool {
                    if (session) exit(watchSession(display));
                    exit(watchDisplay(display, full, paired));
                }
            });
            dispatch_main();
        } else return 1;
    }
    return 0;
}
#endif
