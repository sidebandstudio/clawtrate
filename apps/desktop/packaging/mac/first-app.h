// The signed engine's child calls this with one destination and one release fixed by the
// build. Tests substitute a temporary directory and a stand-in for signature verification.
#pragma once
#import "app-archive.h"
#import <removefile.h>
#import <stdio.h>
#import <stdlib.h>

typedef struct {
    BOOL (^connected)(void);  // Cheap cancellation check during extraction.
    BOOL (^permitted)(void);  // Recheck parent, Mac and installations before committing.
    BOOL (^available)(void);  // Check lock and display without another installation scan.
    BOOL (^trusted)(NSURL *); // Check the staged bundle without opening it.
} FirstAppChecks;

static BOOL sameFolderAt(int dir, const char *path, int held) {
    struct stat a, b;
    return !fstatat(dir, path, &a, AT_SYMLINK_NOFOLLOW) && S_ISDIR(a.st_mode) &&
        !fstat(held, &b) && a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}

static BOOL firstArchive(int fd) {
    struct stat info;
    int flags = fcntl(fd, F_GETFL);
    return flags >= 0 && (flags & O_ACCMODE) == O_RDONLY && !fstat(fd, &info) &&
        S_ISREG(info.st_mode) && info.st_uid == getuid() && !info.st_nlink && !(info.st_mode & 0077) &&
        info.st_size > 0 && info.st_size <= 512LL * 1024 * 1024 &&
        lseek(fd, 0, SEEK_SET) == 0 && !preflight(fd);
}

// Publish once on the same volume, without replacing even an empty folder or a broken link.
// A crash before publication leaves no top-level .app in the hidden working directory.
static BOOL installFirstApp(int archiveFD, NSString *folder, NSString *identifier,
                            NSString *version, NSString *arch, const FirstAppChecks *checks) {
    char path[PATH_MAX];
    if (!getuid() || getuid() != geteuid() || !checks->connected() ||
        !checks->permitted() || !firstArchive(archiveFD) ||
        !realpath(folder.fileSystemRepresentation, path) ||
        strcmp(folder.fileSystemRepresentation, path)) return NO;
    const char *target = "Clawtrate.app";
    const int flags = O_DIRECTORY | O_NOFOLLOW | O_RDONLY;
    int root = open(folder.fileSystemRepresentation, flags);
    if (root < 0) return NO;
    NSString *work = [NSString stringWithFormat:@".clawtrate-%@.noindex", NSUUID.UUID.UUIDString];
    const char *name = work.fileSystemRepresentation;
    ArchiveStage stage = { @"candidate.noindex", checks->connected };
    const char *item = stage.folder.fileSystemRepresentation;
    NSString *base = [folder stringByAppendingPathComponent:work];
    NSURL *candidate = [NSURL fileURLWithPath:[base stringByAppendingPathComponent:stage.folder]
                                 isDirectory:YES];
    struct stat info;
    BOOL done = NO;
    int scratch = -1, bundle = -1;
    if (!fstatat(root, target, &info, AT_SYMLINK_NOFOLLOW) || errno != ENOENT ||
        mkdirat(root, name, 0700)) goto finish;
    scratch = openat(root, name, flags);
    if (scratch < 0 || fstat(scratch, &info) || info.st_uid != getuid() ||
        (info.st_mode & 0077) || !extractArchive(archiveFD, scratch, 32768, &stage)) goto finish;
    bundle = openat(scratch, item, flags);
    if (bundle < 0 || !checks->connected() ||
        !sameFolderAt(AT_FDCWD, candidate.fileSystemRepresentation, bundle) ||
        bundleFacts(candidate, identifier, version, arch) || !checks->trusted(candidate)) goto finish;
    if (!checks->permitted() || !sameFolderAt(AT_FDCWD, folder.fileSystemRepresentation, root) ||
        !sameFolderAt(root, name, scratch) || !sameFolderAt(scratch, item, bundle)) goto finish;
    // A lock, sleeping display or Stop can arrive while Launch Services checks other copies.
    if (!checks->available() || !checks->connected()) goto finish;
    done = !renameatx_np(scratch, item, root, target, RENAME_EXCL);
finish:
    if (scratch >= 0) {
        // Never follow a swapped directory or remove a competing installation.
        if (sameFolderAt(root, name, scratch)) {
            if (!done && (bundle < 0 || sameFolderAt(scratch, item, bundle)))
                removefileat(scratch, item, NULL, REMOVEFILE_RECURSIVE);
            unlinkat(root, name, AT_REMOVEDIR);
        }
        close(scratch);
    }
    if (bundle >= 0) close(bundle);
    close(root);
    return done;
}
