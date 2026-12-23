// The helper's real pipe and playback session with a stand-in for the system voice.
// No speaker or microphone is opened. The test can tell when Stop reached this voice.
#import "speech-voice.h"
#import <stdio.h>
#import <string.h>

@interface TestVoice : NSObject <ReplyVoice>
@end

@implementation TestVoice {
    void (^_finish)(BOOL);
    void (^_next)(NSRange);
}

- (BOOL)read:(NSString *)text voice:(NSString *)voice pace:(float)pace
        next:(void (^)(NSRange))next finished:(void (^)(BOOL))finished {
    _finish = [finished copy];
    _next = [next copy];
    fputs("reading\n", stderr);
    if ([voice isEqualToString:@"missing"]) return NO;
    if ([voice isEqualToString:@"wait"]) return YES;
    if ([voice isEqualToString:@"invalid"]) {
        next(NSMakeRange(NSNotFound, 2));
        return YES;
    }
    if ([voice isEqualToString:@"split"]) {
        next(NSMakeRange(5, 1)); // Half a surrogate pair is not a word.
        return YES;
    }
    if ([voice isEqualToString:@"slow-reader"]) {
        for (NSUInteger i = 0; i < text.length; i++) next(NSMakeRange(i, 1));
        finished(YES);
        return YES;
    }
    if (![text isEqualToString:@"  go 😀 go. "] || pace != 1.25f) return NO;
    next(NSMakeRange(2, 2));
    next(NSMakeRange(5, 2));
    next(NSMakeRange(5, 2)); // repeated
    next(NSMakeRange(2, 2)); // late
    next(NSMakeRange(8, 2));
    finished(voice == nil);
    return YES;
}

- (void)stop {
    fputs("stopped\n", stderr);
    // Even synchronous callbacks from the voice being stopped must be ignored.
    if (_next) _next(NSMakeRange(0, 1));
    if (_finish) _finish(NO);
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "--voice")) {
            puts("{\"available\":true}");
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "--voices")) {
            puts("{\"voices\":[\"Amélie\",\"Tom\"]}");
            return 0;
        }
        return readReply([TestVoice new]);
    }
}
