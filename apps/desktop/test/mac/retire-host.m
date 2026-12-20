// The test supplies a temporary engine tree. No launch or system signature checks.
#import "../../packaging/mac/retire-host.h"
#import <assert.h>

int main(int argc, char **argv) {
    @autoreleasepool {
        assert(argc == 3);
        NSString *program = [NSString stringWithUTF8String:argv[1]];
        NSString *action = [NSString stringWithUTF8String:argv[2]];
        __block int checks = 0;
        BOOL ok = retireEngineHosts(program, ^BOOL(NSURL *node, NSURL *bundle) {
            checks++;
            assert([node.lastPathComponent isEqual:@"node"]);
            assert([node.URLByDeletingLastPathComponent isEqual:
                bundle.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent]);
            NSString *info = [bundle.path stringByAppendingPathComponent:@"Contents/Info.plist"];
            assert(!access(info.fileSystemRepresentation, R_OK));
            if ([action isEqual:@"replace"]) {
                // A file changed while its signature was being checked.
                assert([@"other" writeToFile:info atomically:YES encoding:NSUTF8StringEncoding error:nil]);
            }
            if ([action isEqual:@"compete"]) {
                NSString *other = [bundle.URLByDeletingLastPathComponent.path
                    stringByAppendingPathComponent:@"retired.noindex"];
                assert(!mkdir(other.fileSystemRepresentation, 0700));
            }
            if ([action isEqual:@"switch"]) {
                NSString *root = program.stringByDeletingLastPathComponent
                    .stringByDeletingLastPathComponent.stringByDeletingLastPathComponent;
                NSString *current = [root stringByAppendingPathComponent:@"current"];
                assert(!unlink(current.fileSystemRepresentation));
                assert(!symlink("0.2.97", current.fileSystemRepresentation));
            }
            return ![action isEqual:@"reject"];
        });
        printf("%s %d\n", ok ? "ready" : "blocked", checks);
    }
    return 0;
}
