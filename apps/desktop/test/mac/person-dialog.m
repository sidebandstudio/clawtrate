// Made-up apps and windows only. Never asks macOS what is on the screen.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import "../../packaging/mac/own-window.h"

// Handles to processes that don't exist. Only the answers below give them a meaning.
enum { APP = 900001, WINDOW, CONTROL, SHEET, FRONT };
static NSString *focused, *front, *windowSubrole, *sheetRole;

@interface TestApp : NSObject
@property NSString *bundleIdentifier;
@property pid_t processIdentifier;
+ (TestApp *)runningApplicationWithProcessIdentifier:(pid_t)pid;
@end
@implementation TestApp
+ (TestApp *)runningApplicationWithProcessIdentifier:(pid_t)pid {
    TestApp *app = [TestApp new];
    app.processIdentifier = pid;
    app.bundleIdentifier = pid == APP ? focused : front;
    return app;
}
@end
@interface TestWorkspace : NSObject
@property (class, readonly) TestWorkspace *sharedWorkspace;
@property (readonly) TestApp *frontmostApplication;
- (BOOL)openURL:(NSURL *)url;
@end
@implementation TestWorkspace
+ (TestWorkspace *)sharedWorkspace { return [TestWorkspace new]; }
- (TestApp *)frontmostApplication { return [TestApp runningApplicationWithProcessIdentifier:FRONT]; }
- (BOOL)openURL:(NSURL *)url { abort(); }
@end

static AXError testAttribute(AXUIElementRef element, CFStringRef name, CFTypeRef *value) {
    pid_t pid = 0;
    AXUIElementGetPid(element, &pid);
    BOOL (^asks)(CFStringRef) = ^(CFStringRef other) { return (BOOL)CFEqual(name, other); };
    pid_t next = asks(kAXFocusedApplicationAttribute) ? APP
        : pid == APP && asks(kAXFocusedWindowAttribute) ? WINDOW
        : pid == APP && asks(kAXFocusedUIElementAttribute) ? CONTROL
        : pid == CONTROL && asks(kAXTopLevelUIElementAttribute) ? SHEET : 0;
    NSString *text = pid == WINDOW && asks(kAXSubroleAttribute) ? windowSubrole
        : pid == SHEET && asks(kAXRoleAttribute) ? sheetRole : nil;
    *value = next ? (CFTypeRef)AXUIElementCreateApplication(next) : CFBridgingRetain(text);
    return *value ? kAXErrorSuccess : kAXErrorNoValue;
}

#define NSRunningApplication TestApp
#define NSWorkspace TestWorkspace
#define AXUIElementCopyAttributeValue testAttribute
#import "../../packaging/mac/permission-probe.h"

const char *unavailable(CGDirectDisplayID display) { return NULL; }

int main(void) {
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
    return 0;
}
