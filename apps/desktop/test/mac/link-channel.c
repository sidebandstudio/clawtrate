// Exercise the real descriptor transfer. Only the identity and app launch decisions are stand-ins.
#include "../../packaging/mac/link-channel.h"
#include <assert.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

enum Scenario {
    Success, PreCancelled, NotASocket, BadParent, DifferentRelease, MissingApp, WrongApp,
    LaunchFailure, BadDesktopPeer, BadLinkPeer, ParentChanged, Stop, EngineExited, AppExited,
    ChannelClosed, EarlyData, NoReceipt, Timeout, Last
};
static enum Scenario scenario;
static int wakePipe[2], parent[2];
static int parentChecks;

static bool engine(void *unused) {
    ++parentChecks;
    return scenario != BadParent && scenario != DifferentRelease &&
        (scenario != ParentChanged || parentChecks == 1);
}
static bool installed(void *unused) {
    assert(parentChecks == 1);
    return scenario != MissingApp && scenario != WrongApp;
}
static bool wake(void *unused, const char *offer) {
    assert(parentChecks == 1);
    if (scenario == LaunchFailure) return false;
    assert(strlen(offer) == 7 && offer[0] == 'r');
    assert(write(wakePipe[1], offer, 7) == 7);
    return true;
}
static bool desktop(int fd, void *unused) {
    return scenario != BadDesktopPeer;
}
static bool linkPeer(int fd, void *unused) {
    if (scenario == Stop) assert(write(parent[1], "!", 1) == 1);
    if (scenario == AppExited) assert(!shutdown(fd, SHUT_RDWR));
    if (scenario == NoReceipt) {
        // Request the stream, discard the descriptor, and exit without confirming receipt.
        char byte = 1;
        assert(write(fd, &byte, 1) == 1);
        struct pollfd pending = {fd, POLLIN, 0};
        assert(poll(&pending, 1, 2000) == 1 && (pending.revents & POLLIN));
        return false;
    }
    return scenario != BadLinkPeer;
}

static bool marker(const char *root, char *name) {
    DIR *dir = opendir(root);
    if (!dir) { assert(errno == ENOENT); return false; }
    struct dirent *file;
    bool result = false;
    while ((file = readdir(dir))) {
        if (file->d_name[0] == '.') continue;
        assert(name); // After any outcome there must be no listener, marker or session folder.
        if (file->d_name[0] != 'r') continue;
        assert(!result && strlen(file->d_name) == 7);
        memcpy(name, file->d_name, 8);
        result = true;
    }
    closedir(dir);
    return result;
}

static void exercise(const char *root) {
    int streams[2];
    assert(!socketpair(AF_UNIX, SOCK_STREAM, 0, streams));
    assert(!pipe(parent) && !pipe(wakePipe));
    if (scenario == PreCancelled) assert(write(parent[1], "!", 1) == 1);
    pid_t child = fork();
    assert(child != -1);
    if (!child) {
        close(parent[1]);
        close(wakePipe[0]);
        close(streams[0]);
        LinkChecks checks = {NULL, engine, installed, wake, desktop};
        int channel = scenario == NotASocket ? parent[0] : streams[1];
        bool sent = offerLink(root, parent[0], channel, scenario == Timeout ? 30 : 2000, &checks);
        if (scenario == PreCancelled || scenario == NotASocket) assert(!parentChecks);
        _exit(sent ? 0 : 1);
    }
    close(parent[0]);
    close(wakePipe[1]);
    close(streams[1]);
    char byte, name[8] = {0}, offered[8] = {0};
    int received = -1;
    if (read(wakePipe[0], offered, 7) == 7) {
        assert(scenario == Success || scenario > LaunchFailure);
        if (scenario == EngineExited) close(parent[1]);
        else if (scenario == ChannelClosed) close(streams[0]);
        else if (scenario == EarlyData) assert(write(streams[0], "!", 1) == 1);
        else if (scenario != Timeout) {
            assert(marker(root, name));
            assert(!strcmp(name, offered));
            assert(takeLink(root, "r../bad", 1, linkPeer) < 0);
            received = takeLink(root, name, 2000, linkPeer);
        }
    } else assert(scenario >= PreCancelled && scenario <= LaunchFailure);
    close(wakePipe[0]);
    int status;
    assert(waitpid(child, &status, 0) == child && WIFEXITED(status));
    assert(WEXITSTATUS(status) == (scenario == Success ? 0 : 1));
    assert(!marker(root, NULL));
    assert(takeLink(root, name, 1, linkPeer) < 0);
    if (scenario == Success) {
        assert(received >= 0 && (fcntl(received, F_GETFD) & FD_CLOEXEC));
        // Link has already exited. The two endpoints now talk directly.
        assert(write(streams[0], "a", 1) == 1 && read(received, &byte, 1) == 1 && byte == 'a');
        assert(write(received, "b", 1) == 1 && read(streams[0], &byte, 1) == 1 && byte == 'b');
        close(received);
    } else assert(received < 0);
    if (scenario != ChannelClosed) {
        ssize_t n = read(streams[0], &byte, 1);
        assert(n == 0 || (scenario == EarlyData && n < 0 && errno == ECONNRESET));
        close(streams[0]);
    }
    if (scenario != EngineExited) close(parent[1]);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    signal(SIGPIPE, SIG_IGN);
    alarm(12);
    assert(!linkEnabled);
    assert(!linkDirectory("relative") && !linkDirectory(NULL));
    assert(!mkdir(argv[1], 0700));
    assert(!chmod(argv[1], 0755) && !linkDirectory(argv[1]));
    assert(!chmod(argv[1], 0700) && linkDirectory(argv[1]));
    for (scenario = Success; scenario != Last; ++scenario) exercise(argv[1]);
    return 0;
}
