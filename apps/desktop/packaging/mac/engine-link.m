// A short-lived child of the packaged engine. Only its two signed peers keep the channel.
#import <AppKit/AppKit.h>
#import "console-user.h"
#import "link-channel.h"
#import "link-trust.h"
#if LINK_ENABLED
#ifdef INSTALL_VERSION
#import "first-app.h"
#endif
#import "retire-host.h"
#import <poll.h>
#endif

typedef struct {
    pid_t pid;
    __strong NSString *desktop;
    __strong NSRunningApplication *recipient;
} Connection;

static bool parent(Connection *connection) {
    pid_t pid = connection->pid;
    NSString *program = pathOf(getpid());
    NSString *script = [program.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"engine.mjs"];
    return pid > 1 && pid == getppid() &&
        signedGuest(@{(__bridge NSString *)kSecGuestAttributePid: @(pid)}, @NODE_ID) &&
        serving(pid, script) && matchingEngine(program, pathOf(pid), @ENGINE_DIGEST) &&
        pid == getppid();
}

static const char *blocked(void) {
    if (!unlocked()) return "locked";
    CGDirectDisplayID screen = CGMainDisplayID();
    if (!screen || !CGDisplayIsActive(screen) || CGDisplayIsAsleep(screen)) return "display";
    return NULL;
}

static bool engine(void *raw) {
    return parent(raw) && !blocked();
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

// What the app says of itself, once it is certainly ours; nil for any other.
static NSDictionary *verifiedInfo(NSURL *url) {
    if (!verifiedProgram(url, @APP_ID)) return nil;
    return [NSDictionary dictionaryWithContentsOfURL:
        [url URLByAppendingPathComponent:@"Contents/Info.plist"] error:nil];
}

static bool trusted(NSURL *url) {
    NSDictionary *info = verifiedInfo(url);
    return supportsLink(info, @APP_ID);
}

static NSArray<NSURL *> *knownDesktops(void) {
    return [NSWorkspace.sharedWorkspace URLsForApplicationsWithBundleIdentifier:@APP_ID];
}

static NSArray<NSURL *> *runningDesktops(void) {
    NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:@APP_ID];
    if (!apps) return nil;
    NSMutableArray *running = [NSMutableArray array];
    for (NSRunningApplication *app in apps) {
        NSURL *url = app.bundleURL;
        if (!url) return nil;
        [running addObject:url];
    }
    return running;
}

static BOOL uniqueDesktop(NSString *selected) {
    return noOtherDesktop(selected, knownDesktops(), runningDesktops());
}

#if LINK_ENABLED
// This mode has no stream, launch, privacy request or path argument. The verified
// serving engine keeps stdin open only for the lifetime of the current approval.
static BOOL connected(Connection *connection) {
    struct pollfd owner = {.fd = STDIN_FILENO, .events = POLLIN};
    return connection->pid == getppid() && poll(&owner, 1, 0) == 0;
}
#endif

static const char *inspectDesktop(Connection *connection) {
#if LINK_ENABLED
    // Retire verified older copies before consulting Launch Services, for an
    // inspection, the final install check and a normal offer alike.
    if (!retireEngineHosts(pathOf(getpid()), ^BOOL(NSURL *node, NSURL *bundle) {
        return verifiedProgram(node, @NODE_ID) && verifiedProgram(bundle, @APP_ID) &&
            connected(connection) && engine(connection);
    })) return "failed";
#endif
    BOOL missing;
    NSArray *folders = @[@"/Applications",
        [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"]];
    NSString *path = onlyDesktop(folders, &missing);
    if (!uniqueDesktop(path) || (!path && !missing))
        return whyRefused(folders, knownDesktops(), runningDesktops());
    // "missing" is one the installer could put there. "absent": there is none either, and this
    // account can't write to Applications.
    if (!path) return !access("/Applications", W_OK | X_OK) ? "missing" : "absent";
    NSURL *app = [NSURL fileURLWithPath:path isDirectory:YES];
    if (!trusted(app)) return beforeLink(verifiedInfo(app), @APP_ID) ? "old" : "failed";
    connection->desktop = path;
    return "ready";
}

static bool installed(void *raw) {
    return !strcmp(inspectDesktop(raw), "ready") && engine(raw);
}

#if LINK_ENABLED
static int firstUse(Connection *connection, const char *mode) {
    if (!connected(connection) || !parent(connection)) return 1;
    if (!strcmp(mode, "--inspect")) {
        const char *status = blocked() ?: inspectDesktop(connection);
        if (!connected(connection)) return 1;
        puts(blocked() ?: status);
        return 0;
    }
#ifndef INSTALL_VERSION
    return 1;
#else
    if (strcmp(mode, "--install")) return 1;
    FirstAppChecks checks = {
        .connected = ^BOOL { return connected(connection); },
        .permitted = ^BOOL {
            return engine(connection) && !strcmp(inspectDesktop(connection), "missing");
        },
        .available = ^BOOL { return !blocked(); },
        .trusted = ^BOOL(NSURL *url) { return trusted(url); },
    };
#if defined(__arm64__)
    NSString *arch = @"arm64";
#elif defined(__x86_64__)
    NSString *arch = @"x64";
#else
#error Unsupported Mac target
#endif
    return installFirstApp(3, @"/Applications", @APP_ID, @INSTALL_VERSION, arch, &checks) ? 0 : 1;
#endif
}
#endif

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
        if (!linkEnabled || !getuid() || getuid() != geteuid()) return 1;
        Connection connection = { .pid = getppid() };
#if LINK_ENABLED
        if (argc == 2) return firstUse(&connection, argv[1]);
#endif
        if (argc != 1) return 1;
        LinkChecks checks = {&connection, engine, prepare, wake, desktop};
        // stdin ends the wait on cancellation. Descriptor 3 is the engine's private socket pair.
        return offerLink(inbox().fileSystemRepresentation, STDIN_FILENO, 3, 8000, &checks) ? 0 : 1;
    }
}
