// Synthetic display events only. This test has no access to a capture stream.
#import "../../packaging/mac/paired-frame.h"
#import <assert.h>

int main(void) {
    @autoreleasepool {
        PairedFrame *frames = [PairedFrame new];
        [frames receive:nil idle:YES sampled:10];
        assert(![frames after:9 until:DISPATCH_TIME_NOW]); // no previous image

        [frames receive:@"before" idle:NO sampled:20];
        assert([[frames after:19 until:DISPATCH_TIME_NOW] isEqual:@"before"]);
        // A click, then a new request at 30. Even if delivered now, a sample from 29
        // cannot vouch for the new request. The same applies to a delayed idle event.
        [frames receive:@"queued" idle:NO sampled:29];
        assert(![frames after:30 until:DISPATCH_TIME_NOW]);
        [frames receive:nil idle:YES sampled:30];
        assert(![frames after:30 until:DISPATCH_TIME_NOW]);
        // A later idle event confirms that the last image is still current.
        [frames receive:nil idle:YES sampled:31];
        assert([[frames after:30 until:DISPATCH_TIME_NOW] isEqual:@"queued"]);
        assert(![frames after:31 until:DISPATCH_TIME_NOW]);

        // A blank or invalid event breaks continuity. Idle can never revive those pixels.
        [frames receive:nil idle:NO sampled:32];
        [frames receive:nil idle:YES sampled:33];
        assert(![frames after:31 until:DISPATCH_TIME_NOW]);
        [frames receive:@"new" idle:NO sampled:34];
        [frames receive:@"invalid" idle:NO sampled:0];
        [frames receive:nil idle:YES sampled:35];
        assert(![frames after:33 until:DISPATCH_TIME_NOW]);
        [frames receive:@"future" idle:NO sampled:UINT64_MAX];
        assert(![frames after:35 until:DISPATCH_TIME_NOW]);

        // A request can also arrive while the next sample is being delivered.
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            [frames receive:@"old" idle:NO sampled:39];
            [frames receive:@"now" idle:NO sampled:41];
        });
        assert([[frames after:40 until:dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC)]
            isEqual:@"now"]);
        assert(![frames after:42 until:DISPATCH_TIME_NOW]);
    }
    return 0;
}
