#import "speech-sound.h"
#import <math.h>

static const double SAMPLES_A_SECOND = 16000;

@implementation SpeechSound {
    AVAudioFormat *_mono;
    AVAudioFormat *_speech;
    AVAudioConverter *_converter;
    double _ratio;
}

- (instancetype)initFrom:(AVAudioFormat *)format {
    if (!(self = [super init])) return nil;
    _speech = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16
                                               sampleRate:SAMPLES_A_SECOND
                                                 channels:1
                                              interleaved:YES];
    _mono = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:format.sampleRate channels:1];
    _converter = _mono ? [[AVAudioConverter alloc] initFromFormat:_mono toFormat:_speech] : nil;
    if (!_converter) return nil;
    _ratio = SAMPLES_A_SECOND / format.sampleRate;
    return self;
}

- (NSData *)piece:(AVAudioPCMBuffer *)buffer {
    AVAudioPCMBuffer *one = [self oneChannel:buffer];
    return one ? [self turn:one] : nil;
}

/** All channels alike. The converter gives silence for a sound card with more than two. */
- (AVAudioPCMBuffer *)oneChannel:(AVAudioPCMBuffer *)buffer {
    if (!buffer.floatChannelData) return nil;
    AVAudioPCMBuffer *one = [[AVAudioPCMBuffer alloc] initWithPCMFormat:_mono frameCapacity:buffer.frameLength];
    if (!one) return nil;
    one.frameLength = buffer.frameLength;
    AVAudioChannelCount channels = buffer.format.channelCount;
    for (AVAudioFrameCount i = 0; i < buffer.frameLength; i++) {
        float sum = 0;
        for (AVAudioChannelCount channel = 0; channel < channels; channel++)
            sum += buffer.floatChannelData[channel][i * buffer.stride];
        one.floatChannelData[0][i] = sum / channels;
    }
    return one;
}

- (NSData *)rest {
    return [self turn:nil];
}

/** `buffer`, or with none the end. The microphone's thread may still be in its last piece then. */
- (NSData *)turn:(AVAudioPCMBuffer *)buffer {
    @synchronized(self) {
        return [self turnNow:buffer];
    }
}

- (NSData *)turnNow:(AVAudioPCMBuffer *)buffer {
    // Room for what the converter still held from the piece before.
    AVAudioFrameCount room = (AVAudioFrameCount)ceil(buffer.frameLength * _ratio) + 4096;
    AVAudioPCMBuffer *turned = [[AVAudioPCMBuffer alloc] initWithPCMFormat:_speech frameCapacity:room];
    __block BOOL given = NO;
    NSError *error = nil;
    AVAudioConverterOutputStatus status =
        [_converter convertToBuffer:turned
                              error:&error
                 withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount count, AVAudioConverterInputStatus *next) {
        if (!buffer) {
            *next = AVAudioConverterInputStatus_EndOfStream;
            return nil;
        }
        // One piece at a time: more comes with the next one.
        *next = given ? AVAudioConverterInputStatus_NoDataNow : AVAudioConverterInputStatus_HaveData;
        if (given) return nil;
        given = YES;
        return buffer;
    }];
    if (status == AVAudioConverterOutputStatus_Error) return nil;
    return [NSData dataWithBytes:turned.int16ChannelData[0] length:turned.frameLength * sizeof(int16_t)];
}

@end
