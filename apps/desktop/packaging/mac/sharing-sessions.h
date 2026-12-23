#pragma once
#import <Foundation/Foundation.h>
#import <IOKit/pwr_mgt/IOPMLib.h>

// How many screen sharing sessions are open, by what macOS says keeps the Mac awake for them. `-` when
// it can't be told. Never whose they are. It needs no permission.
static void sharingSessions(void) {
    CFDictionaryRef copied = NULL;
    if (IOPMCopyAssertionsByProcess(&copied) != kIOReturnSuccess || !copied) {
        puts("-");
        return;
    }
    NSDictionary<NSNumber *, NSArray<NSDictionary *> *> *held = CFBridgingRelease(copied);
    unsigned sessions = 0;
    for (NSArray<NSDictionary *> *each in held.allValues)
        for (NSDictionary *one in each)
            if ([one[@"Process Name"] isEqual:@"screensharingd"] &&
                [one[@"AssertType"] isEqual:@"PreventSystemSleep"]) sessions++;
    printf("%u\n", sessions);
}
