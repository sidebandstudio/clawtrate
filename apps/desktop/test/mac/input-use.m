// Made-up counts and sessions only. Never asks macOS how much this Mac is used, or what keeps it awake.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <IOKit/pwr_mgt/IOPMLib.h>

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

// Two sessions, and what is no session: another reason of the same program, and other programs.
static IOReturn testAssertions(CFDictionaryRef *held) {
    if (getenv("NO_ASSERTIONS")) return kIOReturnError;
    NSDictionary *(^one)(NSString *, NSString *) = ^(NSString *program, NSString *type) {
        return @{@"Process Name": program, @"AssertType": type, @"AssertName": @"private"};
    };
    *held = CFBridgingRetain(@{
        @10: @[one(@"screensharingd", @"PreventSystemSleep"), one(@"screensharingd", @"PreventUserIdleDisplaySleep")],
        @11: @[one(@"screensharingd", @"PreventSystemSleep")],
        @12: @[one(@"caffeinate", @"PreventSystemSleep")],
        @13: @[],
    });
    return kIOReturnSuccess;
}

#define IOPMCopyAssertionsByProcess testAssertions
#define CGEventSourceCounterForEventType testCount
#define CGEventSourceSecondsSinceLastEventType testSeconds
#import "../../packaging/mac/own-window.h"

int main(void) { return answerInputs(); }
