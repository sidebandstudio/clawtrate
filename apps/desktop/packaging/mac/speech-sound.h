// The sound of a recording as a speech service takes it: 16-bit samples, one channel, 16,000 a
// second. Apart from the microphone, so that a check can give it a sound of its own.
#import <AVFoundation/AVFoundation.h>

@interface SpeechSound : NSObject
/** Nil where the system can't turn `format` into it. */
- (instancetype)initFrom:(AVAudioFormat *)format;
/** The next piece, in order, or nil when it couldn't be turned. */
- (NSData *)piece:(AVAudioPCMBuffer *)buffer;
/** What it still holds of the last piece, once: the end of the last word. */
- (NSData *)rest;
@end
