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
    /** Send `why`, then exit. The words heard stand, even after Done. */
    SpeechNextFail,
};

@interface SpeechWords : NSObject
/** All the words heard so far. */
@property(nonatomic, readonly, copy) NSString *heard;
/** Why listening failed or could not confirm the last words. */
@property(nonatomic, readonly, copy) NSString *why;
/** "stop" came. Wait for settled words or report that they could not be confirmed. */
@property(nonatomic) BOOL stopping;
/**
 * The words of the current piece so far, `final` once the recognizer settles them. A revision
 * replaces the words; an empty result revises nothing. `ended`: the recognizer took a pause as the
 * end of these, and what it hears next in the same piece stands after them. `say` gets each line to
 * send.
 */
- (SpeechNext)piece:(NSString *)text final:(BOOL)final ended:(BOOL)ended say:(void (^)(NSDictionary *line))say;
/** The recognizer stopped the current piece with an error; `silence` when it heard no speech. */
- (SpeechNext)error:(BOOL)silence;
@end
