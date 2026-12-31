// Runs the speech helper's own session (packaging/mac/speech-session.m and speech-words.m) with
// stand-ins for the microphone and the recognizer: no audio, no recognizer, only Foundation.
// Standard input and output are the helper's own: "stop" in, its lines out. What the recognizer
// would report comes in on descriptor 3, one a line:
//   ready            the microphone is on              level <0..1>       a level
//   words <text>     words still being heard           final <text>       settled words ("final": none)
//   ended <text>     words it ended at a pause, without settling them
//   silence          no speech was heard               error              any other recognizer error
//   words+error <t>  words that come with an error     fail <why>         listening stopped on its own
//   refused <what>   the system said no                flood <n> <bytes>  n different words lines at once
//   mark             notes {"mark":true}: every event before it was taken
//   sound <base64>   a recording's piece ("sound": one that couldn't be turned)
//   time <seconds>   move the call's clock           turns <n> <bytes>  n final results at once
// The stand-in microphone writes {"capture":"stopped","queued":<lines queued so far>} to standard
// error when it is turned off, and {"piece":true} when a new piece starts.
#import <Foundation/Foundation.h>
#import <stdio.h>
#import <string.h>
#import <unistd.h>
#import "speech-session.h"

static SpeechSession *session;
static SpeechOutput *output;
static dispatch_source_t events;
static NSTimeInterval now;

static void note(NSDictionary *line) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:line options:0 error:NULL];
    fprintf(stderr, "%.*s\n", (int)data.length, (const char *)data.bytes);
}

static void event(NSString *line) {
    NSRange space = [line rangeOfString:@" "];
    NSString *kind = space.location == NSNotFound ? line : [line substringToIndex:space.location];
    NSString *text = space.location == NSNotFound ? @"" : [line substringFromIndex:space.location + 1];
    void (^piece)(void) = ^{ note(@{@"piece": @YES}); };
    NSError *silence = [NSError errorWithDomain:@"kAFAssistantErrorDomain" code:1110 userInfo:nil];
    NSError *other = [NSError errorWithDomain:@"kAFAssistantErrorDomain" code:1 userInfo:nil];
    if ([kind isEqualToString:@"ready"]) [session ready];
    else if ([kind isEqualToString:@"time"]) now = text.doubleValue;
    else if ([kind isEqualToString:@"level"]) [session level:text.floatValue];
    else if ([kind isEqualToString:@"words"]) [session recognized:text final:NO ended:NO error:nil nextPiece:piece];
    else if ([kind isEqualToString:@"ended"]) [session recognized:text final:NO ended:YES error:nil nextPiece:piece];
    else if ([kind isEqualToString:@"final"]) [session recognized:text final:YES ended:NO error:nil nextPiece:piece];
    else if ([kind isEqualToString:@"silence"]) [session recognized:nil final:NO ended:NO error:silence nextPiece:piece];
    else if ([kind isEqualToString:@"error"]) [session recognized:nil final:NO ended:NO error:other nextPiece:piece];
    else if ([kind isEqualToString:@"words+error"]) [session recognized:text final:NO ended:NO error:other nextPiece:piece];
    else if ([kind isEqualToString:@"fail"]) [session fail:text];
    else if ([kind isEqualToString:@"refused"]) [session refused:text];
    else if ([kind isEqualToString:@"sound"])
        [session sound:text.length ? [[NSData alloc] initWithBase64EncodedString:text options:0] : nil];
    else if ([kind isEqualToString:@"mark"]) note(@{@"mark": @YES});
    else if ([kind isEqualToString:@"flood"] || [kind isEqualToString:@"turns"]) {
        BOOL turns = [kind isEqualToString:@"turns"];
        NSArray<NSString *> *sizes = [text componentsSeparatedByString:@" "];
        NSString *filler = [@"" stringByPaddingToLength:(NSUInteger)sizes[1].integerValue withString:@"x" startingAtIndex:0];
        for (NSInteger i = 0; i < sizes[0].integerValue && !session.over; i++)
            [session recognized:[NSString stringWithFormat:@"%ld %@", (long)i, filler] final:turns ended:NO error:nil nextPiece:piece];
    } else
        _exit(2);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        __block BOOL stopped = NO;
        output = [[SpeechOutput alloc] initWithDescriptor:STDOUT_FILENO];
        session = [[SpeechSession alloc] initWithOutput:output stopCapture:^{
            if (stopped) return;
            stopped = YES;
            note(@{@"capture": @"stopped", @"queued": @(output.queued)});
        }];
        if (argc == 2 && !strcmp(argv[1], "--call-listen"))
            [session callWithClock:^NSTimeInterval { return now; }
                            settle:^{ note(@{@"settle": @YES}); }
                         recognize:^(BOOL on) { note(@{@"recognizing": @(on)}); }];
        if (argc == 2 && !strcmp(argv[1], "--record")) [session recordSound:^{
            // Two bytes the microphone's turning still held.
            return [NSData dataWithBytes:"\x03\x00" length:2];
        }];
        [session watchParent];
        [session readCommands:STDIN_FILENO];
        NSMutableData *pending = [NSMutableData new];
        events = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, 3, 0, dispatch_get_main_queue());
        dispatch_source_set_event_handler(events, ^{
            char buffer[4096];
            ssize_t count = read(3, buffer, sizeof buffer);
            if (count <= 0) {
                dispatch_source_cancel(events);
                return;
            }
            [pending appendBytes:buffer length:(NSUInteger)count];
            for (;;) {
                const char *bytes = pending.bytes;
                const char *end = memchr(bytes, '\n', pending.length);
                if (!end) break;
                NSString *line = [[NSString alloc] initWithBytes:bytes length:(NSUInteger)(end - bytes)
                                                        encoding:NSUTF8StringEncoding];
                [pending replaceBytesInRange:NSMakeRange(0, (NSUInteger)(end - bytes) + 1) withBytes:NULL length:0];
                event(line);
            }
        });
        dispatch_resume(events);
        [NSRunLoop.mainRunLoop run];
    }
    return 0;
}
