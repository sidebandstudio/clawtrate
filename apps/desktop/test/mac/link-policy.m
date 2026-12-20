// Fixture files and argument blocks only. Never inspect an installed app or a running process.
#import "../../packaging/mac/link-policy.h"
#import <assert.h>
#import <unistd.h>

static BOOL serves(NSArray<NSString *> *args, NSString *script, BOOL truncate) {
    int argc = (int)args.count;
    NSMutableData *block = [NSMutableData dataWithBytes:&argc length:sizeof(argc)];
    [block appendBytes:"node\0\0" length:6];
    for (NSString *arg in args) [block appendBytes:arg.UTF8String length:strlen(arg.UTF8String) + 1];
    return servingArguments(block.mutableBytes, block.length - truncate, script);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        assert(argc == 3);
        NSString *root = [NSString stringWithUTF8String:argv[1]].stringByResolvingSymlinksInPath;
        NSString *digest = [NSString stringWithUTF8String:argv[2]];
        NSString *desktop = @"/Applications/Clawtrate.app/Contents/MacOS/Clawtrate";
        NSUUID *first = NSUUID.UUID;
        NSUUID *same = [[NSUUID alloc] initWithUUIDString:first.UUIDString];
        assert(matchingDesktop(desktop, desktop, nil, nil));
        assert(matchingDesktop(desktop, desktop, first, same));
        assert(!matchingDesktop(desktop, desktop, first, NSUUID.UUID));
        assert(!matchingDesktop(desktop, desktop, first, nil));
        assert(!matchingDesktop(desktop, nil, first, same));
        assert(!matchingDesktop(desktop, @"a different app", first, same));
        NSString *lib = [root stringByAppendingPathComponent:@"lib"];
        NSString *node = [lib stringByAppendingPathComponent:@"node"];
        NSString *link = [lib stringByAppendingPathComponent:@"ClawtrateLink"];
        NSString *entry = [lib stringByAppendingPathComponent:@"engine.mjs"];
        assert(!mkdir(lib.fileSystemRepresentation, 0700));
        assert(!matchingEngine(link, node, digest));
        assert([@"engine" writeToFile:entry atomically:YES encoding:NSUTF8StringEncoding error:nil]);
        assert(matchingEngine(link, node, digest));
        assert(!matchingEngine(link, @"/another/node", digest));
        assert(!matchingEngine(node, node, digest));
        assert(!matchingEngine(link, node, @"different release"));
        assert(serves((@[node, entry, @"serve", @"--home", root]), entry, NO));
        assert(!serves((@[node, entry, @"serve"]), entry, YES));
        assert(!serves((@[node, entry]), entry, NO));
        assert(!serves((@[node, entry, @"update"]), entry, NO));
        assert(!serves((@[node, @"--inspect", entry, @"serve"]), entry, NO));
        assert(!serves((@[node, link, @"serve"]), entry, NO));
        NSString *other = [root stringByAppendingPathComponent:@"elsewhere"];
        assert(!rename(entry.fileSystemRepresentation, other.fileSystemRepresentation));
        assert(!symlink(other.fileSystemRepresentation, entry.fileSystemRepresentation));
        assert(!matchingEngine(link, node, digest));

        NSString *app = [root stringByAppendingPathComponent:@"Clawtrate.app"];
        NSString *duplicate = [lib stringByAppendingPathComponent:@"Clawtrate.app"];
        NSArray *folders = @[root, lib];
        assert(!onlyDesktop(folders));
        assert(!mkdir(app.fileSystemRepresentation, 0700));
        assert([onlyDesktop(folders) isEqual:app]);
        assert(!mkdir(duplicate.fileSystemRepresentation, 0700));
        assert(!onlyDesktop(folders));
        assert(!rmdir(app.fileSystemRepresentation));
        assert([onlyDesktop(folders) isEqual:duplicate]);
        assert(!symlink(duplicate.fileSystemRepresentation, app.fileSystemRepresentation));
        assert(!onlyDesktop(@[root]));
        NSMutableDictionary *info = [@{@"CFBundleIdentifier":@"example.desktop",
                                       @"CFBundleExecutable":@"Clawtrate"} mutableCopy];
        assert(!supportsLink(info, @"example.desktop")); // an older app
        info[@"ClawtrateComputerLink"] = @"1";
        assert(supportsLink(info, @"example.desktop"));
        assert(!supportsLink(info, @"example.other"));
        info[@"CFBundleExecutable"] = @"Other";
        assert(!supportsLink(info, @"example.desktop"));
    }
    return 0;
}
