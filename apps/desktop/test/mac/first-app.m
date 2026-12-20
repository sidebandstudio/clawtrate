// A fake installer target and an inert executable. No signing, app launch or Mac permissions.
#import "first-app.h"

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 5) return 1;
        NSString *folder = @(argv[1]);
        NSString *test = @(argv[2]);
        if (![folder.lastPathComponent isEqual:@"MockApplications"]) return 1;
        NSString *target = [folder stringByAppendingPathComponent:@"Clawtrate.app"];
        __block int reads = 0, checks = 0, signatures = 0;
        __block BOOL live = YES, unlocked = YES, awake = YES;
        BOOL (^available)(void) = ^BOOL { return unlocked && awake; };
        FirstAppChecks standIn = {
            .connected = ^BOOL {
                ++reads;
                return live && (![test isEqual:@"stop-unpacking"] || reads < 3);
            },
            .permitted = ^BOOL {
                ++checks;
                if (checks == 2 && [test isEqual:@"locked"]) unlocked = NO;
                if (!available()) return NO;
                // The early check passed. Change state while the final scan is in progress.
                if (checks == 2) {
                    if ([test isEqual:@"competing"] && mkdir(target.fileSystemRepresentation, 0700))
                        abort();
                    if ([test isEqual:@"lock-during-scan"]) unlocked = NO;
                    if ([test isEqual:@"sleep-during-scan"]) awake = NO;
                    if ([test isEqual:@"stop-during-scan"]) live = NO;
                }
                return YES;
            },
            .available = available,
            .trusted = ^BOOL(NSURL *url) {
                ++signatures;
                if (![url.lastPathComponent isEqual:@"candidate.noindex"] ||
                    ![url.URLByDeletingLastPathComponent.lastPathComponent hasSuffix:@".noindex"] ||
                    [NSFileManager.defaultManager fileExistsAtPath:target]) abort();
                if ([test isEqual:@"replaced"]) {
                    NSString *old = [url.path stringByAppendingString:@".old"];
                    if (rename(url.fileSystemRepresentation, old.fileSystemRepresentation) ||
                        mkdir(url.fileSystemRepresentation, 0700)) abort();
                }
                if ([test isEqual:@"stop-checked"]) live = NO;
                return ![test isEqual:@"untrusted"];
            }
        };
        BOOL ok = installFirstApp(3, folder, @"dev.fixture.desktop", @(argv[3]), @(argv[4]), &standIn);
        printf("%s %d %d\n", ok ? "installed" : "refused", checks, signatures);
    }
    return 0;
}
