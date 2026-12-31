// Clawtrate's own windows are only for the person. Before any input, this answers whether it
// would land in Clawtrate. It reads each window's owner, layer and place. Never its title or pixels.
#pragma once
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <libproc.h>
#import "own-window-rule.h"
#import "sharing-sessions.h"

static NSString *programOf(pid_t pid) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (pid <= 0 || proc_pidpath(pid, path, sizeof(path)) <= 0) return nil;
    return [NSString stringWithUTF8String:path].stringByResolvingSymlinksInPath;
}

// The app this helper is packaged in, with a slash at the end. Nil for a helper on its own.
static NSString *ownApp(void) {
    NSString *contents = programOf(getpid()).stringByDeletingLastPathComponent.stringByDeletingLastPathComponent;
    NSString *app = contents.stringByDeletingLastPathComponent;
    if (![contents.lastPathComponent isEqualToString:@"Contents"] || ![app.pathExtension isEqualToString:@"app"])
        return nil;
    return [app stringByAppendingString:@"/"];
}

// Every copy of Clawtrate counts, by its identifier, and so does the app around this helper.
// The driver's cursor window lets a press through, so it is never the answer.
static Owner ownerOf(pid_t pid) {
    NSString *program = programOf(pid);
    if (!program || [program.lastPathComponent isEqualToString:@"cua-driver"]) return OwnerUnknown;
    NSString *bundle = [NSRunningApplication runningApplicationWithProcessIdentifier:pid].bundleIdentifier;
    NSString *app = ownApp();
    return [bundle hasPrefix:@"dev.clawtrate."] || (app && [program hasPrefix:app]) ? OwnerClawtrate : OwnerOther;
}

static id valueOf(id element, CFStringRef name, AXError *error) {
    CFTypeRef value = NULL;
    AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)element, 0.5);
    *error = AXUIElementCopyAttributeValue((__bridge AXUIElementRef)element, name, &value);
    return CFBridgingRelease(value);
}

// NSWorkspace needs a run loop to notice a new front app, and this helper has none. 0 if unknown.
static pid_t frontApp(void) {
    ProcessSerialNumber front;
    pid_t pid;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    return GetFrontProcess(&front) || GetProcessPID(&front, &pid) ? 0 : pid;
#pragma clang diagnostic pop
}

// The app with the keyboard. A panel such as Spotlight can hold it while another app stays in front.
// 0 if macOS doesn't say: some browsers never answer.
static pid_t focusedApp(void) {
    AXError error;
    pid_t pid;
    id app = valueOf(CFBridgingRelease(AXUIElementCreateSystemWide()), kAXFocusedApplicationAttribute, &error);
    return !error && app && CFGetTypeID((__bridge CFTypeRef)app) == AXUIElementGetTypeID() &&
        !AXUIElementGetPid((__bridge AXUIElementRef)app, &pid) ? pid : 0;
}

static Owner focusOwner(void) {
    AXError error;
    pid_t pid = focusedApp();
    if (pid) return ownerOf(pid);
    // The app in front can still say one of its windows has the keyboard.
    pid = frontApp();
    Owner front = ownerOf(pid);
    if (front != OwnerOther) return front;
    valueOf(CFBridgingRelease(AXUIElementCreateApplication(pid)), kAXFocusedWindowAttribute, &error);
    return error ? OwnerUnknown : front;
}

static Owner menuBarOwner(void) {
    // A front app without menus of its own leaves the last app's in the bar.
    NSRunningApplication *menus = NSWorkspace.sharedWorkspace.menuBarOwningApplication;
    if (menus && ownerOf(menus.processIdentifier) == OwnerClawtrate) return OwnerClawtrate;
    return ownerOf(frontApp());
}

static BOOL number(NSDictionary *window, CFStringRef key, double *value) {
    id item = window[(__bridge NSString *)key];
    if (![item isKindOfClass:NSNumber.class]) return NO;
    *value = [item doubleValue];
    return YES;
}

// Whether the app this helper is packaged in started it.
static BOOL fromApp = NO;

// Front to back. Empty unless every window can be placed.
static NSMutableData *screenWindows(void) {
    NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    NSMutableData *windows = [NSMutableData data];
    NSMutableDictionary<NSNumber *, NSNumber *> *owners = [NSMutableDictionary dictionary];
    for (NSDictionary *item in list) {
        double identifier, pid, layer;
        CGRect place;
        NSDictionary *bounds = item[(__bridge NSString *)kCGWindowBounds];
        if (!number(item, kCGWindowNumber, &identifier) || !number(item, kCGWindowLayer, &layer) || !bounds ||
            !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &place)) return nil;
        NSNumber *owner = @(OwnerUnknown);
        if (number(item, kCGWindowOwnerPID, &pid))
            owner = owners[@(pid)] ?: (owners[@(pid)] = @(ownerOf(pid)));
        ScreenWindow window = {identifier, owner.intValue, layer,
            place.origin.x, place.origin.y, place.size.width, place.size.height, owner.intValue ? (int)pid : 0};
        [windows appendBytes:&window length:sizeof(window)];
    }
    return windows;
}

// The window behind a menu bar item can belong to a system process. Its own app still knows its place.
static BOOL addMenuBarItems(NSMutableData *windows) {
    NSMutableSet<NSNumber *> *apps = [NSMutableSet setWithObject:@(getppid())];
    for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:@"dev.clawtrate.desktop"])
        [apps addObject:@(app.processIdentifier)];
    for (NSNumber *pid in apps) {
        if (ownerOf(pid.intValue) != OwnerClawtrate) continue;
        AXError error;
        id bar = valueOf(CFBridgingRelease(AXUIElementCreateApplication(pid.intValue)), kAXExtrasMenuBarAttribute, &error);
        if (error == kAXErrorNoValue || error == kAXErrorAttributeUnsupported) continue;
        if (error || !bar) return NO;
        NSArray *items = valueOf(bar, kAXChildrenAttribute, &error);
        if (error || ![items isKindOfClass:NSArray.class]) return NO;
        for (id item in items) {
            CGPoint origin;
            CGSize size;
            id place = valueOf(item, kAXPositionAttribute, &error);
            if (error || !AXValueGetValue((__bridge AXValueRef)place, kAXValueCGPointType, &origin)) return NO;
            id extent = valueOf(item, kAXSizeAttribute, &error);
            if (error || !AXValueGetValue((__bridge AXValueRef)extent, kAXValueCGSizeType, &size)) return NO;
            // An item takes a press over the full height of the bar.
            ScreenWindow window = {0, OwnerClawtrate, MENU_BAR_ITEM_LAYER,
                origin.x, 0, size.width, 2 * origin.y + size.height, pid.intValue};
            [windows replaceBytesInRange:NSMakeRange(0, 0) withBytes:&window length:sizeof(window)];
        }
    }
    return YES;
}

// The window macOS would give a press here, which can lie under others that let it through. 0 if none.
static uint32_t hitAt(double x, double y) {
    // Without an application object AppKit finds no window at any point.
    [NSApplication sharedApplication].activationPolicy = NSApplicationActivationPolicyProhibited;
    // AppKit measures up from the bottom of the main display. The driver measures down from its top.
    NSPoint point = NSMakePoint(x, CGDisplayBounds(CGMainDisplayID()).size.height - y);
    NSInteger target = [NSWindow windowNumberAtPoint:point belowWindowWithWindowNumber:0];
    return target > 0 && target <= UINT32_MAX ? (uint32_t)target : 0;
}

// `hit`: the window this is about.
static const char *pressAt(double x, double y, uint32_t *hit) {
    uint32_t target = *hit = hitAt(x, y);
    NSMutableData *windows = screenWindows();
    if (!target || !windows.length) return "unknown";
    BOOL menuBar = inMenuBar(windows.bytes, windows.length / sizeof(ScreenWindow), x, y);
    if (menuBar && !addMenuBarItems(windows)) return "unknown";
    return mayPress(windows.bytes, windows.length / sizeof(ScreenWindow), x, y, target,
        menuBar ? menuBarOwner() : OwnerOther) ? "clear" : "clawtrate";
}

static const char *keyFocus(void) {
    NSData *windows = screenWindows();
    Owner focus = focusOwner();
    if (!windows.length || focus == OwnerUnknown) return "unknown";
    return mayType(windows.bytes, windows.length / sizeof(ScreenWindow), focus) ? "clear" : "clawtrate";
}

// Whether this is the driver packaged beside this helper.
static BOOL packagedDriver(pid_t pid) {
    NSString *app = ownApp(), *program = programOf(pid);
    return app && [program hasPrefix:app] && [program.lastPathComponent isEqualToString:@"cua-driver"];
}

// How often each kind of press and the scroll were used so far, how often the pointer moved, and the
// seconds since any input, by a person or a program. macOS keeps these for the whole login. Never a
// key, a place or an app.
static void inputUse(void) {
    const CGEventSourceStateID all = kCGEventSourceStateCombinedSessionState;
    const CGEventType kinds[] = {kCGEventKeyDown, kCGEventLeftMouseDown, kCGEventRightMouseDown,
        kCGEventOtherMouseDown, kCGEventScrollWheel};
    // With a button held, macOS counts a move as a drag of that button.
    const CGEventType moves[] = {kCGEventMouseMoved, kCGEventLeftMouseDragged,
        kCGEventRightMouseDragged, kCGEventOtherMouseDragged};
    uint32_t moved = 0;
    for (size_t i = 0; i < sizeof(kinds) / sizeof(*kinds); i++)
        printf("%u ", CGEventSourceCounterForEventType(all, kinds[i]));
    for (size_t i = 0; i < sizeof(moves) / sizeof(*moves); i++)
        moved += CGEventSourceCounterForEventType(all, moves[i]);
    printf("%u %.3f ", moved, CGEventSourceSecondsSinceLastEventType(all, kCGAnyInputEventType));
}

#import "front-window.h"
#import "person-dialog.h"

// `k` asks about a key. `p` and a point in screen points ask about a press. `f` asks whether the
// driver is in front. `u` asks how much the keyboard and mouse were used, and how many screen
// sharing sessions are open. `w`, how many points and each of them is the last question before an
// input: which windows are in front, which one macOS would give a press at each point, 0 unless `p`
// says clear of it, and then the same as `u`, in one answer. Only Clawtrate itself may ask that. NO for
// anything else.
static BOOL answerInput(int command) {
    double x, y;
    uint32_t hit;
    if (command == 'k') puts(keyFocus());
    else if (command == 'p') puts(scanf("%lf %lf%*c", &x, &y) == 2 ? pressAt(x, y, &hit) : "unknown");
    else if (command == 'f') puts(packagedDriver(frontApp()) ? "driver" : "other");
    else if (command == 'w') { if (!fromApp || !answerLast()) return NO; }
    else if (command == 'u') { inputUse(); sharingSessions(); }
    else return NO;
    fflush(stdout);
    return YES;
}

// The app's own way in. `i` asks before a bot's input whether a dialog waits for the person.
static int answerInputs(void) {
    int command;
    while ((command = getchar()) != EOF) {
        @autoreleasepool {
            if (command == 'i') {
                puts(personAnswer());
                fflush(stdout);
            } else if (!answerInput(command)) return 1;
        }
    }
    return 0;
}
