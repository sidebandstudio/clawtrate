// Made-up counts only. Never asks macOS how much this Mac is used.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

static uint32_t testCount(CGEventSourceStateID state, CGEventType type) {
    if (state != kCGEventSourceStateCombinedSessionState) abort();
    switch (type) {
        case kCGEventKeyDown: return 31;
        case kCGEventLeftMouseDown: return 7;
        case kCGEventRightMouseDown: return 2;
        case kCGEventOtherMouseDown: return 1;
        case kCGEventScrollWheel: return 480;
        case kCGEventMouseMoved: return 1000;
        case kCGEventLeftMouseDragged: return 200;
        case kCGEventRightMouseDragged: return 30;
        case kCGEventOtherMouseDragged: return 4;
        default: abort();
    }
}

static CFTimeInterval testSeconds(CGEventSourceStateID state, CGEventType type) {
    if (state != kCGEventSourceStateCombinedSessionState || type != kCGAnyInputEventType) abort();
    return 1.25;
}

#define CGEventSourceCounterForEventType testCount
#define CGEventSourceSecondsSinceLastEventType testSeconds
#import "../../packaging/mac/own-window.h"

int main(void) { return answerInputs(); }
