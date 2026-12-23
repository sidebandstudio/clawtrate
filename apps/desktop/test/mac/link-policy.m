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

// The answer a refused choice gets, or "allowed", as engine-link.m reads the same two rules.
static const char *answer(NSArray *folders, NSArray *known, NSArray *running) {
    BOOL missing;
    NSString *path = onlyDesktop(folders, &missing);
    if (noOtherDesktop(path, known, running) && (path || missing)) return path ? "allowed" : "missing";
    return whyRefused(folders, known, running);
}

static int copies(NSString *root) {
    NSFileManager *files = NSFileManager.defaultManager;
    NSString *(^app)(NSString *) = ^(NSString *folder) {
        NSString *path = [NSString pathWithComponents:@[root, folder, @"Clawtrate.app"]];
        assert([files createDirectoryAtPath:path withIntermediateDirectories:YES attributes:nil error:nil]);
        return path;
    };
    NSURL *(^url)(NSString *) = ^(NSString *path) { return [NSURL fileURLWithPath:path isDirectory:YES]; };
    NSString *(^folder)(NSString *) = ^(NSString *name) { return [root stringByAppendingPathComponent:name]; };
    NSURL *main = url(app(@"main")), *home = url(app(@"home")), *loose = url(app(@"downloads"));
    NSURL *gone = url(folder(@"removed/Clawtrate.app"));
    NSURL *temporary = url(app(@"AppTranslocation/1/d")), *renamed = url(folder(@"named/Clawtrate 2.app"));
    assert([files createDirectoryAtURL:renamed withIntermediateDirectories:YES attributes:nil error:nil]);
    NSURL *locked = url(app(@"locked")), *link = url(folder(@"link/Clawtrate.app"));
    assert([files createDirectoryAtPath:folder(@"empty") withIntermediateDirectories:NO attributes:nil error:nil]);
    assert([files createDirectoryAtPath:folder(@"link") withIntermediateDirectories:NO attributes:nil error:nil]);
    assert(!symlink(main.fileSystemRepresentation, link.fileSystemRepresentation));
    assert(!chmod(folder(@"locked").fileSystemRepresentation, 0));
    NSArray *one = @[folder(@"main"), folder(@"empty")], *both = @[folder(@"main"), folder(@"home")];
    NSArray *none = @[folder(@"empty")], *linked = @[folder(@"main"), folder(@"link")];
    NSArray *named = @[folder(@"named")], *beside = @[folder(@"main"), folder(@"named")];
    NSArray *noList = nil;
    struct { const char *name; NSArray *folders, *known, *running; const char *expected; } cases[] = {
        {"one copy, open", one, @[main], @[main], "allowed"},
        {"a leftover registration for a removed copy", one, @[main, gone], @[], "allowed"},
        {"no copy anywhere", none, @[gone], @[], "missing"},
        {"a second copy macOS knows of", one, @[main, loose], @[], "copies"},
        {"a second copy that is open", one, @[main], @[loose], "copies"},
        {"both copies open", one, @[main], @[main, loose], "copies"},
        {"one in each Applications folder", both, @[main, home], @[], "copies"},
        {"one in each Applications folder, neither registered", both, @[], @[], "copies"},
        {"a second copy beside a leftover registration", one, @[main, gone, loose], @[], "copies"},
        {"a second copy in Applications under another name", beside, @[main, renamed], @[], "copies"},
        {"none in Applications, one elsewhere", none, @[loose], @[], "outside"},
        {"none in Applications, one open elsewhere", none, @[], @[loose], "outside"},
        {"none in Applications, two elsewhere", none, @[loose, home], @[loose], "outside"},
        {"none in Applications, one elsewhere run from a temporary folder", none, @[loose], @[temporary], "outside"},
        {"the one copy, run from a temporary folder", one, @[main], @[temporary], "failed"},
        {"the only copy, in Applications under another name", named, @[renamed], @[], "failed"},
        {"none in Applications, one that can't be read elsewhere", none, @[locked], @[], "failed"},
        {"none in Applications, a link elsewhere", none, @[link], @[], "failed"},
        {"the one copy opened twice", one, @[main], @[main, main], "failed"},
        {"a link to the one copy", one, @[main, link], @[], "failed"},
        {"a link to it in the other Applications folder", linked, @[main], @[], "failed"},
        {"a second copy deleted while it runs", one, @[main], @[gone], "failed"},
        {"a path that can't be read", one, @[main, locked], @[], "failed"},
        {"a second copy and a path that can't be read", one, @[main, loose, locked], @[], "failed"},
        {"a registration that is no file", one, @[main, [NSURL URLWithString:@"https://example.com"]], @[], "failed"},
        {"no list of known copies", one, noList, @[loose], "failed"},
        {"no list of open copies", one, @[main, loose], noList, "failed"},
    };
    int wrong = 0;
    for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); i++) {
        const char *got = answer(cases[i].folders, cases[i].known, cases[i].running);
        if (!strcmp(got, cases[i].expected)) continue;
        fprintf(stderr, "%s: %s, not %s\n", cases[i].name, got, cases[i].expected);
        wrong = 1;
    }
    assert(!chmod(folder(@"locked").fileSystemRepresentation, 0700));
    return wrong;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 2) return copies([NSString stringWithUTF8String:argv[1]].stringByResolvingSymlinksInPath);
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
        BOOL missing = NO;
        NSURL *one = [NSURL fileURLWithPath:app isDirectory:YES];
        NSURL *two = [NSURL fileURLWithPath:duplicate isDirectory:YES];
        assert(!onlyDesktop(folders, &missing) && missing);
        assert(noOtherDesktop(nil, @[one], @[]));
        assert(!noOtherDesktop(nil, @[], @[one]));
        assert(!mkdir(app.fileSystemRepresentation, 0700));
        assert([onlyDesktop(folders, &missing) isEqual:app] && !missing);
        assert(noOtherDesktop(app, @[one], @[one]));
        assert(!noOtherDesktop(app, @[one], @[two]));
        assert(!noOtherDesktop(app, @[one], (@[one, one])));
        assert(!noOtherDesktop(nil, @[one], @[]));
        assert(!noOtherDesktop(app, nil, @[]));
        assert(!mkdir(duplicate.fileSystemRepresentation, 0700));
        assert(!onlyDesktop(folders, &missing) && !missing);
        assert(!noOtherDesktop(app, (@[one, two]), @[]));
        assert(!rmdir(app.fileSystemRepresentation));
        assert([onlyDesktop(folders, &missing) isEqual:duplicate] && !missing);
        assert(noOtherDesktop(duplicate, (@[one, two]), @[]));
        assert(!symlink(duplicate.fileSystemRepresentation, app.fileSystemRepresentation));
        assert(!onlyDesktop(@[root], &missing) && !missing);
        assert(!noOtherDesktop(duplicate, @[one], @[]));
        assert(!unlink(app.fileSystemRepresentation));
        assert([@"invalid" writeToFile:app atomically:YES encoding:NSUTF8StringEncoding error:nil]);
        assert(!onlyDesktop(@[root], &missing) && !missing);
        NSMutableDictionary *info = [@{@"CFBundleIdentifier":@"example.desktop",
                                       @"CFBundleExecutable":@"Clawtrate"} mutableCopy];
        assert(!supportsLink(info, @"example.desktop")); // an older app
        assert(beforeLink(info, @"example.desktop"));
        assert(!beforeLink(info, @"example.other"));
        assert(!supportsLink(nil, @"example.desktop") && !beforeLink(nil, @"example.desktop"));
        info[@"ClawtrateComputerLink"] = @"2";
        assert(!supportsLink(info, @"example.desktop") && !beforeLink(info, @"example.desktop"));
        info[@"ClawtrateComputerLink"] = @"1";
        assert(supportsLink(info, @"example.desktop") && !beforeLink(info, @"example.desktop"));
        assert(!supportsLink(info, @"example.other"));
        info[@"CFBundleExecutable"] = @"Other";
        assert(!supportsLink(info, @"example.desktop"));
    }
    return 0;
}
