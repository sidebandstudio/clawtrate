// Independent inspection only. This process never starts candidate code.
#import "app-archive.h"
#import <Security/Security.h>
#import <signal.h>

static const char *signatureKind(OSStatus status, NSDictionary *information) {
    if (status == errSecCSUnsigned) return "build-not-signed";
    if (status != errSecSuccess || !information) return "inspection-failed";
    NSNumber *flags = information[(__bridge NSString *)kSecCodeInfoFlags];
    NSString *identifier = information[(__bridge NSString *)kSecCodeInfoIdentifier];
    if ((flags.unsignedIntValue & kSecCodeSignatureAdhoc) || !identifier)
        return "build-not-signed";
    return NULL;
}

// Names the step that failed, and its status, on the error output, for the app's record of
// why an inspection failed. The one result line on standard output is unchanged.
static void failedStep(const char *name, long status) {
    fprintf(stderr, "%s %ld\n", name, status);
}

static const char *inspect(NSString *scratch, NSString *identifier, NSString *version, NSString *arch) {
    SecCSFlags flags = kSecCSStrictValidate | kSecCSCheckAllArchitectures |
                       kSecCSCheckNestedCode | kSecCSNoNetworkAccess;
    NSDictionary *attrs = @{(__bridge NSString *)kSecGuestAttributePid: @(getppid())};
    SecCodeRef host = NULL;
    SecStaticCodeRef running = NULL, candidate = NULL;
    SecRequirementRef developer = NULL, designated = NULL;
    NSString *policy = [NSString stringWithFormat:
        @"anchor apple generic and identifier \"%@\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
         " and certificate 1[field.1.2.840.113635.100.6.2.6] exists", identifier];
    CFDictionaryRef information = NULL;
    const char *call = "parent-code";
    OSStatus status = SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attrs, 0, &host);
    if (!status) call = "parent-static-code", status = SecCodeCopyStaticCode(host, 0, &running);
    if (!status)
        call = "parent-signing-information",
        status = SecCodeCopySigningInformation(running, kSecCSDefaultFlags, &information);
    if (status) failedStep(call, status);
    const char *result = signatureKind(status, (__bridge NSDictionary *)information);
    if (result) goto done;
    result = "running-signature-untrusted";
    call = "requirement";
    status = SecRequirementCreateWithString((__bridge CFStringRef)policy, 0, &developer);
    if (!status) call = "parent-validity", status = SecCodeCheckValidity(host, kSecCSNoNetworkAccess, developer);
    if (!status) call = "parent-static-validity", status = SecStaticCodeCheckValidity(running, flags, developer);
    if (!status) call = "parent-designated-requirement", status = SecCodeCopyDesignatedRequirement(running, 0, &designated);
    if (status) {
        failedStep(call, status);
        goto done;
    }
    if (!scratch) { result = "ok"; goto done; }
    result = "mac-archive";
    {
        int root = open(scratch.fileSystemRepresentation, O_NOFOLLOW | O_DIRECTORY | O_RDONLY);
        if (root < 0) {
            failedStep("scratch", errno);
            goto done;
        }
        BOOL ok = unpack(3, root);
        close(root);
        if (!ok) {
            failedStep("unpack", 0);
            goto done;
        }
    }
    {
        NSURL *url = [NSURL fileURLWithPath:[scratch stringByAppendingPathComponent:@"Clawtrate.app"]];
        result = bundleFacts(url, identifier, version, arch);
        if (result) goto done;
        result = "mac-designated-requirement";
        call = "candidate-code";
        status = SecStaticCodeCreateWithPath((__bridge CFURLRef)url, 0, &candidate);
        if (!status) call = "candidate-validity", status = SecStaticCodeCheckValidity(candidate, flags, designated);
        if (status) {
            failedStep(call, status);
            goto done;
        }
        result = "ok";
    }
done:
    if (information) CFRelease(information);
    if (candidate) CFRelease(candidate);
    if (designated) CFRelease(designated);
    if (developer) CFRelease(developer);
    if (running) CFRelease(running);
    if (host) CFRelease(host);
    return result;
}

int main(int argc, char **argv) {
    signal(SIGALRM, SIG_DFL);
    alarm(120);
    BOOL classify = argc == 3 && strcmp(argv[1], "--running-signature") == 0;
    if (!classify && argc != 5) return 1;
    // No RLIMIT_DATA: macOS rejects every finite value with EINVAL. Before anything else
    // reads the archive, preflight() checks it with fixed buffers: one 32-bit end record
    // at EOF, with no comment and no ZIP64 locator, on one disk; a central directory of
    // at most 8 MiB that ends at that record and walks to its count, at most 32,768
    // records; each entry on disk 0, with its local header before the directory; no
    // ZIP64 sizes and only Store or Deflate, in both headers. That bounds libarchive's index. Its early per-entry reads have fixed caps:
    // a symlink target of 64 KiB compressed, inflated into one 256 KiB buffer (no LZMA),
    // and __MACOSX metadata of 10 MiB. The reader then bounds entries seen and paths
    // created (32,768 each), regular-file bytes (2 GiB in all, streamed through a 64 KiB
    // buffer, so a large valid Deflate stream costs time, not memory), Info.plist
    // (1 MiB), names (1,024 characters, 48 parts) and time (the 120 s alarm). A helper
    // that dies prints nothing, which the app reads as inspection-failed.
    @autoreleasepool {
        if (classify) puts(inspect(nil, @(argv[2]), nil, nil));
        else if (preflight(3)) puts("mac-archive");
        else puts(inspect(@(argv[1]), @(argv[2]), @(argv[3]), @(argv[4])));
    }
    return 0;
}
