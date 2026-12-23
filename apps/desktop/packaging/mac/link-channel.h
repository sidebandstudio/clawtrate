// One private invitation per connection. The socket passes only the engine's open descriptor.
// Neither endpoint accepts commands or a path from its peer.
#pragma once
#include <stdbool.h>

extern const bool linkEnabled;

typedef bool (*CheckPeer)(int fd, void *context);
typedef struct {
    void *context;
    bool (*parent)(void *);
    bool (*installed)(void *);
    bool (*wake)(void *, const char *marker);
    CheckPeer desktop;
} LinkChecks;

bool linkDirectory(const char *root);
bool offerLink(const char *root, int parent, int channel, int timeout, const LinkChecks *checks);
int takeLink(const char *root, const char *name, int timeout, CheckPeer check);
