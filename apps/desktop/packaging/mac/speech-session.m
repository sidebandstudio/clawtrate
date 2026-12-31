#import "speech-session.h"
#import <errno.h>
#import <fcntl.h>
#import <signal.h>
#import <string.h>
#import <unistd.h>

/** How long "stop" waits for the recognizer's settled words before it says that they didn't come. */
static const double FINAL_WAIT_SECONDS = 1.0;
/** How long the last line may take to be read before the helper exits anyway. */
static const double LAST_LINE_SECONDS = 0.5;
/** The same after a recording, whose last pieces come before it. */
static const double LAST_SOUND_SECONDS = 2.0;
/** The most pieces of a recording that may wait for a slow reader: about 21 seconds at 48 kHz. */
static const NSUInteger MAX_WAITING_PIECES = 1000;
/** The shortest time between two levels. */
static const double LEVEL_SECONDS = 0.05;
/** A pause after words asks for a final result. Quiet by itself never sends a message. */
static const double PAUSE_SECONDS = 1.2;
/** The level meter maps -50 to 0 dB onto 0 to 1. */
static const float SPEAKING_LEVEL = 0.30f;

@implementation SpeechOutput {
    int _descriptor;
    /** Lines not yet begun, oldest first: each @[kind, data]. */
    NSMutableArray<NSArray *> *_lines;
    /** The line being written, and how much of it is. */
    NSData *_current;
    NSUInteger _written;
    dispatch_source_t _writable;
    BOOL _waiting;
    BOOL _ending;
}

- (instancetype)initWithDescriptor:(int)descriptor {
    if ((self = [super init])) {
        _descriptor = descriptor;
        _lines = [NSMutableArray new];
        // A reader that is gone is an end, not a signal that kills the helper mid-line.
        signal(SIGPIPE, SIG_IGN);
        fcntl(descriptor, F_SETFL, fcntl(descriptor, F_GETFL) | O_NONBLOCK);
        _writable = dispatch_source_create(DISPATCH_SOURCE_TYPE_WRITE, (uintptr_t)descriptor, 0,
                                           dispatch_get_main_queue());
        __weak SpeechOutput *weak = self;
        dispatch_source_set_event_handler(_writable, ^{
            SpeechOutput *output = weak;
            if (!output) return;
            dispatch_suspend(output->_writable);
            output->_waiting = NO;
            [output flush];
        });
    }
    return self;
}

- (NSUInteger)waiting {
    return _lines.count;
}

- (void)queue:(NSDictionary *)line {
    NSString *kind = line.allKeys.firstObject;
    NSMutableData *data = [[NSJSONSerialization dataWithJSONObject:line options:0 error:NULL] mutableCopy];
    if (!data) return;
    [data appendBytes:"\n" length:1];
    if ([kind isEqualToString:@"level"] || [kind isEqualToString:@"words"] ||
        [kind isEqualToString:@"spoken"])
        [_lines filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSArray *queued, id bindings) {
            return ![queued[0] isEqualToString:kind];
        }]];
    [_lines addObject:@[kind, data]];
    _queued += 1;
}

- (void)send:(NSDictionary *)line {
    if (_ending) return;
    [self queue:line];
    [self flush];
}

- (BOOL)callEvent:(NSDictionary *)line {
    if (_ending || _lines.count >= 16) return NO;
    [self send:line];
    return YES;
}

- (void)sendLast:(NSDictionary *)line within:(double)seconds {
    if (_ending) return;
    [self queue:line];
    _ending = YES;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{ _exit(0); });
    [self flush];
}

- (void)flush {
    for (;;) {
        if (!_current) {
            if (!_lines.count) {
                if (_ending) _exit(0);
                return;
            }
            _current = _lines.firstObject[1];
            _written = 0;
            [_lines removeObjectAtIndex:0];
        }
        ssize_t count = write(_descriptor, (const char *)_current.bytes + _written, _current.length - _written);
        if (count > 0) {
            _written += (NSUInteger)count;
            if (_written == _current.length) _current = nil;
            continue;
        }
        if (count < 0 && errno == EINTR) continue;
        if (count < 0 && errno == EAGAIN) {
            if (!_waiting) {
                _waiting = YES;
                dispatch_resume(_writable);
            }
            return;
        }
        // Nobody reads any more.
        _exit(0);
    }
}

@end

@implementation SpeechSession {
    SpeechOutput *_output;
    void (^_stopCapture)(void);
    BOOL _capturing;
    CFAbsoluteTime _lastLevel;
    dispatch_source_t _commands;
    NSMutableData *_pending;
    NSTimer *_parent;
    /** Recordings only. */
    NSData *(^_rest)(void);
    // Calls only. Dictate keeps its own draft across pauses in SpeechWords.
    NSTimeInterval (^_clock)(void);
    void (^_settle)(void);
    void (^_recognize)(BOOL);
    BOOL _paused;
    NSString *_partial;
    NSTimeInterval _lastSound;
    NSUInteger _turn;
    BOOL _settling;
}

- (instancetype)initWithOutput:(SpeechOutput *)output stopCapture:(void (^)(void))stopCapture {
    if ((self = [super init])) {
        _output = output;
        _stopCapture = [stopCapture copy];
        _words = [SpeechWords new];
        _pending = [NSMutableData new];
    }
    return self;
}

- (void)callWithClock:(NSTimeInterval (^)(void))clock
               settle:(void (^)(void))settle
            recognize:(void (^)(BOOL))recognize {
    _clock = [clock copy];
    _settle = [settle copy];
    _recognize = [recognize copy];
}

- (void)end:(NSDictionary *)line {
    if (_over && !_words.stopping) return;
    _over = YES;
    _stopCapture();
    [_output sendLast:line within:_rest ? LAST_SOUND_SECONDS : LAST_LINE_SECONDS];
}

// A reply can start only after this acknowledgement. Discard the recognizer's current
// phrase before playback and start from a clean request when the reply has ended.
- (void)setPaused:(BOOL)paused {
    if (!_recognize || _over || !_capturing || _paused == paused) return;
    _paused = paused;
    _partial = nil;
    _settling = NO;
    _turn++;
    _recognize(!paused);
    if (_over) return;
    NSDictionary *reply = paused ? @{@"paused": @YES} : @{@"resumed": @YES};
    if (![_output callEvent:reply]) [self fail:@"Speech recognition ran into a problem."];
}

- (void)readCommands:(int)descriptor {
    _commands = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)descriptor, 0,
                                       dispatch_get_main_queue());
    __weak SpeechSession *weak = self;
    dispatch_source_set_event_handler(_commands, ^{
        SpeechSession *session = weak;
        if (!session) return;
        char buffer[256];
        ssize_t count = read(descriptor, buffer, sizeof buffer);
        if (count < 0 && errno == EINTR) return;
        if (count <= 0) {
            // Cancel: the microphone off, and nothing more said.
            session->_stopCapture();
            _exit(0);
        }
        [session->_pending appendBytes:buffer length:(NSUInteger)count];
        for (;;) {
            const char *bytes = session->_pending.bytes;
            const char *end = memchr(bytes, '\n', session->_pending.length);
            if (!end) break;
            NSUInteger length = (NSUInteger)(end - bytes);
            BOOL stop = length == 4 && !memcmp(bytes, "stop", 4);
            BOOL pause = length == 5 && !memcmp(bytes, "pause", 5);
            BOOL resume = length == 6 && !memcmp(bytes, "resume", 6);
            [session->_pending replaceBytesInRange:NSMakeRange(0, length + 1) withBytes:NULL length:0];
            if (stop) [session stop];
            else if (pause) [session setPaused:YES];
            else if (resume) [session setPaused:NO];
            else if (session->_recognize) [session fail:@"Speech recognition ran into a problem."];
        }
        if (session->_pending.length > 64) [session fail:@"Speech recognition ran into a problem."];
    });
    dispatch_resume(_commands);
}

- (void)watchParent {
    pid_t parent = getppid();
    _parent = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer) {
        if (getppid() != parent) _exit(0);
    }];
}

- (void)recordSound:(NSData *(^)(void))rest {
    _rest = [rest copy];
}

- (void)sound:(NSData *)piece {
    if (!_capturing || (_over && !_words.stopping)) return;
    if (!piece || _output.waiting >= MAX_WAITING_PIECES) {
        [self fail:@"Recording stopped because of a problem."];
        return;
    }
    if (piece.length) [_output send:@{@"sound": [piece base64EncodedStringWithOptions:0]}];
}

- (void)ready {
    if (_over) return;
    _capturing = YES;
    [_output send:@{@"ready": @YES}];
}

- (void)level:(float)level {
    if (_over || !_capturing || _paused) return;
    if (_settle && _partial && !_settling) {
        NSTimeInterval now = _clock();
        if (level >= SPEAKING_LEVEL) _lastSound = now;
        if (now - _lastSound >= PAUSE_SECONDS) {
            _settling = YES;
            NSUInteger turn = _turn;
            _settle();
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC),
                           dispatch_get_main_queue(), ^{
                if (!self->_over && self->_settling && self->_turn == turn)
                    [self fail:@"Speech recognition ran into a problem."];
            });
        }
    }
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    if (_over || now - _lastLevel < LEVEL_SECONDS) return;
    _lastLevel = now;
    [_output send:@{@"level": @(round(level * 100) / 100)}];
}

// An empty settle clears a caption. Only a nonempty final result can become a message.
- (void)callWords:(NSString *)text final:(BOOL)final error:(NSError *)error nextPiece:(void (^)(void))nextPiece {
    if (_over || !_capturing || _paused) return;
    BOOL silence = [error.domain isEqualToString:@"kAFAssistantErrorDomain"] && error.code == 1110;
    if ((error && !silence) || text.length > 32000 ||
        (text && [text rangeOfString:@"\0"].location != NSNotFound))
        return [self fail:@"Speech recognition ran into a problem."];
    NSString *phrase = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!final && !silence) {
        if (!_settling && phrase.length && ![_partial isEqualToString:phrase]) {
            _partial = [phrase copy];
            _lastSound = _clock();
            [_output send:@{@"words": _partial}];
        }
        return;
    }
    if (silence || !phrase.length) phrase = @"";
    if ((phrase.length || _partial) && ![_output callEvent:@{@"utterance": phrase}])
        return [self fail:@"Speech recognition ran into a problem."];
    _partial = nil;
    _settling = NO;
    _turn++;
    nextPiece();
}

- (void)recognized:(NSString *)text final:(BOOL)final ended:(BOOL)ended error:(NSError *)error nextPiece:(void (^)(void))nextPiece {
    if (_settle) return [self callWords:text final:final error:error nextPiece:nextPiece];
    if (_over && !_words.stopping) return;
    SpeechOutput *output = _output;
    SpeechNext next = SpeechNextListen;
    if (text) next = [_words piece:text final:final ended:ended say:^(NSDictionary *line) { [output send:line]; }];
    // An error that came with words still ends the piece.
    if (next == SpeechNextListen && error) {
        BOOL silence = [error.domain isEqualToString:@"kAFAssistantErrorDomain"] && error.code == 1110;
        next = [_words error:silence];
    }
    switch (next) {
        case SpeechNextListen: return;
        case SpeechNextPiece: nextPiece(); return;
        case SpeechNextFinish: [self end:@{@"final": _words.heard}]; return;
        case SpeechNextFail: [self end:@{@"failed": _words.why}]; return;
    }
}

- (void)refused:(NSString *)what {
    [self end:@{@"refused": what}];
}

- (void)fail:(NSString *)why {
    [self end:@{@"failed": why}];
}

- (void)stop {
    if (_over) return;
    _over = YES;
    if (_settle) {
        // Hanging up never turns a caption into a last message.
        _stopCapture();
        _exit(0);
    }
    _words.stopping = YES;
    _stopCapture();
    if (_rest) {
        // The pieces taken before the microphone went off are already on their way to this queue.
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self->_capturing) [self sound:self->_rest()];
            [self end:@{@"recorded": @YES}];
        });
        return;
    }
    // Still asking or checking: nothing was heard, and a yes that comes later starts nothing.
    if (!_capturing) {
        [self end:@{@"final": @""}];
        return;
    }
    // The words heard were sent as they came. "final" would say that the recognizer settled them.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(FINAL_WAIT_SECONDS * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{ [self fail:@"The last words weren’t confirmed."]; });
}

@end
