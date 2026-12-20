// A full paired read needs evidence from the display after the request. Callback
// arrival and JPEG encoding can lag the display, even by more than one input.
#pragma once
#import <Foundation/Foundation.h>
#import <mach/mach_time.h>

@interface PairedFrame : NSObject
- (void)receive:(NSString *)frame idle:(BOOL)idle sampled:(uint64_t)time;
- (NSString *)after:(uint64_t)request until:(dispatch_time_t)deadline;
@end

@implementation PairedFrame {
    NSString *_frame;
    uint64_t _sample;
    dispatch_semaphore_t _waiting;
}

// ScreenCaptureKit delivers samples on one serial queue. Idle means nothing
// changed. It can confirm a complete frame but cannot restore an invalid one.
- (void)receive:(NSString *)frame idle:(BOOL)idle sampled:(uint64_t)time {
    @synchronized (self) {
        if (!time || time < _sample || time > mach_absolute_time()) {
            _frame = nil;
            return;
        }
        _sample = time;
        if (!idle) _frame = frame;
        if (_frame && _waiting) {
            dispatch_semaphore_signal(_waiting);
            _waiting = nil;
        }
    }
}

// One reader, on the console's input pipe. Earlier callbacks never extend the wait.
- (NSString *)after:(uint64_t)request until:(dispatch_time_t)deadline {
    while (YES) {
        dispatch_semaphore_t next;
        @synchronized (self) {
            if (_frame && _sample > request) return _frame;
            next = _waiting = dispatch_semaphore_create(0);
        }
        if (dispatch_semaphore_wait(next, deadline)) {
            @synchronized (self) { _waiting = nil; }
            return nil;
        }
    }
}
@end
