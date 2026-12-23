// One reply per process. Only progress and the outcome go back to the app.
#import <Foundation/Foundation.h>

@protocol ReplyVoice <NSObject>
/** The voice reports the range about to be read, then one completion, on the main queue. */
- (BOOL)read:(NSString *)text voice:(NSString *)voice pace:(float)pace
        next:(void (^)(NSRange))next finished:(void (^)(BOOL))finished;
- (void)stop;
@end

/** Never asks for a microphone or permission to use a personal voice. */
BOOL hasLocalVoice(void);
/** The names a person can choose from: installed Apple voices of the Mac's own voice's language. */
NSArray<NSString *> *localVoices(void);
id<ReplyVoice> localVoice(void);
/** Read one JSON request from the app. Closing the pipe cancels the reading. */
int readReply(id<ReplyVoice> voice);
