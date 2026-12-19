// Launch the background variant of Clawtrate by path even when the desktop app is open.
// Pass only the engine's two pipes across that launch, then unlink the one-use rendezvous.
#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <Security/Security.h>
#import <libproc.h>
#import <bsm/libbsm.h>
#import <poll.h>
#import <fcntl.h>
#import <sys/socket.h>
#import <sys/sysctl.h>
#import <sys/un.h>
#import <unistd.h>

static NSString *pathOf(pid_t pid) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (pid <= 1 || proc_pidpath(pid, path, sizeof(path)) <= 0) return nil;
    return [NSString stringWithUTF8String:path].stringByResolvingSymlinksInPath;
}

static SecRequirementRef requirement(NSString *identifier) {
    NSString *text = [NSString stringWithFormat:@"%@ and identifier \"%@\"", @TEAM_REQUIREMENT, identifier];
    SecRequirementRef result = NULL;
    if (SecRequirementCreateWithString((__bridge CFStringRef)text, 0, &result)) return NULL;
    return result;
}

static BOOL signedGuest(NSDictionary *attributes, NSString *identifier) {
    SecCodeRef guest = NULL;
    SecRequirementRef rule = requirement(identifier);
    if (!rule) return NO;
    BOOL ok = !SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes, 0, &guest)
        && !SecCodeCheckValidity(guest, 0, rule);
    if (guest) CFRelease(guest);
    CFRelease(rule);
    return ok;
}

BOOL signedDriver(NSURL *url) {
    SecStaticCodeRef code = NULL;
    SecRequirementRef rule = requirement(@DRIVER_ID);
    if (!rule) return NO;
    BOOL ok = !SecStaticCodeCreateWithPath((__bridge CFURLRef)url, 0, &code)
        && !SecStaticCodeCheckValidity(code, kSecCSStrictValidate, rule);
    if (code) CFRelease(code);
    CFRelease(rule);
    return ok;
}

// Check only the signed parent's executable, entry point and subcommand. A Node interpreter
// started with a different script or flags is not an engine.
static BOOL serving(pid_t pid, NSString *script) {
    int mib[] = {CTL_KERN, KERN_PROCARGS2, pid};
    size_t size = ARG_MAX;
    NSMutableData *storage = [NSMutableData dataWithLength:size];
    char *start = storage.mutableBytes;
    if (sysctl(mib, 3, start, &size, NULL, 0) || size <= sizeof(int) || *(int *)start < 3) return NO;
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

static BOOL engineParent(void) {
    pid_t pid = getppid();
    NSString *bundle = NSBundle.mainBundle.bundlePath.stringByResolvingSymlinksInPath;
    NSString *folder = bundle.stringByDeletingLastPathComponent;
    if (![folder.lastPathComponent isEqualToString:@"computer.noindex"]) return NO;
    NSString *lib = folder.stringByDeletingLastPathComponent;
    NSString *script = [lib stringByAppendingPathComponent:@"engine.mjs"];
    if (![pathOf(pid) isEqualToString:[lib stringByAppendingPathComponent:@"node"]] ||
        !signedGuest(@{(__bridge NSString *)kSecGuestAttributePid: @(pid)}, @NODE_ID) ||
        !serving(pid, script)) return NO;
    NSData *js = [NSData dataWithContentsOfFile:script options:NSDataReadingMappedIfSafe error:nil];
    if (!js.length || js.length > UINT32_MAX) return NO;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(js.bytes, (CC_LONG)js.length, digest);
    NSMutableString *hash = [NSMutableString string];
    for (size_t i = 0; i < sizeof(digest); i++) [hash appendFormat:@"%02x", digest[i]];
    return [hash isEqualToString:@ENGINE_DIGEST] && pid == getppid();
}

static BOOL sibling(int fd) {
    uid_t uid;
    gid_t gid;
    audit_token_t token;
    socklen_t size = sizeof(token);
    if (getpeereid(fd, &uid, &gid) || uid != getuid() ||
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) || size != sizeof(token)) return NO;
    NSData *audit = [NSData dataWithBytes:&token length:sizeof(token)];
    return [pathOf(audit_token_to_pid(token)) isEqualToString:pathOf(getpid())] &&
        signedGuest(@{(__bridge NSString *)kSecGuestAttributeAudit: audit}, @APP_ID);
}

static int endpoint(NSString *path, BOOL server) {
    struct sockaddr_un addr = { .sun_family = AF_UNIX };
    if (![path getFileSystemRepresentation:addr.sun_path maxLength:sizeof(addr.sun_path)]) return -1;
    addr.sun_len = SUN_LEN(&addr);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    if (server ? (bind(fd, (struct sockaddr *)&addr, addr.sun_len) || listen(fd, 1))
               : connect(fd, (struct sockaddr *)&addr, addr.sun_len)) {
        close(fd);
        return -1;
    }
    return fd;
}

static BOOL pipes(int fd, BOOL send) {
    if (!sibling(fd)) return NO;
    char byte = 1;
    struct iovec data = {&byte, 1};
    int pair[2] = {STDIN_FILENO, STDOUT_FILENO};
    union { struct cmsghdr align; char bytes[CMSG_SPACE(sizeof(pair))]; } control = {0};
    struct msghdr msg = {.msg_iov = &data, .msg_iovlen = 1,
        .msg_control = control.bytes, .msg_controllen = sizeof(control.bytes)};
    if (send) {
        struct cmsghdr *header = CMSG_FIRSTHDR(&msg);
        header->cmsg_level = SOL_SOCKET;
        header->cmsg_type = SCM_RIGHTS;
        header->cmsg_len = CMSG_LEN(sizeof(pair));
        memcpy(CMSG_DATA(header), pair, sizeof(pair));
        return sendmsg(fd, &msg, 0) == 1;
    }
    if (recvmsg(fd, &msg, 0) != 1 || (msg.msg_flags & MSG_CTRUNC)) return NO;
    struct cmsghdr *header = CMSG_FIRSTHDR(&msg);
    if (!header || header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS ||
        header->cmsg_len != CMSG_LEN(sizeof(pair))) return NO;
    memcpy(pair, CMSG_DATA(header), sizeof(pair));
    if (dup2(pair[0], STDIN_FILENO) < 0 || dup2(pair[1], STDOUT_FILENO) < 0) return NO;
    for (int i = 0; i < 2; i++) if (pair[i] > STDOUT_FILENO) close(pair[i]);
    return YES;
}

extern BOOL unlocked(void);

int launch(NSArray<NSString *> *arguments) {
    if (!engineParent()) return 1;
    if (!unlocked()) { puts("locked"); return 0; }
    char directory[] = "/tmp/ct-host-XXXXXX";
    if (!mkdtemp(directory)) return 1;
    NSString *path = [[NSString stringWithUTF8String:directory] stringByAppendingPathComponent:@"pipe"];
    int listener = endpoint(path, YES);
    int fd = -1;
    if (listener >= 0) {
        NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
        config.createsNewApplicationInstance = YES;
        config.activates = config.addsToRecentItems = config.promptsUserIfNeeded = NO;
        config.arguments = @[@"--connect", path];
        [NSWorkspace.sharedWorkspace openApplicationAtURL:NSBundle.mainBundle.bundleURL
            configuration:config completionHandler:nil];
        struct pollfd wait = {.fd = listener, .events = POLLIN};
        if (poll(&wait, 1, 3500) > 0) fd = accept(listener, NULL, NULL);
        close(listener);
    }
    unlink(path.fileSystemRepresentation);
    rmdir(directory);
    if (fd < 0 || !pipes(fd, YES)) return 1;
    NSData *role = [NSJSONSerialization dataWithJSONObject:arguments options:0 error:nil];
    uint32_t length = (uint32_t)role.length;
    if (!length || length > 1024 || write(fd, &length, sizeof(length)) != sizeof(length) ||
        write(fd, role.bytes, length) != length) return 1;
    // Closing the engine's pipes ends the child. Stay until it has released the driver.
    char done;
    while (read(fd, &done, 1) > 0) {}
    return 0;
}

NSArray<NSString *> *receivePipes(NSString *path) {
    if (![path hasPrefix:@"/tmp/ct-host-"] || ![path.lastPathComponent isEqualToString:@"pipe"])
        return nil;
    alarm(4);
    int fd = endpoint(path, NO);
    if (fd < 0 || !pipes(fd, NO)) return nil;
    uint32_t size;
    if (recv(fd, &size, sizeof(size), MSG_WAITALL) != sizeof(size) || !size || size > 1024)
        return nil;
    NSMutableData *role = [NSMutableData dataWithLength:size];
    if (recv(fd, role.mutableBytes, size, MSG_WAITALL) != size) return nil;
    alarm(0);
    fcntl(fd, F_SETFD, FD_CLOEXEC);
    return [NSJSONSerialization JSONObjectWithData:role options:0 error:nil];
}
