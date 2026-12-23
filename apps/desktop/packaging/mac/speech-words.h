// The words of one listening, apart from the microphone and the recognizer: what the speech helper
// says for each result or error the recognizer reports, and whether it listens on. The helper
// (speech.m) and a check that feeds it results (apps/desktop/test/mac) are built from this file.
#import <Foundation/Foundation.h>

typedef NS_ENUM(NSInteger, SpeechNext) {
    /** Listen on, on the same piece. */
    SpeechNextListen,
    /** The recognizer settled the piece at a pause: its words stay, and a new piece listens on. */
    SpeechNextPiece,
    /** "stop" came: send `heard` as the settled words, then exit. */
    SpeechNextFinish,
    /** Listening stopped on its own: send `why`, then exit. The words heard stand. */
    SpeechNextFail,
};

@interface SpeechWords : NSObject
/** All the words heard so far. */
@property(nonatomic, readonly, copy) NSString *heard;
/** Why listening stopped on its own, in a sentence, after SpeechNextFail. */
@property(nonatomic, readonly, copy) NSString *why;
/** "stop" came: the next settled words or error ends the listening with the words heard. */
@property(nonatomic) BOOL stopping;
/**
 * The words of the current piece so far, `final` once the recognizer settles them. A revision
 * replaces the words; an empty result revises nothing. `say` gets each line to send.
 */
- (SpeechNext)piece:(NSString *)text final:(BOOL)final say:(void (^)(NSDictionary *line))say;
/** The recognizer stopped the current piece with an error; `silence` when it heard no speech. */
- (SpeechNext)error:(BOOL)silence;
@end
