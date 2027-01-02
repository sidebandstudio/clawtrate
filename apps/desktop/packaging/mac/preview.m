// The owner's view is a separate stream. Resizing it never changes the bot's pixel coordinates.
#import <CoreImage/CoreImage.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <unistd.h>
#import "paired-frame.h"

extern const char *previewBlocked(CGDirectDisplayID display, BOOL includeApp);

// Exit 3 retires this stream only. No display, missing access and a locked Mac aren't a move.
static BOOL changedDisplay(CGDirectDisplayID display, BOOL includeApp) {
    CGDirectDisplayID main = CGMainDisplayID();
    return main && main != display && !previewBlocked(main, includeApp);
}

API_AVAILABLE(macos(13.0))
@interface Preview : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic, strong) CIContext *context;
@property(nonatomic, strong) dispatch_semaphore_t ready;
@property(nonatomic) BOOL started;
@property(nonatomic) BOOL statusOnly;
@property(nonatomic) CGDirectDisplayID display;
@property(atomic, copy) NSString *frame;
@property(nonatomic, strong) PairedFrame *paired;
@end

@implementation Preview
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    // The person can stop sharing between frame requests. Tell the parent immediately.
    if ([error.domain isEqualToString:SCStreamErrorDomain] && error.code == SCStreamErrorUserStopped)
        _exit(2);
    if (self.statusOnly && changedDisplay(self.display, YES)) _exit(3);
    exit(1);
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
    // A bot needs the system Stop control even when nobody has opened a viewer.
    // Its own driver takes the requested screenshots. Never encode or store these samples.
    if (self.statusOnly) return;
    @autoreleasepool {
        NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
        NSNumber *status = attachments.firstObject[SCStreamFrameInfoStatus];
        NSNumber *time = attachments.firstObject[SCStreamFrameInfoDisplayTime];
        uint64_t sampled = [time isKindOfClass:NSNumber.class] ? time.unsignedLongLongValue : 0;
        if (status && status.integerValue == SCFrameStatusIdle) {
            [self.paired receive:nil idle:YES sampled:sampled];
            return;
        }
        CVPixelBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
        if (!buffer || !status || status.integerValue != SCFrameStatusComplete) {
            [self.paired receive:nil idle:NO sampled:sampled];
            self.frame = nil;
            return;
        }
        CIImage *image = [CIImage imageWithCVPixelBuffer:buffer];
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        NSData *jpeg = [self.context JPEGRepresentationOfImage:image colorSpace:space options:@{}];
        CGColorSpaceRelease(space);
        if (!jpeg.length || jpeg.length > 2 * 1024 * 1024) exit(1);
        NSString *frame = [jpeg base64EncodedStringWithOptions:0];
        if (self.paired) {
            [self.paired receive:frame idle:NO sampled:sampled];
            return;
        }
        self.frame = frame;
        if (!self.started) {
            self.started = YES;
            dispatch_semaphore_signal(self.ready);
        }
    }
}
@end

// One byte from the app asks for the latest frame. Closing its pipe ends capture.
API_AVAILABLE(macos(13.0))
static int captureDisplay(CGDirectDisplayID display, BOOL full, BOOL includeApp, BOOL statusOnly) {
    pid_t parent = getppid();
    Preview *output = [Preview new];
    if (includeApp && full) output.paired = [PairedFrame new];
    output.ready = dispatch_semaphore_create(0);
    output.statusOnly = statusOnly;
    output.display = display;
    if (!statusOnly) output.context = [CIContext contextWithOptions:@{kCIContextCacheIntermediates: @NO}];
    __block SCStream *stream = nil;
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
        completionHandler:^(SCShareableContent *content, NSError *error) {
        SCDisplay *screen = nil;
        for (SCDisplay *item in content.displays) if (item.displayID == display) screen = item;
        if (changedDisplay(display, includeApp)) _exit(3);
        if (!screen || !screen.width || !screen.height || previewBlocked(display, includeApp)) exit(1);
        // Only the embedded viewer sits on this display. A paired viewer must see every
        // window that can receive its click, including the desktop app if it is open.
        NSMutableArray *excluded = [NSMutableArray array];
        if (!includeApp) {
            for (SCRunningApplication *app in content.applications)
                if (app.processID == parent) [excluded addObject:app];
        }
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:screen
            excludingApplications:excluded exceptingWindows:@[]];
        SCStreamConfiguration *config = [SCStreamConfiguration new];
        double scale = MIN(1.0, (full ? 1440.0 : 480.0) / MAX(screen.width, screen.height));
        config.width = statusOnly ? 16 : round(screen.width * scale);
        config.height = statusOnly ? 16 : round(screen.height * scale);
        config.minimumFrameInterval = CMTimeMake(1, statusOnly ? 1 : full ? 6 : 2);
        config.showsCursor = !statusOnly;
        config.queueDepth = 3;
        stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:output];
        dispatch_queue_t queue = dispatch_queue_create("preview", DISPATCH_QUEUE_SERIAL);
        if (![stream addStreamOutput:output type:SCStreamOutputTypeScreen
                 sampleHandlerQueue:queue error:nil]) exit(1);
        [stream startCaptureWithCompletionHandler:^(NSError *failure) {
            if ([failure.domain isEqualToString:SCStreamErrorDomain] && failure.code == SCStreamErrorUserStopped)
                _exit(2);
            if (failure && changedDisplay(display, includeApp)) _exit(3);
            if (failure) exit(1);
            if (statusOnly) dispatch_semaphore_signal(output.ready);
        }];
    }];
    if (!output.paired &&
        dispatch_semaphore_wait(output.ready, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC))) return 1;
    int64_t wait = 3 * NSEC_PER_SEC;
    while (getchar() != EOF) {
        @autoreleasepool {
            if (statusOnly) {
                if (changedDisplay(display, YES)) _exit(3);
                const char *blocked = previewBlocked(display, YES);
                puts(blocked ?: "ready");
                fflush(stdout);
                if (blocked) break;
                continue;
            }
            NSString *frame = output.paired
                ? [output.paired after:mach_absolute_time() until:dispatch_time(DISPATCH_TIME_NOW, wait)]
                : output.frame;
            wait = NSEC_PER_SEC;
            if (changedDisplay(display, includeApp)) _exit(3);
            const char *blocked = previewBlocked(display, includeApp);
            puts(blocked ?: (frame.UTF8String ?: "failed"));
            fflush(stdout);
            if (blocked || !frame) break;
        }
    }
    [stream stopCaptureWithCompletionHandler:nil];
    return 0;
}

API_AVAILABLE(macos(13.0))
int watchSession(CGDirectDisplayID display) {
    return captureDisplay(display, NO, YES, YES);
}

API_AVAILABLE(macos(13.0))
int watchDisplay(CGDirectDisplayID display, BOOL full, BOOL includeApp) {
    return captureDisplay(display, full, includeApp, NO);
}
