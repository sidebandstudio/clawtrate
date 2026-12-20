// The default probe reads no windows or pixels. The app requests a separate stream for its view.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import "console-user.h"

const char *unavailable(CGDirectDisplayID display) {
    if (!unlocked()) return "locked";
    if (!display || display != CGMainDisplayID() || !CGDisplayIsActive(display) ||
        CGDisplayIsAsleep(display)) return "display";
    if (!CGPreflightScreenCaptureAccess()) return "recording";
    return NULL;
}

#ifndef ENGINE_HOST
extern int watchDisplay(CGDirectDisplayID display, BOOL full) API_AVAILABLE(macos(13.0));

int main(int argc, char *argv[]) {
    @autoreleasepool {
        CGDirectDisplayID display = CGMainDisplayID();
        const char *blocked = unavailable(display);
        if (blocked || argc == 1) puts(blocked ?: "ready");
        else if (@available(macOS 13.0, *)) {
            if (argc != 2 || (strcmp(argv[1], "full") && strcmp(argv[1], "mini"))) return 1;
            BOOL full = !strcmp(argv[1], "full");
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                @autoreleasepool { exit(watchDisplay(display, full)); }
            });
            dispatch_main();
        } else return 1;
    }
    return 0;
}
#endif
