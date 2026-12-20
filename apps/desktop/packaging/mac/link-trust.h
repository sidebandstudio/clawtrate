// Requirements shared by the engine and the installed desktop.
#pragma once
#import "link-policy.h"
#import <Security/Security.h>
#import <libproc.h>
#import <sys/sysctl.h>
#import <unistd.h>

static inline NSString *pathOf(pid_t pid) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (pid <= 1 || proc_pidpath(pid, path, sizeof(path)) <= 0) return nil;
    return [NSString stringWithUTF8String:path].stringByResolvingSymlinksInPath;
}

static inline SecRequirementRef requirement(NSString *identifier) {
    NSString *text = [NSString stringWithFormat:@"%@ and identifier \"%@\"", @TEAM_REQUIREMENT, identifier];
    SecRequirementRef result = NULL;
    if (SecRequirementCreateWithString((__bridge CFStringRef)text, 0, &result)) return NULL;
    return result;
}

static inline BOOL signedGuest(NSDictionary *attributes, NSString *identifier) {
    SecCodeRef guest = NULL;
    SecRequirementRef rule = requirement(identifier);
    if (!rule) return NO;
    BOOL ok = !SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes, 0, &guest)
        && !SecCodeCheckValidity(guest, 0, rule);
    if (guest) CFRelease(guest);
    CFRelease(rule);
    return ok;
}

// Check only the signed parent's executable, entry point and subcommand. A Node interpreter
// started with a different script or flags is not an engine.
static inline BOOL serving(pid_t pid, NSString *script) {
    int mib[] = {CTL_KERN, KERN_PROCARGS2, pid};
    size_t size = ARG_MAX;
    NSMutableData *storage = [NSMutableData dataWithLength:size];
    char *start = storage.mutableBytes;
    if (sysctl(mib, 3, start, &size, NULL, 0) || size > storage.length) return NO;
    return servingArguments(start, size, script);
}

// The kernel supplies this socket's peer, including its process generation. Never accept
// a PID, team or bundle identity from the invitation.
#import <bsm/libbsm.h>
#import <sys/socket.h>
#import <sys/un.h>

static inline NSString *signedPeerProcess(int fd, NSString *identifier, pid_t *pid) {
    uid_t uid;
    gid_t gid;
    audit_token_t token;
    socklen_t size = sizeof(token);
    if (!getuid() || getpeereid(fd, &uid, &gid) || uid != getuid() ||
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) || size != sizeof(token)) return nil;
    NSData *audit = [NSData dataWithBytes:&token length:sizeof(token)];
    pid_t peer = audit_token_to_pid(token);
    NSString *path = pathOf(peer);
    if (!path || !signedGuest(@{(__bridge NSString *)kSecGuestAttributeAudit: audit}, identifier))
        return nil;
    if (pid) *pid = peer;
    return path;
}

static inline NSString *signedPeer(int fd, NSString *identifier) {
    return signedPeerProcess(fd, identifier, NULL);
}

static inline NSString *inbox(void) {
    char root[PATH_MAX];
    size_t length = confstr(_CS_DARWIN_USER_TEMP_DIR, root, sizeof(root));
    if (!length || length > sizeof(root)) return nil;
    return [[NSString stringWithUTF8String:root] stringByAppendingPathComponent:@"clawtrate-link"];
}
