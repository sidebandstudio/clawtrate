// A recognizer for the helper's list and check, in place of the system's: the helper is built with
// SFSpeechRecognizer named StandInRecognizer. It has English (US) and German on the device and
// French through a server, and answers for any other region with those, as macOS does. It says it
// supports English (UK) and has only English (US) for it. It hears nothing.
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>

#pragma clang diagnostic ignored "-Wincomplete-implementation"
#pragma clang diagnostic ignored "-Wobjc-designated-initializers"
#pragma clang diagnostic ignored "-Wobjc-property-implementation"

@implementation StandInRecognizer {
    NSLocale *_heard;
}

+ (NSSet<NSLocale *> *)supportedLocales {
    NSMutableSet<NSLocale *> *all = [NSMutableSet new];
    for (NSString *tag in @[@"fr-FR", @"en-GB", @"en-US", @"de-DE"])
        [all addObject:[NSLocale localeWithLocaleIdentifier:tag]];
    return all;
}

+ (SFSpeechRecognizerAuthorizationStatus)authorizationStatus {
    return SFSpeechRecognizerAuthorizationStatusNotDetermined;
}

- (instancetype)initWithLocale:(NSLocale *)locale {
    NSString *tag = @{@"en": @"en-US", @"de": @"de-DE", @"fr": @"fr-FR"}[locale.languageCode];
    if (!tag || !(self = [super init])) return nil;
    _heard = [NSLocale localeWithLocaleIdentifier:tag];
    return self;
}

- (NSLocale *)locale {
    return _heard;
}

- (BOOL)supportsOnDeviceRecognition {
    return ![_heard.languageCode isEqualToString:@"fr"];
}

@end
