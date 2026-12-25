// Starts a program as a program of its own for macOS, and becomes it: the same process, so its
// number, its folder, environment, streams and exit code are the program's.
//
//   ClawtrateEngineLauncher <program> [argument…]
//
// It adds nothing and reads nothing. 127 when the program isn't there, 126 when it can't start.
#import <errno.h>
#import <spawn.h>

extern char **environ;
extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *, int)
    __attribute__((weak_import));

int main(int argc, char *argv[]) {
    posix_spawnattr_t own;
    if (argc < 2 || !responsibility_spawnattrs_setdisclaim || posix_spawnattr_init(&own) ||
        posix_spawnattr_setflags(&own, POSIX_SPAWN_SETEXEC) ||
        responsibility_spawnattrs_setdisclaim(&own, 1))
        return 126;
    return posix_spawn(NULL, argv[1], NULL, &own, argv + 1, environ) == ENOENT ? 127 : 126;
}
