// One listening of the speech helper, apart from the microphone and the recognizer: its output,
// its commands and its ways out. The helper (speech.m) wires the audio and the recognizer to it; a
// check (apps/desktop/test/mac) wires stand-ins, with no microphone and no recognizer. Everything
// here runs on the main queue.
#import <Foundation/Foundation.h>
#import "speech-words.h"

/**
 * The helper's lines, one JSON object each, written without ever blocking: whole lines in order,
 * a line begun finished before the next. Only the latest unsent level, words and playback position
 * wait for a slow reader.
 */
@interface SpeechOutput : NSObject
- (instancetype)initWithDescriptor:(int)descriptor;
/** How many lines were queued so far. */
@property(nonatomic, readonly) NSUInteger queued;
/** How many lines wait for the reader. */
@property(nonatomic, readonly) NSUInteger waiting;
- (void)send:(NSDictionary *)line;
/** Preserve every settled phrase and playback acknowledgement, or refuse a full queue. */
- (BOOL)callEvent:(NSDictionary *)line;
/** Queue the last line, then exit once everything is written, or after `seconds` regardless. */
- (void)sendLast:(NSDictionary *)line within:(double)seconds;
@end

@interface SpeechSession : NSObject
/** `stopCapture` turns the microphone off; it is called before any last line is sent. */
- (instancetype)initWithOutput:(SpeechOutput *)output stopCapture:(void (^)(void))stopCapture;
/** In a call, ask the recognizer to settle a phrase at a pause. It alone can settle the words. */
- (void)callWithClock:(NSTimeInterval (^)(void))clock
               settle:(void (^)(void))settle
            recognize:(void (^)(BOOL))recognize;
/**
 * The listening is a recording: it gives its sound, piece by piece, and recognizes nothing. After
 * "stop", with the microphone off, `rest` gives what is left of it, or nil when it can't.
 */
- (void)recordSound:(NSData *(^)(void))rest;
/** A recording's next piece. None is ever dropped: a reader too far behind ends it. */
- (void)sound:(NSData *)piece;
@property(nonatomic, readonly) SpeechWords *words;
/** "stop" came, or the listening ended: nothing new starts. */
@property(nonatomic, readonly) BOOL over;
/** "stop" on `descriptor` finishes; the descriptor closing ends the helper at once. */
- (void)readCommands:(int)descriptor;
/** Once a second, a helper whose parent is gone exits. */
- (void)watchParent;
/** The microphone is on. */
- (void)ready;
- (void)level:(float)level;
/**
 * What the recognizer reported for the current piece: its words, settled when `final`, `ended` when
 * it took a pause as their end, and an error that may come with them or alone. `nextPiece` starts a
 * new piece after a pause.
 */
- (void)recognized:(NSString *)text final:(BOOL)final ended:(BOOL)ended error:(NSError *)error nextPiece:(void (^)(void))nextPiece;
- (void)refused:(NSString *)what;
/** Listening stopped on its own: the microphone off, then `why`, then exit. */
- (void)fail:(NSString *)why;
/** Done: the microphone off at once, then the settled words, or a failure when they don't come. */
- (void)stop;
@end
