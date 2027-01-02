// Made-up apps and windows only. Never asks macOS what is on the screen.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

// Handles to processes that don't exist. Only the answers below give them a meaning.
enum { APP = 900001, WINDOW, CONTROL, SHEET, FRONT, EDITOR, AGENT, HELPER };
static NSString *focused, *front, *windowSubrole, *sheetRole;
/** A program that may ask. macOS names no identifier for HELPER, only this path. */
static NSString *asking, *path;
static BOOL trusted = YES;
/** How often macOS was asked for a permission. */
static int asked;
/** The process that doesn't answer in time. */
static pid_t quiet;

typedef struct { pid_t app; int layer; double x, y, width, height, alpha; } OnScreen;
/** What is on the screen, front to back. Of the app with the keyboard or in front: a page of System Settings. */
static const OnScreen PAGE[] = {{APP, 0, 200, 100, 715, 625, 1}, {FRONT, 0, 200, 100, 715, 625, 1}};
static const OnScreen *screen = PAGE;
static size_t shown = 2;
/** The window list can't be had. The process that keeps the keyboard to itself, 0 where macOS doesn't say. */
static BOOL blind;
static pid_t secure;
/** Where the control with the keyboard is. Without a size it doesn't say. */
static CGRect control;

/** What was brought forward, and the page opened in System Settings. */
static pid_t forward;
static NSString *opened;

@interface TestApp : NSObject
@property NSString *bundleIdentifier;
@property pid_t processIdentifier;
- (BOOL)activateWithOptions:(NSApplicationActivationOptions)options;
+ (TestApp *)runningApplicationWithProcessIdentifier:(pid_t)pid;
+ (NSArray<TestApp *> *)runningApplicationsWithBundleIdentifier:(NSString *)bundle;
@end
@implementation TestApp
+ (TestApp *)runningApplicationWithProcessIdentifier:(pid_t)pid {
    TestApp *app = [TestApp new];
    app.processIdentifier = pid;
    app.bundleIdentifier = pid == APP ? focused : pid == FRONT ? front : pid == AGENT ? asking : nil;
    return app;
}
+ (NSArray<TestApp *> *)runningApplicationsWithBundleIdentifier:(NSString *)bundle { return @[]; }
- (BOOL)activateWithOptions:(NSApplicationActivationOptions)options {
    forward = self.processIdentifier;
    return YES;
}
@end
@interface TestWorkspace : NSObject
@property (class, readonly) TestWorkspace *sharedWorkspace;
@property (readonly) TestApp *menuBarOwningApplication;
- (BOOL)openURL:(NSURL *)url;
@end
@implementation TestWorkspace
+ (TestWorkspace *)sharedWorkspace { return [TestWorkspace new]; }
- (TestApp *)menuBarOwningApplication { return nil; }
- (BOOL)openURL:(NSURL *)url {
    opened = url.absoluteString;
    return YES;
}
@end

static AXError testAttribute(AXUIElementRef element, CFStringRef name, CFTypeRef *value) {
    pid_t pid = 0;
    AXUIElementGetPid(element, &pid);
    // The one question to macOS itself: which app has the keyboard.
    if (CFEqual(name, kAXFocusedApplicationAttribute) ? quiet == -1 || !focused : quiet && pid == quiet)
        return quiet ? kAXErrorCannotComplete : kAXErrorNoValue;
    BOOL (^asks)(CFStringRef) = ^(CFStringRef other) { return (BOOL)CFEqual(name, other); };
    pid_t next = asks(kAXFocusedApplicationAttribute) ? APP
        : pid == APP && asks(kAXFocusedWindowAttribute) ? WINDOW
        : pid == APP && asks(kAXFocusedUIElementAttribute) ? CONTROL
        : pid == CONTROL && asks(kAXTopLevelUIElementAttribute) ? SHEET : 0;
    NSString *text = pid == WINDOW && asks(kAXSubroleAttribute) ? windowSubrole
        : pid == SHEET && asks(kAXRoleAttribute) ? sheetRole : nil;
    *value = next ? (CFTypeRef)AXUIElementCreateApplication(next) : CFBridgingRetain(text);
    if (pid == CONTROL && control.size.width && asks(kAXPositionAttribute)) *value = AXValueCreate(kAXValueCGPointType, &control.origin);
    if (pid == CONTROL && control.size.width && asks(kAXSizeAttribute)) *value = AXValueCreate(kAXValueCGSizeType, &control.size);
    return *value ? kAXErrorSuccess : kAXErrorNoValue;
}

static CFArrayRef testWindows(CGWindowListOption option, CGWindowID window) {
    if (blind) return NULL;
    NSMutableArray *all = [NSMutableArray array];
    for (size_t i = 0; i < shown; i++) {
        const OnScreen *each = &screen[i];
        // A place macOS leaves out.
        id place = each->width < 0 ? NSNull.null : CFBridgingRelease(CGRectCreateDictionaryRepresentation(
            CGRectMake(each->x, each->y, each->width, each->height)));
        NSMutableDictionary *item = [@{(__bridge NSString *)kCGWindowOwnerPID: @(each->app),
            (__bridge NSString *)kCGWindowLayer: @(each->layer), (__bridge NSString *)kCGWindowAlpha: @(each->alpha),
            (__bridge NSString *)kCGWindowBounds: place} mutableCopy];
        if (place == NSNull.null) [item removeObjectForKey:(__bridge NSString *)kCGWindowBounds];
        [all addObject:item];
    }
    return (CFArrayRef)CFBridgingRetain(all);
}
static int testPath(int pid, void *buffer, uint32_t size) {
    return pid == HELPER && path ? snprintf(buffer, size, "%s", path.UTF8String) : 0;
}
static CFDictionaryRef testSession(void) {
    return (CFDictionaryRef)CFBridgingRetain(secure ? @{@"kCGSSessionSecureInputPID": @(secure)} : @{});
}

static OSErr testFront(ProcessSerialNumber *app) { return front ? noErr : procNotFound; }
static OSStatus testPID(ProcessSerialNumber *app, pid_t *pid) { *pid = focused && [front isEqualToString:focused] ? APP : FRONT; return noErr; }

#define GetFrontProcess testFront
#define GetProcessPID testPID
#define usleep(time) ((void)0)
#define AXIsProcessTrusted() trusted
#define AXIsProcessTrustedWithOptions(options) (asked++, trusted)
#define CGPreflightScreenCaptureAccess() NO
#define CGRequestScreenCaptureAccess() (asked++, NO)
#define CGWindowListCopyWindowInfo testWindows
#define CGSessionCopyCurrentDictionary testSession
#define proc_pidpath testPath
#define NSRunningApplication TestApp
#define NSWorkspace TestWorkspace
#define AXUIElementCopyAttributeValue testAttribute
#import "../../packaging/mac/permission-probe.h"

static BOOL records = YES;
const char *unavailable(CGDirectDisplayID display) { return records ? NULL : "recording"; }

/** A person's press for one permission, sent as the app sends it, with these windows on the screen. */
static void press(char command, const OnScreen *windows, size_t count) {
    int ends[2];
    if (pipe(ends) || write(ends[1], &command, 1) != 1) abort();
    close(ends[1]);
    dup2(ends[0], STDIN_FILENO);
    close(ends[0]);
    clearerr(stdin);
    screen = windows;
    shown = count;
    forward = asked = 0;
    opened = nil;
    probe();
}

/** What a bot in the app's own engine and one in the installed app hear with System Settings showing this. */
static const char *settingsSays(const OnScreen *windows, size_t count, NSString *keyboard, pid_t keeps) {
    screen = windows;
    shown = count;
    focused = keyboard;
    front = @"com.apple.systempreferences";
    secure = keeps;
    BOOL stops = needsPerson();
    const char *said = personAnswer();
    screen = PAGE;
    shown = 2;
    secure = 0;
    return stops == !strcmp(said, "clear") ? "two answers" : said;
}

/** macOS's own question stays in front. System Settings opens only where macOS asks nothing. */
static BOOL pressOpens(char command, NSString *page) {
    const OnScreen editor = {APP, 0, 0, 0, 900, 700, 1}, question = {AGENT, 0, 400, 300, 461, 177, 1};
    const OnScreen covered[] = {editor, question};
    asking = @"com.apple.accessibility.universalAccessAuthWarn";
    press(command, covered, 2);
    if (asked != 1 || forward != AGENT || opened) return NO;
    press(command, covered, 1);
    if (asked != 1 || forward || ![opened hasSuffix:page]) return NO;
    // Another program's question is not the one to wait for.
    asking = @"com.apple.SecurityAgent";
    press(command, covered, 2);
    return asked == 1 && !forward && [opened hasSuffix:page];
}

int main(int argc, char *argv[]) {
    // As measured at Users & Groups > Add User: a window of its own, over the page and without a role.
    const OnScreen page = {APP, 0, 200, 100, 715, 625, 1}, asks = {APP, 0, 427, 255, 260, 315, 1};
    const OnScreen over[] = {asks, page}, under[] = {page, asks};
    if (argc == 2) {
        if (!strcmp(argv[1], "press")) {
            records = NO;
            if (!pressOpens('r', @"?Privacy_ScreenCapture")) return 1;
            trusted = NO;
            return !pressOpens('a', @"?Privacy_Accessibility");
        }
        if (!strcmp(argv[1], "add-user")) return puts(settingsSays(over, 2, @"com.apple.systempreferences", 0)) < 0;
        if (!strcmp(argv[1], "suggestions")) {
            const OnScreen found[] = {{APP, 0, 162, 137, 200, 175, 1}, {APP, 0, 154, 55, 715, 625, 1}};
            control = CGRectMake(162, 107, 200, 28);
            return puts(settingsSays(found, 2, @"com.apple.systempreferences", 0)) < 0;
        }
        if (!strcmp(argv[1], "loading")) {
            quiet = APP;
            focused = front = @"com.apple.systempreferences";
            return puts(personAnswer()) < 0;
        }
        if (!strcmp(argv[1], "page")) return puts(settingsSays(&page, 1, @"com.apple.systempreferences", 0)) < 0;
        // The Accessibility prompt as measured, with another app in front.
        const OnScreen warning[] = {{AGENT, 0, 400, 300, 461, 177, 1}, {APP, 0, 0, 0, 900, 700, 1}};
        screen = warning;
        asking = @"com.apple.accessibility.universalAccessAuthWarn";
        focused = front = @"com.example.editor";
        return strcmp(argv[1], "accessibility") || puts(personAnswer()) < 0;
    }
    NSString *dialog = (__bridge NSString *)kAXSystemDialogSubrole;
    NSString *window = (__bridge NSString *)kAXStandardWindowSubrole;
    NSString *sheet = (__bridge NSString *)kAXSheetRole;
    NSString *app = @"com.example.editor", *spotlight = @"com.apple.Spotlight";
    NSString *settings = @"com.apple.systempreferences", *agent = @"com.apple.UserNotificationCenter";
    struct { const char *name; NSString *focused, *front, *window, *sheet; BOOL person; } cases[] = {
        {"an app's window", app, app, window, nil, NO},
        {"Spotlight over an app", spotlight, app, dialog, nil, NO},
        {"Spotlight over a permission prompt", spotlight, agent, dialog, nil, YES},
        {"a system dialog of any other app", app, app, dialog, nil, YES},
        {"a permission prompt", agent, app, window, nil, YES},
        {"a password prompt behind the keyboard's app", app, @"com.apple.SecurityAgent", window, nil, YES},
        {"Settings", settings, settings, window, nil, NO},
        {"a sheet in Settings", settings, settings, window, sheet, YES},
        {"an app's own sheet", app, app, window, sheet, NO},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); i++) @autoreleasepool {
        focused = cases[i].focused;
        front = cases[i].front;
        windowSubrole = cases[i].window;
        sheetRole = cases[i].sheet;
        if (needsPerson() == cases[i].person) continue;
        fprintf(stderr, "wrong answer for %s\n", cases[i].name);
        return 1;
    }
    // What the app's own engine hears before a bot's input.
    struct { const char *name; NSString *focused, *front, *window, *sheet; pid_t quiet; const char *says; } answers[] = {
        {"an app's window", app, app, window, nil, 0, "clear"},
        {"an app that is slow to answer", app, app, window, nil, WINDOW, "clear"},
        {"an app that never says it has the keyboard", nil, app, window, nil, 0, "clear"},
        {"a program without a bundle", nil, @"", window, nil, 0, "clear"},
        {"a password prompt", @"com.apple.SecurityAgent", app, window, nil, 0, "dialog"},
        {"a password prompt that doesn't say it has the keyboard", nil, @"com.apple.SecurityAgent", window, nil, 0, "dialog"},
        {"a permission prompt, slow to answer", nil, agent, window, nil, -1, "dialog"},
        {"Settings", settings, settings, window, nil, 0, "clear"},
        {"a sheet in Settings", settings, settings, window, sheet, 0, "dialog"},
        {"Settings, slow to say which window", settings, settings, window, nil, APP, "settings"},
        {"Settings, slow to say what it is", settings, settings, window, sheet, SHEET, "settings"},
        {"Settings that doesn't say it has the keyboard", nil, settings, window, nil, 0, "settings"},
        {"no app at all", nil, nil, window, nil, 0, "nobody"},
        {"nobody who answers", nil, nil, window, nil, -1, "nobody"},
    };
    for (size_t i = 0; i < sizeof(answers) / sizeof(*answers); i++) @autoreleasepool {
        focused = answers[i].focused;
        front = answers[i].front;
        windowSubrole = answers[i].window;
        sheetRole = answers[i].sheet;
        quiet = answers[i].quiet;
        const char *said = personAnswer();
        if (!strcmp(said, answers[i].says)) continue;
        fprintf(stderr, "%s for %s\n", said, answers[i].name);
        return 1;
    }
    quiet = 0;
    // No window of these says what it is.
    windowSubrole = sheetRole = nil;
    const OnScreen moved[] = {{APP, 0, 1000, 700, 260, 315, 1}, page}, high[] = {{APP, 8, 427, 255, 260, 315, 1}, page};
    const OnScreen clear[] = {{APP, 0, 200, 100, 715, 625, 0}, page}, tiny[] = {{APP, 0, 200, 100, 4, 4, 1}, page};
    const OnScreen menu[] = {{APP, 101, 300, 200, 180, 200, 1}, page}, others[] = {{EDITOR, 0, 0, 0, 900, 700, 1}, page};
    const OnScreen lost[] = {{APP, 0, 0, 0, -1, 0, 1}, page}, both[] = {lost[0], asks, page};
    const OnScreen behind[] = {{FRONT, 0, 427, 255, 260, 315, 1}, {FRONT, 0, 200, 100, 715, 625, 1}};
    struct { const char *name; const OnScreen *windows; size_t count; NSString *keyboard; pid_t secure; const char *says; } pages[] = {
        {"an ordinary page", &page, 1, settings, 0, "clear"},
        {"the password question over it", over, 2, settings, 0, "dialog"},
        {"the same, drawn below it", under, 2, settings, 0, "dialog"},
        {"the same, moved beside it", moved, 2, settings, 0, "dialog"},
        {"a panel of a higher level", high, 2, settings, 0, "dialog"},
        {"the question with the keyboard in Spotlight", behind, 2, spotlight, 0, "dialog"},
        {"the question, with nobody saying who has the keyboard", behind, 2, nil, 0, "dialog"},
        {"a clear window over a page", clear, 2, settings, 0, "clear"},
        {"a window of a few points", tiny, 2, settings, 0, "clear"},
        {"an open menu", menu, 2, settings, 0, "clear"},
        {"another app's window over it", others, 2, settings, 0, "clear"},
        {"the keyboard kept for a password, and one window", &page, 1, settings, APP, "dialog"},
        {"the keyboard kept by another app", &page, 1, settings, EDITOR, "clear"},
        {"a window without a place", lost, 2, settings, 0, "settings"},
        {"that and the question", both, 3, settings, 0, "dialog"},
        {"no window at all", &page, 0, settings, 0, "settings"},
        {"no window at all, with the keyboard in Spotlight", &page, 0, spotlight, 0, "settings"},
    };
    for (size_t i = 0; i < sizeof(pages) / sizeof(*pages); i++) @autoreleasepool {
        const char *said = settingsSays(pages[i].windows, pages[i].count, pages[i].keyboard, pages[i].secure);
        if (!strcmp(said, pages[i].says)) continue;
        fprintf(stderr, "%s for %s\n", said, pages[i].name);
        return 1;
    }
    // As measured: the suggestions under the search field, the password question and another one.
    const OnScreen home = {APP, 0, 154, 55, 715, 625, 1}, list = {APP, 0, 162, 137, 200, 175, 1};
    const OnScreen adds = {APP, 0, 382, 204, 260, 322, 1}, signs = {APP, 0, 382, 236, 260, 263, 1};
    const OnScreen aside = {APP, 0, 900, 204, 260, 322, 1};
    const OnScreen lists[] = {list, home}, below[] = {home, list}, question[] = {adds, home}, another[] = {signs, home};
    const OnScreen beside[] = {aside, home}, three[] = {list, adds, home};
    const OnScreen unkept[] = {{FRONT, 0, 162, 137, 200, 175, 1}, {FRONT, 0, 154, 55, 715, 625, 1}};
    const CGRect search = {{162, 107}, {200, 28}}, row = {{170, 150}, {180, 24}}, cancel = {{400, 480}, {100, 28}};
    const CGRect apart = {{920, 480}, {100, 28}}, other = {{1200, 20}, {100, 28}}, nothing = {{0, 0}, {0, 0}};
    struct { const char *name; const OnScreen *windows; size_t count; CGRect control; NSString *keyboard; pid_t quiet, secure; const char *says; } seconds[] = {
        {"the suggestions, with the keyboard in the search field", lists, 2, search, settings, 0, 0, "clear"},
        {"the same, drawn below the page", below, 2, search, settings, 0, 0, "clear"},
        {"the same, with a password field", lists, 2, search, settings, 0, APP, "dialog"},
        {"the same, with the keyboard in them", lists, 2, row, settings, 0, 0, "dialog"},
        {"the same, with the keyboard outside System Settings' windows", lists, 2, other, settings, 0, 0, "dialog"},
        {"the same, with nothing said of where the keyboard is", lists, 2, nothing, settings, 0, 0, "dialog"},
        {"the same, silent", lists, 2, search, settings, APP, 0, "settings"},
        {"the same, slow to say where the control is", lists, 2, search, settings, CONTROL, 0, "settings"},
        {"the same, with nobody saying who has the keyboard", unkept, 2, search, nil, -1, 0, "settings"},
        {"the password question, with the keyboard on Cancel", question, 2, cancel, settings, 0, 0, "dialog"},
        {"the same, with the keyboard said to be in the page", question, 2, search, settings, 0, 0, "dialog"},
        {"the same, silent", question, 2, cancel, settings, APP, 0, "dialog"},
        {"the same, moved beside the page", beside, 2, apart, settings, 0, 0, "dialog"},
        {"another question", another, 2, search, settings, 0, 0, "dialog"},
        {"a question and the suggestions", three, 3, search, settings, 0, 0, "dialog"},
    };
    for (size_t i = 0; i < sizeof(seconds) / sizeof(*seconds); i++) @autoreleasepool {
        control = seconds[i].control;
        quiet = seconds[i].quiet;
        const char *said = settingsSays(seconds[i].windows, seconds[i].count, seconds[i].keyboard, seconds[i].secure);
        if (!strcmp(said, seconds[i].says)) continue;
        fprintf(stderr, "%s for %s\n", said, seconds[i].name);
        return 1;
    }
    control = nothing;
    quiet = 0;
    blind = YES;
    if (strcmp(settingsSays(&page, 1, settings, 0), "settings") || strcmp(settingsSays(&page, 1, settings, APP), "dialog")) return 1;
    focused = front = app;
    if (!needsPerson() || strcmp(personAnswer(), "unknown")) return 1;
    blind = NO;
    // Any other app's windows, and a password field in it, stay as they were.
    screen = over;
    shown = 2;
    secure = APP;
    focused = front = @"com.apple.Safari";
    if (needsPerson() || strcmp(personAnswer(), "clear")) return 1;
    // A program that only asks has a window on the screen, and another app is in front with the keyboard.
    secure = 0;
    const OnScreen editor = {APP, 0, 0, 0, 900, 700, 1};
    const OnScreen seen[] = {{AGENT, 0, 400, 300, 461, 177, 1}, editor}, covered[] = {editor, {AGENT, 0, 400, 300, 461, 177, 1}};
    const OnScreen up[] = {{AGENT, 1000, 400, 300, 260, 300, 1}, editor}, second[] = {{AGENT, 8, -1200, 200, 420, 180, 1}, editor};
    const OnScreen hidden[] = {{AGENT, 0, 400, 300, 461, 177, 0}, editor}, point[] = {{AGENT, 8, 0, 0, 1, 1, 1}, editor};
    const OnScreen nowhere[] = {{AGENT, 0, 0, 0, -1, 0, 1}, editor}, named[] = {{HELPER, 0, 400, 300, 461, 177, 1}, editor};
    NSString *warn = @"com.apple.accessibility.universalAccessAuthWarn", *wifi = @"com.apple.wifi.WiFiAgent";
    NSString *warnPath = @"/System/Library/UniversalAccess.framework/universalAccessAuthWarn.app/Contents/MacOS/universalAccessAuthWarn";
    struct { const char *name; const OnScreen *windows; NSString *asking, *path; const char *says; } agents[] = {
        {"the Accessibility prompt", seen, warn, nil, "dialog"},
        {"the same under the app in front", covered, warn, nil, "dialog"},
        {"the same without an identifier", named, nil, warnPath, "dialog"},
        {"another program without one", named, nil, @"/Applications/Editor.app/Contents/MacOS/Editor", "clear"},
        {"a password prompt", up, @"com.apple.SecurityAgent", nil, "dialog"},
        {"a permission prompt on a second display", second, agent, nil, "dialog"},
        {"a question before opening an app", seen, @"com.apple.coreservices.uiagent", nil, "dialog"},
        {"Touch ID", seen, @"com.apple.LocalAuthentication.UIAgent", nil, "dialog"},
        {"the location prompt", seen, @"com.apple.CoreLocationAgent", nil, "dialog"},
        {"a server's password", seen, @"com.apple.NetAuthAgent", nil, "dialog"},
        {"a clear window it keeps", hidden, agent, nil, "clear"},
        {"a window of one point it keeps", point, @"com.apple.coreservices.uiagent", nil, "clear"},
        {"a window of it without a place", nowhere, agent, nil, "unknown"},
        {"a program that does more than ask", seen, wifi, nil, "clear"},
    };
    for (size_t i = 0; i < sizeof(agents) / sizeof(*agents); i++) @autoreleasepool {
        screen = agents[i].windows;
        asking = agents[i].asking;
        path = agents[i].path;
        focused = front = app;
        const char *said = personAnswer();
        if (!strcmp(said, agents[i].says) && needsPerson() == !!strcmp(said, "clear")) continue;
        fprintf(stderr, "%s for %s\n", said, agents[i].name);
        return 1;
    }
    screen = PAGE;
    focused = front = app;
    trusted = NO;
    return strcmp(personAnswer(), "unknown") != 0;
}
