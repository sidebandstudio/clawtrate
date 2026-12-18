// ClawtrateSpeech: the Mac app's speech helper. The app starts one for each dictation and reads one
// JSON object a line from it. Recognition runs on this Mac only: a recognizer that can't work on the
// device is never used, and no audio or words leave the process except as these lines.
//
//   ClawtrateSpeech --probe   what this Mac offers now, as one line. It reads the current answers
//                             and asks the system for nothing.
//   ClawtrateSpeech --listen  asks for the microphone, then speech recognition (the system asks the
//                             person the first time only), checks the recognizer for the person's
//                             first language on the device, then listens. "stop" on standard input
//                             ends the audio at once and sends the settled words; standard input
//                             closing ends it at once with nothing more said, even while the system
//                             is still asking.
//
// Lines while listening:
//   {"ready":true}            the system said yes and the microphone is on
//   {"words":"…"}             all the words heard so far, which may revise earlier ones
//   {"level":0.42}            how loud the voice is now, from 0 to 1, at most every 50 ms
//   {"final":"…"}             after "stop" only: the settled words, then the helper exits
//   {"refused":"microphone"}  or "speech": the system refused; nothing was heard
//   {"failed":"…"}            listening stopped on its own; a sentence says why, and the words
//                             heard before it stand
#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#import <errno.h>
#import <math.h>
#import <os/lock.h>
#import <stdio.h>
#import <string.h>
#import <unistd.h>

/** How long "stop" waits for the recognizer's settled words before it sends the last ones heard. */
static const double FINAL_WAIT_SECONDS = 1.0;
/** The shortest time between two levels. */
static const double LEVEL_SECONDS = 0.05;
/** The level of silence, in decibels: anything quieter reads as 0. */
static const float LEVEL_FLOOR_DB = -50;

static void say(NSDictionary *line) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:line options:0 error:NULL];
    if (!data) return;
    fwrite(data.bytes, 1, data.length, stdout);
    fputc('\n', stdout);
    fflush(stdout);
}

static NSString *microphoneAnswer(void) {
    switch ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]) {
        case AVAuthorizationStatusAuthorized: return @"authorized";
        case AVAuthorizationStatusDenied: return @"denied";
        case AVAuthorizationStatusRestricted: return @"restricted";
        default: return @"not-determined";
    }
}

static NSString *speechAnswer(void) {
    switch ([SFSpeechRecognizer authorizationStatus]) {
        case SFSpeechRecognizerAuthorizationStatusAuthorized: return @"authorized";
        case SFSpeechRecognizerAuthorizationStatusDenied: return @"denied";
        case SFSpeechRecognizerAuthorizationStatusRestricted: return @"restricted";
        default: return @"not-determined";
    }
}

/** The person's first language, which dictation listens for. */
static NSLocale *language(void) {
    return [NSLocale localeWithLocaleIdentifier:NSLocale.preferredLanguages.firstObject ?: @"en-US"];
}

/** A recognizer for `locale` that works on this Mac without a network, or nil. */
static SFSpeechRecognizer *onDevice(NSLocale *locale) {
    SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:locale];
    return recognizer.supportsOnDeviceRecognition ? recognizer : nil;
}

static int probe(void) {
    NSLocale *locale = language();
    say(@{
        @"locale": locale.localeIdentifier,
        @"onDevice": onDevice(locale) ? @YES : @NO,
        @"input": [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio] ? @YES : @NO,
        @"microphone": microphoneAnswer(),
        @"speech": speechAnswer(),
    });
    return 0;
}

// Listening. Everything below runs on the main queue, except the audio tap, which only hands the
// audio to the current request and measures its level.
static AVAudioEngine *engine;
static SFSpeechRecognizer *recognizer;
static SFSpeechAudioBufferRecognitionRequest *request;
static os_unfair_lock requestLock = OS_UNFAIR_LOCK_INIT;
/** The words settled by earlier pieces of this listening, and all the words heard so far. */
static NSString *settled = @"";
static NSString *heard = @"";
/** "stop" came: nothing new starts, and the next settled words end the helper. */
static BOOL stopping;
static CFAbsoluteTime lastLevel;

static void setRequest(SFSpeechAudioBufferRecognitionRequest *next) {
    os_unfair_lock_lock(&requestLock);
    request = next;
    os_unfair_lock_unlock(&requestLock);
}

static SFSpeechAudioBufferRecognitionRequest *currentRequest(void) {
    os_unfair_lock_lock(&requestLock);
    SFSpeechAudioBufferRecognitionRequest *current = request;
    os_unfair_lock_unlock(&requestLock);
    return current;
}

static void refused(NSString *what) __attribute__((noreturn));
static void failed(NSString *why) __attribute__((noreturn));
static void finished(void) __attribute__((noreturn));

static void refused(NSString *what) {
    say(@{@"refused": what});
    exit(0);
}

static void failed(NSString *why) {
    say(@{@"failed": why});
    exit(0);
}

static void finished(void) {
    say(@{@"final": heard});
    exit(0);
}

/** The microphone off at once: no more audio reaches the recognizer. */
static void endAudio(void) {
    if (!engine) return;
    [engine.inputNode removeTapOnBus:0];
    [engine stop];
    engine = nil;
    [currentRequest() endAudio];
}

static void stop(void) {
    if (stopping) return;
    stopping = YES;
    // Still asking or checking: nothing was heard, and a yes that comes later starts nothing.
    if (!engine) finished();
    endAudio();
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(FINAL_WAIT_SECONDS * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{ finished(); });
}

static void hear(NSString *piece) {
    NSString *words = settled.length && piece.length
        ? [NSString stringWithFormat:@"%@ %@", settled, piece]
        : (piece.length ? piece : settled);
    if ([words isEqualToString:heard]) return;
    heard = words;
    say(@{@"words": words});
}

static BOOL silence(NSError *error) {
    return [error.domain isEqualToString:@"kAFAssistantErrorDomain"] && error.code == 1110;
}

/**
 * One piece of the listening, on a request of its own. A recognizer may settle a piece at a pause;
 * that is not the end of the listening, so the words are kept and the next piece goes on.
 */
static void listenPiece(void) {
    SFSpeechAudioBufferRecognitionRequest *piece = [SFSpeechAudioBufferRecognitionRequest new];
    piece.requiresOnDeviceRecognition = YES;
    piece.shouldReportPartialResults = YES;
    setRequest(piece);
    [recognizer recognitionTaskWithRequest:piece
                             resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        if (currentRequest() != piece) return;
        if (result) {
            NSString *text = result.bestTranscription.formattedString;
            hear(text);
            if (!result.isFinal) return;
            if (stopping) finished();
            if (!text.length)
                failed(heard.length ? @"It stopped listening after a pause." : @"Nothing was heard.");
            settled = heard;
            listenPiece();
            return;
        }
        if (stopping) finished();
        if (silence(error))
            failed(heard.length ? @"It stopped listening after a pause." : @"Nothing was heard.");
        failed(@"Speech recognition stopped.");
    }];
}

static float levelOf(AVAudioPCMBuffer *buffer) {
    float *const *channels = buffer.floatChannelData;
    AVAudioFrameCount frames = buffer.frameLength;
    if (!channels || !frames) return 0;
    double sum = 0;
    for (AVAudioFrameCount i = 0; i < frames; i++) sum += (double)channels[0][i] * channels[0][i];
    float db = 20 * log10f((float)sqrt(sum / frames) + 1e-9f);
    return fminf(1, fmaxf(0, (db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB));
}

static void level(float value) {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    if (stopping || !engine || now - lastLevel < LEVEL_SECONDS) return;
    lastLevel = now;
    say(@{@"level": @(round(value * 100) / 100)});
}

/** After both yeses: the recognizer checked on the device, then the microphone on. */
static void start(void) {
    NSLocale *locale = language();
    recognizer = onDevice(locale);
    if (!recognizer) {
        NSString *name = [[NSLocale localeWithLocaleIdentifier:@"en"]
            localizedStringForLocaleIdentifier:locale.localeIdentifier] ?: locale.localeIdentifier;
        failed([NSString stringWithFormat:@"This Mac can’t recognize %@ on the device.", name]);
    }
    if (!recognizer.isAvailable) failed(@"Speech recognition isn’t available right now.");
    recognizer.queue = NSOperationQueue.mainQueue;
    engine = [AVAudioEngine new];
    AVAudioInputNode *input = engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (format.sampleRate <= 0 || format.channelCount == 0) failed(@"There’s no microphone.");
    listenPiece();
    [input installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
        [currentRequest() appendAudioPCMBuffer:buffer];
        float value = levelOf(buffer);
        dispatch_async(dispatch_get_main_queue(), ^{ level(value); });
    }];
    [NSNotificationCenter.defaultCenter addObserverForName:AVAudioEngineConfigurationChangeNotification
                                                    object:engine
                                                     queue:NSOperationQueue.mainQueue
                                                usingBlock:^(NSNotification *note) {
        if (stopping) return;
        endAudio();
        failed(@"The microphone changed.");
    }];
    [engine prepare];
    NSError *error = nil;
    if (![engine startAndReturnError:&error]) failed(@"The microphone didn’t start.");
    say(@{@"ready": @YES});
}

static void ask(void) {
    // An answer already given is not asked again: the system would say no without asking.
    AVAuthorizationStatus microphone = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (microphone == AVAuthorizationStatusDenied || microphone == AVAuthorizationStatusRestricted)
        refused(@"microphone");
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (stopping) return;
            if (!granted) refused(@"microphone");
            [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (stopping) return;
                    if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) refused(@"speech");
                    start();
                });
            }];
        });
    }];
}

/** "stop" on standard input finishes; standard input closing ends the helper at once. */
static dispatch_source_t commands;

static void readCommands(void) {
    commands =
        dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, dispatch_get_main_queue());
    NSMutableData *pending = [NSMutableData new];
    dispatch_source_set_event_handler(commands, ^{
        char buffer[256];
        ssize_t count = read(STDIN_FILENO, buffer, sizeof buffer);
        if (count < 0 && errno == EINTR) return;
        if (count <= 0) exit(0);
        [pending appendBytes:buffer length:(NSUInteger)count];
        for (;;) {
            const char *bytes = pending.bytes;
            const char *end = memchr(bytes, '\n', pending.length);
            if (!end) break;
            NSUInteger length = (NSUInteger)(end - bytes);
            BOOL isStop = length == 4 && !memcmp(bytes, "stop", 4);
            [pending replaceBytesInRange:NSMakeRange(0, length + 1) withBytes:NULL length:0];
            if (isStop) stop();
        }
    });
    dispatch_resume(commands);
}

static int listening(void) {
    // Ended with the app: once a second, a helper whose parent is gone exits.
    pid_t parent = getppid();
    [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer) {
        if (getppid() != parent) exit(0);
    }];
    readCommands();
    ask();
    [NSRunLoop.mainRunLoop run];
    return 0;
}

int main(int argc, char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "--probe")) return probe();
        if (argc == 2 && !strcmp(argv[1], "--listen")) return listening();
        fputs("usage: ClawtrateSpeech --probe | --listen\n", stderr);
        return 2;
    }
}
