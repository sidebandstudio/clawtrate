#import "speech-words.h"

@implementation SpeechWords {
    /** The words of the pieces the recognizer settled before the current one. */
    NSString *_settled;
}

- (instancetype)init {
    if ((self = [super init])) {
        _settled = @"";
        _heard = @"";
    }
    return self;
}

- (SpeechNext)piece:(NSString *)text final:(BOOL)final say:(void (^)(NSDictionary *line))say {
    if (text.length) {
        NSString *words = _settled.length ? [NSString stringWithFormat:@"%@ %@", _settled, text] : text;
        if (![words isEqualToString:_heard]) {
            _heard = [words copy];
            say(@{@"words": _heard});
        }
    }
    if (!final) return SpeechNextListen;
    if (self.stopping) return SpeechNextFinish;
    // Settled with nothing in it: no more speech is coming.
    if (!text.length) return [self end:YES];
    _settled = _heard;
    return SpeechNextPiece;
}

- (SpeechNext)error:(BOOL)silence {
    // Done stops capture. Only a final result can confirm the last words.
    if (!self.stopping) return [self end:silence];
    _why = @"The last words weren’t confirmed.";
    return SpeechNextFail;
}

- (SpeechNext)end:(BOOL)silence {
    _why = !silence ? @"Speech recognition ran into a problem."
         : _heard.length ? @"There was a long pause."
         : @"Nothing was heard.";
    return SpeechNextFail;
}

@end
