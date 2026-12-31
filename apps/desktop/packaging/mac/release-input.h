#pragma once
// Only after an interrupted driver has exited. The app sends the possible holds of its one
// outstanding action, in release order. No text, coordinates or event stream comes over the pipe.
#import <CoreGraphics/CoreGraphics.h>
#import <stdio.h>
#import <unistd.h>

enum { ReleaseLeft = 128, ReleaseRight = 129 };

static bool releaseHeld(CGEventSourceStateID source, unsigned char code) {
    if (code == ReleaseLeft || code == ReleaseRight)
        return CGEventSourceButtonState(source, code == ReleaseLeft ? kCGMouseButtonLeft : kCGMouseButtonRight);
    return CGEventSourceKeyState(source, code);
}

// Never lift a physical button or key, or post an extra release after the driver let go.
static int releaseInput(void) {
    unsigned char codes[6]; // One key and at most four modifiers. A sixth byte is invalid.
    size_t count = fread(codes, 1, sizeof(codes), stdin);
    if (!count || count == sizeof(codes) || !feof(stdin)) return 1;
    for (size_t i = 0; i < count; i++)
        if (codes[i] > ReleaseRight || (codes[i] >= ReleaseLeft && count != 1)) return 1;
    const CGEventSourceStateID session = kCGEventSourceStateCombinedSessionState;
    const CGEventSourceStateID hardware = kCGEventSourceStateHIDSystemState;
    int unconfirmed = 0;
    for (size_t i = 0; i < count; i++) {
        unsigned char code = codes[i];
        if (!unlocked() || !AXIsProcessTrusted()) return 1;
        if (!releaseHeld(session, code)) continue;
        if (releaseHeld(hardware, code)) {
            unconfirmed = 1;
            continue;
        }
        CGEventRef up;
        if (code == ReleaseLeft || code == ReleaseRight) {
            CGEventRef cursor = CGEventCreate(NULL);
            if (!cursor) return 1;
            bool left = code == ReleaseLeft;
            up = CGEventCreateMouseEvent(NULL, left ? kCGEventLeftMouseUp : kCGEventRightMouseUp,
                CGEventGetLocation(cursor), left ? kCGMouseButtonLeft : kCGMouseButtonRight);
            CFRelease(cursor);
        } else {
            up = CGEventCreateKeyboardEvent(NULL, code, false);
        }
        if (!up) return 1;
        CGEventSetFlags(up, CGEventSourceFlagsState(hardware));
        // Preparing the event can span a lock, a completed release or a person's press.
        // Check the physical state last. Reading it and posting are separate operations.
        if (!AXIsProcessTrusted() || !unlocked()) {
            CFRelease(up);
            return 1;
        }
        if (!releaseHeld(session, code)) {
            CFRelease(up);
            continue;
        }
        if (releaseHeld(hardware, code)) {
            CFRelease(up);
            unconfirmed = 1;
            continue;
        }
        CGEventPost(kCGHIDEventTap, up);
        CFRelease(up);

        // Posting is asynchronous. Wait briefly for the up, never post a second time.
        for (int wait = 0; releaseHeld(session, code); wait++) {
            if (wait == 10 || releaseHeld(hardware, code)) {
                unconfirmed = 1;
                break;
            }
            usleep(2000);
        }
        if (!unlocked() || !AXIsProcessTrusted()) return 1;
    }
    return unconfirmed;
}
