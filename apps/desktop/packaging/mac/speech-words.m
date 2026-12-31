#import "speech-words.h"

/** One part after another, with no space where the script has none, as in Chinese. */
static NSString *joined(NSString *before, NSString *after) {
    if (!before.length) return after;
    NSString *meet = [[before substringFromIndex:before.length - 1] stringByAppendingString:[after substringToIndex:1]];
    BOOL unspaced = [meet rangeOfString:@"^[\\p{Han}\\p{Hiragana}\\p{Katakana}\\p{Thai}\\u3001-\\u303f\\uff01-\\uff65]{2}$"
                                options:NSRegularExpressionSearch].location != NSNotFound;
    return [NSString stringWithFormat:unspaced ? @"%@%@" : @"%@ %@", before, after];
}

/** The letters and digits alone: settling can change the case and the punctuation. */
static NSString *spoken(NSString *text) {
    return [[text.lowercaseString componentsSeparatedByCharactersInSet:NSCharacterSet.alphanumericCharacterSet.invertedSet]
        componentsJoinedByString:@""];
}

/**
 * Whether `text` still holds `before`, which ended at a pause. The recognizer begins again after one,
 * with nothing of what it heard; with no more speech it says the same words once more as it settles.
 * A long phrase that comes back whole is one that a system kept, not one said twice.
 */
static BOOL goesOn(NSString *before, NSString *text, BOOL settles) {
    NSString *was = spoken(before), *is = spoken(text);
    return (settles && [is isEqualToString:was]) || (was.length >= 12 && [is hasPrefix:was]);
}

@implementation SpeechWords {
    /** The words before those the recognizer is hearing now: of earlier pieces, and before a pause. */
    NSString *_settled;
    /** The latest words, where the recognizer ended them at a pause. */
    NSString *_ended;
}

- (instancetype)init {
    if ((self = [super init])) {
        _settled = @"";
        _heard = @"";
    }
    return self;
}

- (SpeechNext)piece:(NSString *)text final:(BOOL)final ended:(BOOL)ended say:(void (^)(NSDictionary *line))say {
    if (text.length) {
        if (_ended && !goesOn(_ended, text, final || ended)) _settled = _heard;
        _ended = ended && !final ? [text copy] : nil;
        NSString *words = joined(_settled, text);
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
