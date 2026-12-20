// Checks on the packaged files and the kernel's argument block, separate from OS identity checks.
#pragma once
#import <Foundation/Foundation.h>
#import <CommonCrypto/CommonDigest.h>
#import <sys/stat.h>

static inline BOOL servingArguments(char *start, size_t size, NSString *script) {
    int argc;
    if (size <= sizeof(argc)) return NO;
    memcpy(&argc, start, sizeof(argc));
    if (argc < 3) return NO;
    char *end = start + size;
    char *p = start + sizeof(int);
    p += strnlen(p, end - p); // kernel executable path
    while (p < end && !*p) p++;
    for (int i = 0; i < 3; i++) {
        const char *arg = p;
        p += strnlen(p, end - p);
        if (p == end) return NO;
        if (i == 1 && ![[NSString stringWithUTF8String:arg].stringByResolvingSymlinksInPath
                           isEqualToString:script]) return NO;
        if (i == 2) return !strcmp(arg, "serve");
        p++;
    }
    return NO;
}

// NSRunningApplication equality distinguishes a replacement even at the same path.
static inline BOOL matchingDesktop(NSString *expected, NSString *signedPath,
                                   NSObject *intended, NSObject *peer) {
    return [signedPath isEqualToString:expected] && (!intended || [intended isEqual:peer]);
}

static inline bool matchingEngine(NSString *program, NSString *node, NSString *digestText) {
    NSString *lib = program.stringByDeletingLastPathComponent;
    NSString *script = [lib stringByAppendingPathComponent:@"engine.mjs"];
    struct stat entry;
    if (![program.lastPathComponent isEqualToString:@"ClawtrateLink"] ||
        ![lib.lastPathComponent isEqualToString:@"lib"] ||
        ![node isEqualToString:[lib stringByAppendingPathComponent:@"node"]] ||
        lstat(script.fileSystemRepresentation, &entry) ||
        !S_ISREG(entry.st_mode) || entry.st_size <= 0 || entry.st_size > UINT32_MAX) return false;
    NSData *js = [NSData dataWithContentsOfFile:script options:NSDataReadingMappedIfSafe error:nil];
    if (js.length != entry.st_size) return false;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(js.bytes, (CC_LONG)js.length, digest);
    NSMutableString *hash = [NSMutableString string];
    for (size_t i = 0; i < sizeof(digest); i++) [hash appendFormat:@"%02x", digest[i]];
    return [hash isEqualToString:digestText];
}

static inline NSString *onlyDesktop(NSArray<NSString *> *folders) {
    // No Launch Services lookup by identifier. A second installation is ambiguous.
    NSString *copy = nil;
    for (NSString *folder in folders) {
        NSString *path = [folder stringByAppendingPathComponent:@"Clawtrate.app"];
        struct stat entry;
        if (lstat(path.fileSystemRepresentation, &entry)) {
            if (errno != ENOENT) return nil;
            continue;
        }
        if (copy || !S_ISDIR(entry.st_mode)) return nil;
        copy = path;
    }
    return [copy.stringByResolvingSymlinksInPath isEqualToString:copy] ? copy : nil;
}

static inline bool supportsLink(NSDictionary *info, NSString *identifier) {
    return [info[@"CFBundleIdentifier"] isEqual:identifier] &&
        [info[@"CFBundleExecutable"] isEqual:@"Clawtrate"] &&
        [info[@"ClawtrateComputerLink"] isEqual:@"1"];
}
