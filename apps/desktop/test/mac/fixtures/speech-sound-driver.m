// Runs the speech helper's own turning of a sound (packaging/mac/speech-sound.m) on a tone made
// here: no microphone. Arguments: the tone's samples a second, its channels, and how many pieces of
// a tenth of a second. The turned samples go to standard output as they are.
#import <math.h>
#import <stdio.h>
#import <stdlib.h>
#import "speech-sound.h"

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 4) return 2;
        double rate = atof(argv[1]);
        AVAudioChannelCount channels = (AVAudioChannelCount)atoi(argv[2]);
        AVAudioFormat *format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:rate channels:channels];
        if (channels > 2) {
            // As a sound card with many inputs names them: by number alone.
            AVAudioChannelLayout *layout = [[AVAudioChannelLayout alloc]
                initWithLayoutTag:kAudioChannelLayoutTag_DiscreteInOrder | channels];
            format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:rate channelLayout:layout];
        }
        SpeechSound *sound = [[SpeechSound alloc] initFrom:format];
        if (!sound) return 3;
        AVAudioFrameCount frames = (AVAudioFrameCount)(rate / 10);
        double at = 0;
        for (int piece = 0; piece < atoi(argv[3]); piece++) {
            AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:frames];
            buffer.frameLength = frames;
            for (AVAudioFrameCount i = 0; i < frames; i++, at++)
                for (AVAudioChannelCount channel = 0; channel < channels; channel++)
                    buffer.floatChannelData[channel][i] = 0.5f * (float)sin(2 * M_PI * 440 * at / rate);
            NSData *turned = [sound piece:buffer];
            if (!turned) return 4;
            fwrite(turned.bytes, 1, turned.length, stdout);
        }
        NSData *rest = [sound rest];
        if (!rest) return 5;
        fwrite(rest.bytes, 1, rest.length, stdout);
    }
    return 0;
}
