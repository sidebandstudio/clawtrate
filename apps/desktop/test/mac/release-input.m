// No access to actual input. Change the stand-in Mac's state as each release is prepared.
#import <CoreGraphics/CoreGraphics.h>
#import <stdio.h>
#import <stdlib.h>
#import <string.h>

static const char *scenario;
static unsigned char posted;
static bool down[130], physical[130], locked, denied;
static bool mode(const char *name) { return !strcmp(scenario, name); }

static CGEventRef fake(unsigned char code) {
    posted = code;
    return (CGEventRef)&posted;
}

static CGEventRef fakeMouseRelease(CGEventType type, CGPoint at, CGMouseButton button) {
    if (type != kCGEventLeftMouseUp || button != kCGMouseButtonLeft || at.x != 9 || at.y != 7) abort();
    return fake(128);
}

static bool held(CGEventSourceStateID source, unsigned char code) {
    return source == kCGEventSourceStateCombinedSessionState ? down[code] : physical[code];
}

static void prepared(CGEventFlags flags) {
    if (flags != kCGEventFlagMaskShift) abort();
    if (mode("press")) physical[posted] = true;
    if (mode("lock")) locked = true;
    if (mode("deny")) denied = true;
    if (mode("up")) down[posted] = false;
}

static void post(void) {
    putchar(posted);
    if (!mode("stuck")) down[posted] = false;
    if (mode("between")) locked = true;
}

#define unlocked() (!locked)
#define AXIsProcessTrusted() (!denied)
#define CGEventSourceButtonState(source, button) held(source, (button) == kCGMouseButtonLeft ? 128 : 129)
#define CGEventSourceKeyState(source, key) held(source, key)
#define CGEventSourceFlagsState(source) kCGEventFlagMaskShift
#define CGEventCreate(source) fake(0)
#define CGEventGetLocation(cursor) CGPointMake(9, 7)
#define CGEventCreateMouseEvent(source, type, at, button) fakeMouseRelease(type, at, button)
#define CGEventCreateKeyboardEvent(source, code, down) ((down) ? NULL : fake(code))
#define CGEventSetFlags(event, flags) prepared(flags)
#define CGEventPost(tap, event) post()
#undef CFRelease
#define CFRelease(event) ((void)(event))
#import "../../packaging/mac/release-input.h"

int main(int argc, char **argv) {
    scenario = argc > 1 ? argv[1] : "";
    // The person holds Shift and the right button. The bot holds Command, Tab and the left button.
    down[56] = down[129] = physical[56] = physical[129] = true;
    down[48] = down[55] = down[128] = true;
    return releaseInput();
}
