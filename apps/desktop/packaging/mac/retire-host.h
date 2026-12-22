// Only the packaged engine had these two background-only app bundles. Neither
// was part of its executable path. Keep rollback intact, including all bytes.
#pragma once
#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <dirent.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

typedef BOOL (^LegacyTrust)(NSURL *node, NSURL *bundle);

static int legacyOpen(int parent, const char *name, BOOL folder) {
    int fd = openat(parent, name, O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK |
                    (folder ? O_DIRECTORY : 0));
    if (fd < 0) return -1;
    struct stat s;
    if (fstat(fd, &s) || s.st_uid != getuid() || (s.st_mode & 0022) ||
        (folder ? !S_ISDIR(s.st_mode) : !S_ISREG(s.st_mode) || s.st_nlink != 1 || !s.st_size)) {
        close(fd);
        errno = EINVAL;
        return -1;
    }
    return fd;
}

static NSData *legacyRead(int dir, const char *name) {
    int fd = legacyOpen(dir, name, NO);
    if (fd < 0) return nil;
    char data[2048];
    ssize_t n = read(fd, data, sizeof(data));
    struct stat s;
    BOOL ok = n > 0 && !fstat(fd, &s) && s.st_size == n;
    close(fd);
    return ok ? [NSData dataWithBytes:data length:n] : nil;
}

// The original Info.plist in 0.2.95 and .96 differed from .97 through .112.
// Neither the current desktop nor any later build can match these bytes.
static BOOL legacyIdentity(int dir, const char *name, int patch) {
    NSData *info = legacyRead(dir, name);
    if (!info) return NO;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(info.bytes, (CC_LONG)info.length, digest);
    NSMutableString *hash = [NSMutableString string];
    for (size_t i = 0; i < sizeof(digest); i++) [hash appendFormat:@"%02x", digest[i]];
    return [hash isEqual:patch < 97
        ? @"f9620cad2f448d58e44e927a79314136664aba74f9b0fc16f40e35e8e6cef845"
        : @"e905a774936be8d8e4729639c4eefe586468098b0e3b6400f7e90fe71d5b7a49"];
}

static NSArray *legacyNames(int dir) {
    int fd = openat(dir, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) return nil;
    DIR *stream = fdopendir(fd);
    if (!stream) { close(fd); return nil; }
    NSMutableArray *names = [NSMutableArray array];
    while (YES) {
        errno = 0;
        struct dirent *item = readdir(stream);
        if (!item) {
            if (errno) names = nil;
            break;
        }
        if (!strcmp(item->d_name, ".") || !strcmp(item->d_name, "..")) continue;
        NSString *name = [NSString stringWithUTF8String:item->d_name];
        if (!name || names.count >= 3) { names = nil; break; }
        [names addObject:name];
    }
    closedir(stream);
    return [names sortedArrayUsingSelector:@selector(compare:)];
}

// Walk only fixed paths. Compare the exact inventory and file identities before
// and after static signature verification, including the folder being renamed.
static NSDictionary *legacySnapshot(int parent, NSDictionary *layout) {
    if (![legacyNames(parent) isEqual:[layout.allKeys sortedArrayUsingSelector:@selector(compare:)]])
        return nil;
    NSMutableDictionary *found = [NSMutableDictionary dictionary];
    for (NSString *name in layout) {
        BOOL folder = [layout[name] isKindOfClass:NSDictionary.class];
        int fd = legacyOpen(parent, name.fileSystemRepresentation, folder);
        if (fd < 0) return nil;
        struct stat s;
        id child = folder ? legacySnapshot(fd, layout[name]) : NSNull.null;
        BOOL ok = child && !fstat(fd, &s);
        close(fd);
        if (!ok) return nil;
        found[name] = @[@(s.st_dev), @(s.st_ino), @(s.st_size), @(s.st_mtimespec.tv_sec),
                        @(s.st_mtimespec.tv_nsec), child];
    }
    return found;
}

static BOOL legacySame(int fd, const char *path) {
    struct stat a, b;
    return !fstat(fd, &a) && !lstat(path, &b) && S_ISDIR(b.st_mode) &&
        a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}

static BOOL legacyPackage(int release, NSString *version) {
    NSData *data = legacyRead(release, "manifest.json");
    id manifest = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    if (![manifest isKindOfClass:NSDictionary.class] || ![manifest[@"version"] isEqual:version] ||
        ![@[@"darwin-arm64", @"darwin-x64"] containsObject:manifest[@"target"]]) return NO;
    int script = legacyOpen(release, "lib/engine.mjs", NO);
    int node = legacyOpen(release, "lib/node", NO);
    if (script >= 0) close(script);
    if (node >= 0) close(node);
    return script >= 0 && node >= 0;
}

static BOOL retireLegacyBundle(int stage, NSString *path, int patch, LegacyTrust verify) {
    // An interrupted first rename leaves the original signed contents intact.
    // Validate them again at the new location before retiring their identity.
    NSArray *names = legacyNames(stage);
    BOOL moved = [names isEqual:@[@"retired.noindex"]];
    if (!moved && ![names isEqual:@[@"Clawtrate.app"]]) return NO;
    NSString *name = names.firstObject;
    NSString *folder = [path stringByAppendingPathComponent:@"lib/staged.noindex"];
    NSString *app = [folder stringByAppendingPathComponent:name];
    int contents = legacyOpen(stage, [name stringByAppendingString:@"/Contents"].fileSystemRepresentation, YES);
    if (contents < 0) return NO;
    BOOL retired = moved && legacyIdentity(contents, "Retired.plist", patch);
    NSString *info = retired ? @"Retired.plist" : @"Info.plist";
    NSDictionary *layout = @{name: @{@"Contents": @{
        info: @YES,
        @"MacOS": @{@"Clawtrate": @YES, @"cua-driver": @YES},
        @"_CodeSignature": @{@"CodeResources": @YES}
    }}};
    NSDictionary *before = legacySnapshot(stage, layout);
    BOOL ok = before && legacySame(stage, folder.fileSystemRepresentation) &&
        legacySame(contents, [app stringByAppendingPathComponent:@"Contents"].fileSystemRepresentation) &&
        legacyIdentity(contents, info.fileSystemRepresentation, patch);
    if (ok && !retired) {
        NSURL *node = [NSURL fileURLWithPath:[path stringByAppendingPathComponent:@"lib/node"]];
        ok = verify(node, [NSURL fileURLWithPath:app isDirectory:YES]) &&
            legacySame(stage, folder.fileSystemRepresentation) &&
            [before isEqual:legacySnapshot(stage, layout)];
        if (ok && !moved)
            ok = !renameatx_np(stage, "Clawtrate.app", stage, "retired.noindex", RENAME_EXCL);
        NSString *inside = [folder stringByAppendingPathComponent:@"retired.noindex/Contents"];
        if (ok) ok = legacySame(contents, inside.fileSystemRepresentation) &&
            legacyIdentity(contents, "Info.plist", patch) &&
            !renameatx_np(contents, "Info.plist", contents, "Retired.plist", RENAME_EXCL);
    }
    ok = ok && [legacyNames(stage) isEqual:@[@"retired.noindex"]] &&
        [legacyNames(contents) isEqual:(@[@"MacOS", @"Retired.plist", @"_CodeSignature"])];
    close(contents);
    return ok;
}

// Compare directories as the updater does. Their path spellings can differ.
static BOOL legacyCurrent(int program, NSString *active) {
    struct stat named, actual, link;
    return !fstatat(program, "current", &link, AT_SYMLINK_NOFOLLOW) && S_ISLNK(link.st_mode) &&
        !fstatat(program, "current", &named, 0) &&
        !lstat(active.fileSystemRepresentation, &actual) && S_ISDIR(actual.st_mode) &&
        named.st_dev == actual.st_dev && named.st_ino == actual.st_ino;
}

static BOOL releaseName(NSString *name) {
    NSRange version = [name rangeOfString:@"^[0-9]+\\.[0-9]+\\.[0-9]+([-+][0-9A-Za-z.+-]+)?$"
                                 options:NSRegularExpressionSearch];
    return name.length && version.length == name.length;
}

// Read the rollback link without following it. A different release cannot
// contain a staged app. A broken or unexpected layout needs inspection.
static NSString *legacyPrevious(int program, NSString *root) {
    char target[PATH_MAX];
    ssize_t n = readlinkat(program, "previous", target, sizeof(target));
    if (n < 0) return errno == ENOENT ? @"" : nil;
    if (!n || n == sizeof(target)) return nil;
    target[n] = 0;
    NSString *path = [NSString stringWithUTF8String:target];
    NSString *name = path.lastPathComponent;
    if (!name.length || (![path isEqual:name] &&
        ![path isEqual:[root stringByAppendingPathComponent:name]])) return nil;
    return releaseName(name) ? name : nil;
}

// Derive every path from the verified sibling, never from a client or an
// argument. Only current may retire a package. Never change either link.
// A directly unpacked engine has no sibling releases to manage.
static BOOL retireEngineHosts(NSString *link, LegacyTrust verify) {
    char resolved[PATH_MAX];
    if (!link || !realpath(link.fileSystemRepresentation, resolved)) return NO;
    link = [NSString stringWithUTF8String:resolved];
    NSString *lib = link.stringByDeletingLastPathComponent;
    NSString *active = lib.stringByDeletingLastPathComponent;
    NSString *root = active.stringByDeletingLastPathComponent;
    struct stat s;
    if (![link.lastPathComponent isEqual:@"ClawtrateLink"] || ![lib.lastPathComponent isEqual:@"lib"] ||
        !lstat([lib stringByAppendingPathComponent:@"staged.noindex"].fileSystemRepresentation, &s) ||
        errno != ENOENT) return NO;
    if (!releaseName(active.lastPathComponent)) return YES;
    int program = legacyOpen(AT_FDCWD, root.fileSystemRepresentation, YES);
    if (program < 0) return NO;
    NSString *previous = legacyPrevious(program, root);
    BOOL ok = previous && legacyCurrent(program, active);
    BOOL checkedPrevious = !previous.length;
    for (int patch = 95; patch <= 112 && ok; patch++) {
        NSString *version = [NSString stringWithFormat:@"0.2.%d", patch];
        int release = legacyOpen(program, version.fileSystemRepresentation, YES);
        if (release < 0) { ok = errno == ENOENT; continue; }
        if ([previous isEqual:version]) checkedPrevious = YES;
        int stage = legacyOpen(release, "lib/staged.noindex", YES);
        if (stage < 0) ok = errno == ENOENT;
        else {
            NSString *path = [root stringByAppendingPathComponent:version];
            ok = legacyPackage(release, version) && retireLegacyBundle(stage, path, patch,
                ^BOOL(NSURL *node, NSURL *app) {
                    return verify(node, app) && legacyCurrent(program, active);
                });
            close(stage);
        }
        close(release);
    }
    if (ok && !checkedPrevious) {
        int release = legacyOpen(program, previous.fileSystemRepresentation, YES);
        if (release < 0) ok = NO;
        else {
            int stage = legacyOpen(release, "lib/staged.noindex", YES);
            ok = stage < 0 && errno == ENOENT;
            if (stage >= 0) close(stage);
            close(release);
        }
    }
    ok = ok && legacyCurrent(program, active) && [previous isEqual:legacyPrevious(program, root)];
    close(program);
    return ok;
}
