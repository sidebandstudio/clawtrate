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

static inline NSString *onlyDesktop(NSArray<NSString *> *folders, BOOL *missing) {
    // Only an exact path can be launched. An inaccessible or invalid copy is never absence.
    *missing = NO;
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
    *missing = !copy;
    return [copy.stringByResolvingSymlinksInPath isEqualToString:copy] ? copy : nil;
}

// Launch Services can veto an ambiguous choice, never select an executable. A registration
// for a removed copy can remain after an update. Ignore it only on definite absence.
static inline BOOL noOtherDesktop(NSString *selected, NSArray<NSURL *> *known,
                                  NSArray<NSURL *> *running) {
    if (!known || !running || running.count > 1) return NO;
    for (NSURL *url in running)
        if (!url.isFileURL || ![url.path isEqualToString:selected]) return NO;
    for (NSURL *url in known) {
        if (!url.isFileURL || !url.path.isAbsolutePath) return NO;
        if ([url.path isEqualToString:selected]) continue;
        struct stat info;
        if (!lstat(url.fileSystemRepresentation, &info) || errno != ENOENT) return NO;
    }
    return YES;
}

// Why the rules above refused, never whether. "copies": a second app is certainly there, beside one
// in an Applications folder. "outside": none is in one, and one is certainly somewhere else. A link
// to the same app, a second process of it, an app deleted while it runs, the only one in there under
// another name, a path that can't be read and a list macOS didn't give say neither.
static inline const char *whyRefused(NSArray<NSString *> *folders, NSArray<NSURL *> *known,
                                     NSArray<NSURL *> *running) {
    if (!known || !running) return "failed";
    NSMutableArray<NSString *> *paths = [NSMutableArray array];
    for (NSString *folder in folders)
        [paths addObject:[folder stringByAppendingPathComponent:@"Clawtrate.app"]];
    for (NSURL *url in [known arrayByAddingObjectsFromArray:running]) {
        if (!url.isFileURL || !url.path.isAbsolutePath) return "failed";
        // macOS may run a downloaded app from a temporary folder, which isn't a copy of its own.
        if (![url.path containsString:@"/AppTranslocation/"]) [paths addObject:url.path];
    }
    BOOL installed = NO, other = NO, renamed = NO;
    struct stat app, entry;
    for (NSUInteger i = 0; i < paths.count; i++) {
        if (lstat(paths[i].fileSystemRepresentation, &entry)) {
            if (errno != ENOENT) return "failed";
        } else if (!S_ISDIR(entry.st_mode)) {
            return "failed";
        } else if (i < folders.count && !installed) {
            app = entry;
            installed = YES;
        } else if (!installed || entry.st_dev != app.st_dev || entry.st_ino != app.st_ino) {
            other = YES;
            if ([folders containsObject:paths[i].stringByDeletingLastPathComponent]) renamed = YES;
        }
    }
    if (!other || (!installed && renamed)) return "failed";
    return installed ? "copies" : "outside";
}

static inline bool supportsLink(NSDictionary *info, NSString *identifier) {
    return [info[@"CFBundleIdentifier"] isEqual:identifier] &&
        [info[@"CFBundleExecutable"] isEqual:@"Clawtrate"] &&
        [info[@"ClawtrateComputerLink"] isEqual:@"1"];
}

// The app from before bots could use a Mac through it: it says nothing of the connection. One that
// says anything else isn't older.
static inline bool beforeLink(NSDictionary *info, NSString *identifier) {
    return [info[@"CFBundleIdentifier"] isEqual:identifier] &&
        [info[@"CFBundleExecutable"] isEqual:@"Clawtrate"] && !info[@"ClawtrateComputerLink"];
}
