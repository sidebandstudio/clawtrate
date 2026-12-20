// A short-lived child of the packaged engine. Only its two signed peers keep the channel.
#import <AppKit/AppKit.h>
#import "console-user.h"
#import "link-channel.h"
#import "link-trust.h"
#if LINK_ENABLED
#import "retire-host.h"
#endif

typedef struct {
    pid_t pid;
    __strong NSString *desktop;
    __strong NSRunningApplication *recipient;
} Connection;

static bool engine(void *raw) {
    Connection *connection = raw;
    pid_t pid = connection->pid;
    NSString *program = pathOf(getpid());
    NSString *script = [program.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"engine.mjs"];
    return pid > 1 && pid == getppid() &&
        signedGuest(@{(__bridge NSString *)kSecGuestAttributePid: @(pid)}, @NODE_ID) &&
        serving(pid, script) && matchingEngine(program, pathOf(pid), @ENGINE_DIGEST) &&
        pid == getppid() && unlocked();
}

static BOOL verifiedProgram(NSURL *url, NSString *identifier) {
    SecStaticCodeRef code = NULL;
    SecRequirementRef rule = requirement(identifier);
    if (!rule) return false;
    BOOL valid = !SecStaticCodeCreateWithPath((__bridge CFURLRef)url, 0, &code) &&
        !SecStaticCodeCheckValidity(code, kSecCSStrictValidate | kSecCSCheckAllArchitectures |
                                    kSecCSCheckNestedCode | kSecCSNoNetworkAccess, rule);
    if (code) CFRelease(code);
    CFRelease(rule);
    return valid;
}

static bool installed(void *raw) {
    Connection *connection = raw;
#if LINK_ENABLED
    if (!retireEngineHosts(pathOf(getpid()), ^BOOL(NSURL *node, NSURL *bundle) {
        return verifiedProgram(node, @NODE_ID) && verifiedProgram(bundle, @APP_ID) && engine(raw);
    })) return false;
#endif
    NSString *path = onlyDesktop(@[@"/Applications", [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"]]);
    if (!path) return false;
    connection->desktop = path;
    NSURL *url = [NSURL fileURLWithPath:path isDirectory:YES];
    if (!verifiedProgram(url, @APP_ID)) return false;
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfURL:
        [url URLByAppendingPathComponent:@"Contents/Info.plist"] error:nil];
    return supportsLink(info, @APP_ID);
}

// Pin a running recipient before the marker becomes visible. If it quits,
// the same installed program in a new process cannot inherit its invitation.
static bool selectRecipient(Connection *connection) {
    if (connection->recipient) return !connection->recipient.terminated;
    NSArray *running = [NSRunningApplication runningApplicationsWithBundleIdentifier:@APP_ID];
    if (!running || running.count > 1) return false;
    NSRunningApplication *app = running.firstObject;
    if (app && (app.terminated || ![app.bundleURL.path isEqual:connection->desktop])) return false;
    connection->recipient = app;
    return true;
}

static bool prepare(void *raw) {
    return installed(raw) && selectRecipient(raw);
}

static bool wake(void *raw, const char *marker) {
    Connection *connection = raw;
    if (!selectRecipient(connection)) return false;
    if (connection->recipient) return true;
    NSURL *url = [NSURL fileURLWithPath:connection->desktop isDirectory:YES];
    NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
    config.activates = config.addsToRecentItems = config.promptsUserIfNeeded = NO;
    config.allowsRunningApplicationSubstitution = NO;
    config.hides = YES;
    config.arguments = @[[NSString stringWithFormat:@"--computer-link=%s", marker]];
    [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:config completionHandler:nil];
    return true;
}

static bool desktop(int fd, void *raw) {
    Connection *connection = raw;
    NSString *expected = [connection->desktop stringByAppendingPathComponent:@"Contents/MacOS/Clawtrate"];
    pid_t pid = 0;
    NSString *path = signedPeerProcess(fd, @APP_ID, &pid);
    if (!path || connection->recipient.terminated) return false;
    NSRunningApplication *peer = connection->recipient
        ? [NSRunningApplication runningApplicationWithProcessIdentifier:pid] : nil;
    return matchingDesktop(expected, path, connection->recipient, peer);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (!linkEnabled || argc != 1 || !getuid() || getuid() != geteuid()) return 1;
        Connection connection = { .pid = getppid() };
        LinkChecks checks = {&connection, engine, prepare, wake, desktop};
        // stdin ends the wait on cancellation. Descriptor 3 is the engine's private socket pair.
        return offerLink(inbox().fileSystemRepresentation, STDIN_FILENO, 3, 8000, &checks) ? 0 : 1;
    }
}
