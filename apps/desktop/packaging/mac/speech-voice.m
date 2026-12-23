#import "speech-voice.h"
#import "speech-session.h"
#import <AVFoundation/AVFoundation.h>
#import <errno.h>
#import <fcntl.h>
#import <math.h>
#import <string.h>
#import <unistd.h>

/** Use an installed Apple voice. Never hand a reply to a speech provider extension. */
static AVSpeechSynthesisVoice *installedVoice(NSString *name) {
    AVSpeechSynthesisVoice *voice = nil;
    if (name) {
        for (AVSpeechSynthesisVoice *candidate in AVSpeechSynthesisVoice.speechVoices) {
            if (![candidate.identifier hasPrefix:@"com.apple."]) continue;
            if (![candidate.name isEqualToString:name]) continue;
            if (voice) return nil; // An ambiguous name must not pick another voice.
            voice = candidate;
        }
    } else voice = [AVSpeechSynthesisVoice voiceWithLanguage:nil];
    if (![voice.identifier hasPrefix:@"com.apple."]) return nil;
    if (@available(macOS 14.0, *)) {
        if (voice.voiceTraits & AVSpeechSynthesisVoiceTraitIsPersonalVoice) return nil;
    }
    return voice;
}

BOOL hasLocalVoice(void) {
    return installedVoice(nil) != nil;
}

NSArray<NSString *> *localVoices(void) {
    NSString *(^spoken)(NSString *) = ^(NSString *language) {
        return [language componentsSeparatedByString:@"-"].firstObject;
    };
    NSString *own = spoken(installedVoice(nil).language);
    if (!own) return @[];
    NSMutableArray<NSString *> *names = [NSMutableArray new];
    for (AVSpeechSynthesisVoice *voice in AVSpeechSynthesisVoice.speechVoices) {
        if (![spoken(voice.language) isEqualToString:own]) continue;
        if (@available(macOS 14.0, *)) {
            if (voice.voiceTraits & AVSpeechSynthesisVoiceTraitIsNoveltyVoice) continue;
        }
        // By the same rule as a reading: a name that two voices share is refused there.
        if (installedVoice(voice.name)) [names addObject:voice.name];
    }
    return [names sortedArrayUsingSelector:@selector(localizedStandardCompare:)];
}

@interface MacVoice : NSObject <ReplyVoice, AVSpeechSynthesizerDelegate>
@end

@implementation MacVoice {
    AVSpeechSynthesizer *_speaker;
    void (^_next)(NSRange);
    void (^_finished)(BOOL);
}

- (BOOL)read:(NSString *)text voice:(NSString *)name pace:(float)pace
        next:(void (^)(NSRange))next finished:(void (^)(BOOL))finished {
    AVSpeechSynthesisVoice *voice = installedVoice(name);
    if (!voice) return NO;
    AVSpeechUtterance *reply = [[AVSpeechUtterance alloc] initWithString:text];
    reply.voice = voice;
    reply.rate = fmaxf(AVSpeechUtteranceMinimumSpeechRate,
                       fminf(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * pace));
    _speaker = [AVSpeechSynthesizer new];
    if (!_speaker || !reply) return NO;
    _speaker.delegate = self;
    _next = [next copy];
    _finished = [finished copy];
    [_speaker speakUtterance:reply];
    return YES;
}

- (void)stop {
    _speaker.delegate = nil;
    [_speaker stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
    _speaker = nil;
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)speaker willSpeakRangeOfSpeechString:(NSRange)range
                utterance:(AVSpeechUtterance *)utterance {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_speaker == speaker) self->_next(range);
    });
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)speaker didFinishSpeechUtterance:(AVSpeechUtterance *)utterance {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_speaker == speaker) self->_finished(YES);
    });
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)speaker didCancelSpeechUtterance:(AVSpeechUtterance *)utterance {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_speaker == speaker) self->_finished(NO);
    });
}
@end

id<ReplyVoice> localVoice(void) {
    return [MacVoice new];
}

// A bounded plain string in UTF-16 units, with room for JSON escapes on the wire.
static const NSUInteger MAX_REPLY = 64000;

@interface Reading : NSObject
- (instancetype)initWithVoice:(id<ReplyVoice>)voice;
- (void)start;
@end

@implementation Reading {
    id<ReplyVoice> _voice;
    SpeechOutput *_output;
    dispatch_source_t _input;
    NSMutableData *_pending;
    NSString *_text;
    NSUInteger _wordEnd;
    BOOL _ended;
    NSTimeInterval _lastProgress;
}

- (instancetype)initWithVoice:(id<ReplyVoice>)voice {
    if ((self = [super init])) {
        _voice = voice;
        _pending = [NSMutableData new];
        _output = [[SpeechOutput alloc] initWithDescriptor:STDOUT_FILENO];
    }
    return self;
}

- (void)end:(BOOL)completed {
    if (_ended) return;
    _ended = YES;
    [_voice stop];
    [_output sendLast:(completed ? @{@"done": @YES} : @{@"failed": @YES}) within:0.5];
}

- (void)cancel {
    _ended = YES;
    [_voice stop];
    _exit(0);
}

- (void)next:(NSRange)range {
    if (_ended) return;
    if (range.location > _text.length || range.length > _text.length - range.location || !range.length)
        return [self end:NO];
    if (CFStringIsSurrogateLowCharacter([_text characterAtIndex:range.location]) ||
        (NSMaxRange(range) < _text.length &&
         CFStringIsSurrogateLowCharacter([_text characterAtIndex:NSMaxRange(range)])))
        return [self end:NO];
    // The next word is about to start. Only the previous one is known to be complete.
    if (range.location < _wordEnd) return;
    _lastProgress = NSProcessInfo.processInfo.systemUptime;
    NSUInteger cut = _wordEnd;
    _wordEnd = NSMaxRange(range);
    if (cut) [_output send:@{@"spoken": @(cut)}];
}

- (void)begin {
    id request = [NSJSONSerialization JSONObjectWithData:_pending options:0 error:NULL];
    _pending = nil;
    if (![request isKindOfClass:NSDictionary.class] || [request count] != 3) return [self end:NO];
    NSString *text = request[@"text"];
    NSNumber *pace = request[@"pace"];
    id voice = request[@"voice"];
    if (voice == NSNull.null) voice = nil;
    else if (![voice isKindOfClass:NSString.class] || [voice length] > 100 ||
             ![voice stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length ||
             [voice rangeOfString:@"\0"].location != NSNotFound ||
             [voice rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound)
        return [self end:NO];
    if (![text isKindOfClass:NSString.class] || text.length > MAX_REPLY ||
        [text rangeOfString:@"\0"].location != NSNotFound ||
        ![pace isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)pace) == CFBooleanGetTypeID() ||
        !isfinite(pace.doubleValue) || pace.doubleValue < 0.5 || pace.doubleValue > 2) return [self end:NO];
    if (![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length)
        return [self end:YES];
    _text = text;
    _lastProgress = NSProcessInfo.processInfo.systemUptime;
    __weak Reading *weak = self;
    if (![_voice read:text voice:voice pace:pace.floatValue
                 next:^(NSRange range) { [weak next:range]; }
             finished:^(BOOL ok) { [weak end:ok]; }]) [self end:NO];
}

- (void)receive {
    if (_ended) return;
    char bytes[8192];
    for (;;) {
        ssize_t n = read(STDIN_FILENO, bytes, sizeof bytes);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && errno == EAGAIN) break;
        if (n <= 0) return [self cancel];
        if (!_pending || _pending.length + n > MAX_REPLY * 6 + 1024) return [self end:NO];
        [_pending appendBytes:bytes length:(NSUInteger)n];
    }
    if (!_pending.length) return;
    const char *start = _pending.bytes;
    const char *newline = memchr(start, '\n', _pending.length);
    if (!newline) return;
    if (newline != start + _pending.length - 1) return [self end:NO];
    [self begin];
}

- (void)start {
    const pid_t parent = getppid();
    _lastProgress = NSProcessInfo.processInfo.systemUptime;
    int flags = fcntl(STDIN_FILENO, F_GETFL);
    if (flags < 0 || fcntl(STDIN_FILENO, F_SETFL, flags | O_NONBLOCK) < 0) return [self end:NO];
    _input = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, dispatch_get_main_queue());
    __weak Reading *weak = self;
    dispatch_source_set_event_handler(_input, ^{ [weak receive]; });
    dispatch_resume(_input);
    [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer) {
        Reading *reading = weak;
        if (!reading) return;
        if (parent != getppid()) [reading cancel];
        if (NSProcessInfo.processInfo.systemUptime - reading->_lastProgress > 60) [reading end:NO];
    }];
}
@end

int readReply(id<ReplyVoice> voice) {
    __attribute__((objc_precise_lifetime)) Reading *reading = [[Reading alloc] initWithVoice:voice];
    [reading start];
    [NSRunLoop.mainRunLoop run];
    return 0;
}
