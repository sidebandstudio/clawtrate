#import "speech-words.h"

/**
 * One part after another, with no space where none is written: before a sign that closes, and in a
 * script that has none, as in Chinese. The same rule as `placeWords` in packages/ui/src/dictation.ts.
 */
static NSString *joined(NSString *before, NSString *after) {
    if (!before.length) return after;
    NSString *meet = [[before substringFromIndex:before.length - 1] stringByAppendingString:after];
    NSString *wide = @"[\\u3001-\\u303f\\uff01-\\uff65]";
    NSString *letter = @"[\\p{Han}\\p{Hiragana}\\p{Katakana}\\p{Thai}\\u30fc]";
    NSString *tight = [NSString stringWithFormat:
        @"^(?:.(?:[;!?)\\]}\\u2026]|:(?![-)(])|[.,](?![\\p{L}\\p{N}])|%@)|%@|%@{2})", wide, wide, letter];
    BOOL unspaced = [meet rangeOfString:tight options:NSRegularExpressionSearch].location != NSNotFound;
    return [NSString stringWithFormat:unspaced ? @"%@%@" : @"%@ %@", before, after];
}

/** The words alone, also in a script without spaces: settling can change the case and the signs. */
static NSArray<NSString *> *wordsOf(NSString *text) {
    NSMutableArray *words = [NSMutableArray array];
    [text enumerateSubstringsInRange:NSMakeRange(0, text.length)
                             options:NSStringEnumerationByWords
                          usingBlock:^(NSString *word, NSRange range, NSRange around, BOOL *stop) {
        [words addObject:word.lowercaseString];
    }];
    return words;
}

/**
 * Whether `text` still holds `before`, which ended at a pause. The recognizer begins again after one,
 * with nothing of what it heard; with no more speech it says the same phrase once more as it settles,
 * where "twenty dollars" can become "$20", so half of the words are enough.
 * A long phrase that comes back whole is one that a system kept, not one said twice.
 * shortcut: a short phrase reworded in full stands twice, until the results' own times tell them apart.
 */
static BOOL goesOn(NSString *before, NSString *text, BOOL settles) {
    NSArray *was = wordsOf(before), *is = wordsOf(text);
    NSString *all = [was componentsJoinedByString:@""];
    if (all.length >= 12 && [[is componentsJoinedByString:@""] hasPrefix:all]) return YES;
    if (!settles) return NO;
    NSCountedSet *left = [NSCountedSet setWithArray:was];
    NSUInteger same = 0;
    for (NSString *word in is)
        if ([left countForObject:word]) {
            [left removeObject:word];
            same++;
        }
    return same * 2 >= MAX(was.count, is.count);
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
