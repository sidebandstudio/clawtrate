// The default probe reads no windows or pixels. The app requests a separate stream for its view.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <IOKit/IOKitLib.h>
#import <unistd.h>

static BOOL boolean(id value) {
    return [value isKindOfClass:NSNumber.class] &&
           CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID();
}

BOOL unlocked(void) {
    io_registry_entry_t root = IORegistryGetRootEntry(kIOMainPortDefault);
    if (!root) return NO;
    id users = CFBridgingRelease(IORegistryEntryCreateCFProperty(root, CFSTR("IOConsoleUsers"), NULL, 0));
    IOObjectRelease(root);
    if (![users isKindOfClass:NSArray.class] || !getuid()) return NO;
    NSDictionary *active = nil;
    for (id user in users) {
        if (![user isKindOfClass:NSDictionary.class]) return NO;
        id console = user[@"kCGSSessionOnConsoleKey"];
        if (!boolean(console) || ![console boolValue]) continue;
        if (active) return NO;
        active = user;
    }
    id uid = active[@"kCGSSessionUserIDKey"];
    id login = active[@"kCGSessionLoginDoneKey"];
    id locked = active[@"CGSSessionScreenIsLocked"];
    // The active login normally omits the lock flag while unlocked.
    return [uid isKindOfClass:NSNumber.class] && [uid unsignedIntValue] == getuid()
        && boolean(login) && [login boolValue] && (!locked || (boolean(locked) && ![locked boolValue]));
}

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
