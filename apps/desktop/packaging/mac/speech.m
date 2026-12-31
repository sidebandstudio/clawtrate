// ClawtrateSpeech: the Mac app's speech helper. The app starts one for each dictation and reads one
// JSON object a line from it. Recognition runs on this Mac only: a recognizer that can't work on the
// device is never used, and no audio or words leave the process except as these lines. It has no way
// to the network: a recording for a speech service goes to the app, which sends it.
//
//   ClawtrateSpeech --probe   what this Mac offers now, as one line. It reads the current answers
//                             and asks the system for nothing.
//   ClawtrateSpeech --listen  asks for the microphone, then speech recognition (the system asks the
//                             person the first time only), checks the recognizer for the language
//                             on the device, then listens. "stop" on standard input
//                             ends the audio at once and sends the settled words; standard input
//                             closing ends it at once with nothing more said, even while the system
//                             is still asking.
//   ClawtrateSpeech --record  asks for the microphone alone and gives the sound itself, for a speech
//                             service of the person's own. It recognizes nothing. "stop" ends it as
//                             it ends --listen.
//   ClawtrateSpeech --languages  the languages this Mac recognizes on the device, as one line, and
//                             which of them the person's first language is heard as, null for none.
//                             It asks the system for nothing.
//   ClawtrateSpeech --voice   whether this Mac has a local system voice. No audio starts.
//   ClawtrateSpeech --voices  the names of the voices to choose from, as one line. No audio starts.
//   ClawtrateSpeech --speak   one line with text, voice and pace on standard input. Reports
//                             spoken positions, then done or failed. Closing the pipe stops it.
//
//   ClawtrateSpeech --call-probe    the same check as --probe on helpers with call listening
//   ClawtrateSpeech --call-listen   listen across pauses until the app stops the call
//
// The two probes and the two listenings are for the person's first language, or for the one named
// after them as --languages names it: ClawtrateSpeech --listen de-DE. It is that one or a failure.
//
// Lines while listening:
//   {"ready":true}            the system said yes and the microphone is on
//   {"words":"…"}             all the words heard so far, which may revise earlier ones
//   {"level":0.42}            how loud the voice is now, from 0 to 1, at most every 50 ms
//   {"sound":"…"}             a recording's next piece, in base64 (speech-sound.h)
//   {"recorded":true}         a recording after "stop": every piece was sent, then the helper exits
//   {"final":"…"}             Dictate after "stop": the settled words, then the helper exits
//   {"utterance":"…"}         one settled phrase in a call, empty to clear an abandoned caption
//   {"paused":true}           after "pause": recognition stopped before reading a reply aloud
//   {"resumed":true}          after "resume": a fresh recognition request is ready
//   {"refused":"microphone"}  or "speech": the system refused; nothing was heard
//   {"failed":"…"}            listening stopped on its own; a sentence says why, and the words
//                             heard before it stand. Also Dictate after "stop", when the
//                             recognizer didn't settle them within a second
#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#import <ctype.h>
#import <math.h>
#import <os/lock.h>
#import <stdio.h>
#import <string.h>
#import <unistd.h>
#import "speech-session.h"
#import "speech-sound.h"
#import "speech-voice.h"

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

/** The language the app named, or nil for the person's first one. */
static NSString *chosen;

/** The language to listen for. */
static NSString *language(void) {
    return chosen ?: NSLocale.preferredLanguages.firstObject ?: @"en-US";
}

static NSString *tagOf(NSLocale *locale) {
    return [locale.localeIdentifier stringByReplacingOccurrencesOfString:@"_" withString:@"-"];
}

/**
 * A recognizer for `tag` that works on this Mac without a network, or nil. For a region it doesn't
 * have the system answers with another region's. That will do for the person's first language, never
 * for one they chose or could choose: those are `exact`.
 */
static SFSpeechRecognizer *onDevice(NSString *tag, BOOL exact) {
    SFSpeechRecognizer *recognizer =
        [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:tag]];
    if (exact && ![tagOf(recognizer.locale) isEqualToString:tag]) return nil;
    return recognizer.supportsOnDeviceRecognition ? recognizer : nil;
}

static int languages(void) {
    NSMutableArray<NSString *> *here = [NSMutableArray new];
    for (NSLocale *locale in SFSpeechRecognizer.supportedLocales)
        if (onDevice(tagOf(locale), YES)) [here addObject:tagOf(locale)];
    [here sortUsingSelector:@selector(compare:)];
    SFSpeechRecognizer *own = onDevice(language(), NO);
    NSString *heardAs = own ? tagOf(own.locale) : @"";
    say(@{@"own": [here containsObject:heardAs] ? (id)heardAs : NSNull.null, @"languages": here});
    return 0;
}

static int probe(void) {
    say(@{
        @"locale": language(),
        @"onDevice": onDevice(language(), chosen != nil) ? @YES : @NO,
        @"input": [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio] ? @YES : @NO,
        @"microphone": microphoneAnswer(),
        @"speech": speechAnswer(),
    });
    return 0;
}

// Listening. Everything below runs on the main queue, except the audio tap, which only hands the
// audio to the current request and measures its level. The session (speech-session.m) holds the
// output, the commands and the ways out.
static SpeechSession *session;
static AVAudioEngine *engine;
static SFSpeechRecognizer *recognizer;
// The main queue finishes one recognition at a time. During a pause the tap can already be
// appending to the next request while the last callback for the earlier one is on its way.
static SFSpeechRecognitionTask *task;
static SFSpeechAudioBufferRecognitionRequest *recognizing;
static SFSpeechAudioBufferRecognitionRequest *request;
static os_unfair_lock requestLock = OS_UNFAIR_LOCK_INIT;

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

// A request must not receive a late buffer after the main queue has ended its audio.
static void appendAudio(AVAudioPCMBuffer *buffer) {
    os_unfair_lock_lock(&requestLock);
    [request appendAudioPCMBuffer:buffer];
    os_unfair_lock_unlock(&requestLock);
}

/** The microphone off at once: no more audio reaches the recognizer. */
static void endAudio(void) {
    if (!engine) return;
    [engine.inputNode removeTapOnBus:0];
    [engine stop];
    engine = nil;
    [currentRequest() endAudio];
}

static SFSpeechAudioBufferRecognitionRequest *newPiece(void) {
    SFSpeechAudioBufferRecognitionRequest *piece = [SFSpeechAudioBufferRecognitionRequest new];
    piece.requiresOnDeviceRecognition = YES;
    piece.shouldReportPartialResults = YES;
    if (@available(macOS 13.0, *)) piece.addsPunctuation = YES;
    return piece;
}

static void settleCallPiece(void) {
    if (!recognizing || recognizing != currentRequest()) return;
    setRequest(newPiece());
    [recognizing endAudio];
    [task finish];
}

/** Start the next recognition only after the previous piece has settled. */
static void listenPiece(void) {
    SFSpeechAudioBufferRecognitionRequest *piece = currentRequest();
    if (!piece || piece == recognizing) {
        piece = newPiece();
        setRequest(piece);
    }
    recognizing = piece;
    task = [recognizer recognitionTaskWithRequest:piece
                             resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        if (recognizing != piece) return;
        [session recognized:result ? result.bestTranscription.formattedString : nil
                      final:result.isFinal
                      ended:result.speechRecognitionMetadata != nil
                      error:error
                  nextPiece:^{ listenPiece(); }];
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

/**
 * The microphone on. `heard` gets each buffer on the audio thread. `before` runs once there is a
 * microphone, just before its first buffer.
 */
static void microphone(void (^before)(AVAudioFormat *), void (^heard)(AVAudioPCMBuffer *)) {
    engine = [AVAudioEngine new];
    AVAudioInputNode *input = engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (format.sampleRate <= 0 || format.channelCount == 0) {
        [session fail:@"There’s no microphone."];
        return;
    }
    before(format);
    if (session.over) return;
    [input installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
        heard(buffer);
        float value = levelOf(buffer);
        dispatch_async(dispatch_get_main_queue(), ^{ [session level:value]; });
    }];
    [NSNotificationCenter.defaultCenter addObserverForName:AVAudioEngineConfigurationChangeNotification
                                                    object:engine
                                                     queue:NSOperationQueue.mainQueue
                                                usingBlock:^(NSNotification *note) {
        if (!session.over) [session fail:@"The microphone changed."];
    }];
    [engine prepare];
    NSError *error = nil;
    if (![engine startAndReturnError:&error]) {
        [session fail:@"The microphone didn’t start."];
        return;
    }
    [session ready];
}

/** A recording's own turning of its sound. */
static SpeechSound *sound;

/** After the one yes a recording needs. */
static void record(void) {
    microphone(^(AVAudioFormat *format) {
        sound = [[SpeechSound alloc] initFrom:format];
        if (!sound) [session fail:@"The microphone didn’t start."];
    }, ^(AVAudioPCMBuffer *buffer) {
        NSData *piece = [sound piece:buffer];
        dispatch_async(dispatch_get_main_queue(), ^{ [session sound:piece]; });
    });
}

/** After both yeses: the recognizer checked on the device, then the microphone on. */
static void start(void) {
    recognizer = onDevice(language(), chosen != nil);
    if (!recognizer) {
        NSString *name = [[NSLocale localeWithLocaleIdentifier:@"en"]
            localizedStringForLocaleIdentifier:language()] ?: language();
        [session fail:[NSString stringWithFormat:@"This Mac can’t recognize %@.%@", name,
                                                 chosen ? @" Choose another language." : @""]];
        return;
    }
    if (!recognizer.isAvailable) {
        [session fail:@"Speech recognition isn’t available right now."];
        return;
    }
    recognizer.queue = NSOperationQueue.mainQueue;
    microphone(^(AVAudioFormat *format) { listenPiece(); },
               ^(AVAudioPCMBuffer *buffer) { appendAudio(buffer); });
}

static void askMicrophone(void (^granted)(void)) {
    // An answer already given is not asked again: the system would say no without asking.
    AVAuthorizationStatus microphone = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (microphone == AVAuthorizationStatusDenied || microphone == AVAuthorizationStatusRestricted) {
        [session refused:@"microphone"];
        return;
    }
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL yes) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (session.over) return;
            if (yes) granted();
            else [session refused:@"microphone"];
        });
    }];
}

static void ask(void) {
    askMicrophone(^{
        [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (session.over) return;
                if (status == SFSpeechRecognizerAuthorizationStatusAuthorized) start();
                else [session refused:@"speech"];
            });
        }];
    });
}

static int recording(void) {
    session = [[SpeechSession alloc] initWithOutput:[[SpeechOutput alloc] initWithDescriptor:STDOUT_FILENO]
                                        stopCapture:^{ endAudio(); }];
    [session recordSound:^{ return [sound rest]; }];
    [session watchParent];
    [session readCommands:STDIN_FILENO];
    askMicrophone(^{ record(); });
    [NSRunLoop.mainRunLoop run];
    return 0;
}

static int listening(BOOL call) {
    session = [[SpeechSession alloc] initWithOutput:[[SpeechOutput alloc] initWithDescriptor:STDOUT_FILENO]
                                        stopCapture:^{ endAudio(); }];
    if (call) [session callWithClock:^NSTimeInterval {
        return NSProcessInfo.processInfo.systemUptime;
    } settle:^{ settleCallPiece(); } recognize:^(BOOL on) {
        if (on) {
            listenPiece();
            return;
        }
        setRequest(nil);
        recognizing = nil;
        [task cancel];
        task = nil;
    }];
    [session watchParent];
    [session readCommands:STDIN_FILENO];
    ask();
    [NSRunLoop.mainRunLoop run];
    return 0;
}

int main(int argc, char *argv[]) {
    @autoreleasepool {
        if (argc == 3 && isalpha((unsigned char)argv[2][0]) &&
            (!strcmp(argv[1], "--probe") || !strcmp(argv[1], "--listen") ||
             !strcmp(argv[1], "--call-probe") || !strcmp(argv[1], "--call-listen"))) {
            chosen = [NSString stringWithUTF8String:argv[2]];
            if (chosen) argc = 2;
        }
        if (argc == 2 && (!strcmp(argv[1], "--probe") || !strcmp(argv[1], "--call-probe"))) return probe();
        if (argc == 2 && !strcmp(argv[1], "--listen")) return listening(NO);
        if (argc == 2 && !strcmp(argv[1], "--call-listen")) return listening(YES);
        if (argc == 2 && !strcmp(argv[1], "--record")) return recording();
        if (argc == 2 && !strcmp(argv[1], "--languages")) return languages();
        if (argc == 2 && !strcmp(argv[1], "--voice")) {
            say(@{@"available": @(hasLocalVoice())});
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "--voices")) {
            say(@{@"voices": localVoices()});
            return 0;
        }
        if (argc == 2 && !strcmp(argv[1], "--speak")) return readReply(localVoice());
        fputs("usage: ClawtrateSpeech --probe | --listen | --call-probe | --call-listen [language] | --record | --languages | --voice | --voices | --speak\n", stderr);
        return 2;
    }
}
