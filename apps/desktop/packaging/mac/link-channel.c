#include "link-channel.h"
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

// The release build supplies this constant to both binaries. No runtime override.
const bool linkEnabled = LINK_ENABLED;

typedef struct sockaddr_un Address;
typedef char Path[sizeof(((Address *)0)->sun_path)];

static bool own(const char *path, mode_t type) {
    struct stat entry;
    return !lstat(path, &entry) && (entry.st_mode & S_IFMT) == type &&
        entry.st_uid == getuid() && !(entry.st_mode & 077);
}

bool linkDirectory(const char *root) {
    if (!root || *root != '/' || strlen(root) + 12 >= sizeof(Path)) return false;
    mkdir(root, 0700);
    return own(root, S_IFDIR);
}

static int localSocket(void) {
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
#ifdef SO_NOSIGPIPE
    int on = 1;
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on))) {
        close(fd);
        return -1;
    }
#endif
    if (fcntl(fd, F_SETFD, FD_CLOEXEC) || fcntl(fd, F_SETFL, O_NONBLOCK)) {
        close(fd);
        return -1;
    }
    return fd;
}

static bool ready(int fd, int parent, int channel, int timeout) {
    // Stop, a closed engine or data sent before the handoff all cancel the invitation.
    struct pollfd fds[] = {{fd, POLLIN, 0}, {parent, POLLIN, 0}, {channel, POLLIN, 0}};
    // The last acknowledgement can arrive together with POLLHUP.
    return poll(fds, 3, timeout) == 1 && (fds[0].revents & POLLIN);
}

static bool cancelled(int parent, int channel) {
    struct pollfd fds[] = {{parent, POLLIN, 0}, {channel, POLLIN, 0}};
    return poll(fds, 2, 0) != 0;
}

// Accept just one open Unix stream, never a file or a listening socket.
static bool stream(int fd) {
    Address addr = {0};
    socklen_t length = sizeof(addr);
    int type;
    socklen_t size = sizeof(type);
    return !getpeername(fd, (struct sockaddr *)&addr, &length) && addr.sun_family == AF_UNIX &&
        !getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &size) && type == SOCK_STREAM;
}

static int descriptor(int peer, int sending) {
    char byte = 1;
    struct iovec data = {&byte, 1};
    union { struct cmsghdr align; char bytes[CMSG_SPACE(sizeof(int))]; } control = {0};
    struct msghdr msg = {.msg_iov = &data, .msg_iovlen = 1,
        .msg_control = control.bytes, .msg_controllen = sizeof(control.bytes)};
    if (sending >= 0) {
        struct cmsghdr *header = CMSG_FIRSTHDR(&msg);
        header->cmsg_level = SOL_SOCKET;
        header->cmsg_type = SCM_RIGHTS;
        header->cmsg_len = CMSG_LEN(sizeof(sending));
        memcpy(CMSG_DATA(header), &sending, sizeof(sending));
        return sendmsg(peer, &msg, 0) == 1 ? 0 : -1;
    }
    if (recvmsg(peer, &msg, 0) != 1) return -1;
    struct cmsghdr *header = CMSG_FIRSTHDR(&msg);
    if (!header || header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS)
        return -1;
    // On some platforms the alignment padding can fit a second descriptor. Close every
    // received descriptor if the message isn't exactly one connected stream.
    const unsigned char *handles = CMSG_DATA(header);
    if (byte != 1 || (msg.msg_flags & MSG_CTRUNC) || header->cmsg_len != CMSG_LEN(sizeof(int))) {
        for (size_t off = 0; CMSG_LEN(off + sizeof(int)) <= header->cmsg_len; off += sizeof(int)) {
            int extra;
            memcpy(&extra, handles + off, sizeof(extra));
            close(extra);
        }
        return -1;
    }
    int received;
    memcpy(&received, handles, sizeof(received));
    if (!stream(received) || fcntl(received, F_SETFD, FD_CLOEXEC)) {
        close(received);
        return -1;
    }
    return received;
}

bool offerLink(const char *root, int parent, int channel, int timeout, const LinkChecks *checks) {
    if (!stream(channel) || cancelled(parent, channel) || !checks->parent(checks->context) ||
        !checks->installed(checks->context) || !linkDirectory(root)) return false;
    Path folder, offer;
    Address addr = {.sun_family = AF_UNIX};
    snprintf(folder, sizeof(folder), "%s/cXXXXXX", root);
    if (!mkdtemp(folder)) return false;
    snprintf(offer, sizeof(offer), "%s/r%s", root, folder + strlen(folder) - 6);
    snprintf(addr.sun_path, sizeof(addr.sun_path), "%s/fd", folder);

    int peer = -1, listener = localSocket(), marker = -1;
    if (listener >= 0 && !bind(listener, (struct sockaddr *)&addr, sizeof(addr)) &&
        !chmod(addr.sun_path, 0600) && !listen(listener, 1)) {
        // A cold app may consider only this invitation from its first listing.
        marker = open(offer, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC | O_NOFOLLOW, 0600);
        if (marker >= 0 && !cancelled(parent, channel) &&
            checks->wake(checks->context, offer + strlen(root) + 1) &&
            ready(listener, parent, channel, timeout)) peer = accept(listener, NULL, NULL);
    }
    if (listener >= 0) close(listener);
    if (marker >= 0) { close(marker); unlink(offer); }
    unlink(addr.sun_path);
    rmdir(folder);
    if (peer < 0) return false;
    // The app acknowledges only after checking us. Recheck the engine before handoff.
    char ack;
    bool ok = checks->desktop(peer, checks->context) && ready(peer, parent, channel, timeout) &&
        read(peer, &ack, 1) == 1 && ack == 1 && checks->parent(checks->context) &&
        !cancelled(parent, channel) && !descriptor(peer, channel);
    // On macOS, exiting while the descriptor is in flight can leave the app with
    // a stream that immediately reads EOF. Keep our copy until the app has its own.
    // The app can now use the stream, so data on it no longer cancels the offer.
    if (ok) ok = ready(peer, parent, -1, timeout) && read(peer, &ack, 1) == 1 && ack == 2;
    close(peer);
    return ok;
}

int takeLink(const char *root, const char *name, int timeout, CheckPeer check) {
    if (!name || strlen(name) != 7 || *name != 'r' ||
        strspn(name + 1, "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") != 6 ||
        !linkDirectory(root)) return -1;
    Path folder, offer;
    Address addr = {.sun_family = AF_UNIX};
    snprintf(folder, sizeof(folder), "%s/c%s", root, name + 1);
    snprintf(offer, sizeof(offer), "%s/%s", root, name);
    snprintf(addr.sun_path, sizeof(addr.sun_path), "%s/fd", folder);
    if (!own(offer, S_IFREG) || !own(folder, S_IFDIR) || !own(addr.sun_path, S_IFSOCK)) return -1;
    int fd = localSocket();
    if (fd < 0) return -1;
    int channel = -1;
    char ack = 1;
    if (!connect(fd, (struct sockaddr *)&addr, sizeof(addr)) && check(fd, NULL) &&
        write(fd, &ack, 1) == 1 && ready(fd, -1, -1, timeout)) channel = descriptor(fd, -1);
    ack = 2;
    if (channel >= 0 && write(fd, &ack, 1) != 1) {
        close(channel);
        channel = -1;
    }
    close(fd);
    return channel;
}
