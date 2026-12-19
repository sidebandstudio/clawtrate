// Loading registers two functions and does no work. Only the installed app can accept an offer.
#import <node_api.h>
#import "link-channel.h"
#import "link-trust.h"

static bool desktop(void) {
    return linkEnabled && getuid() && geteuid() == getuid() &&
        signedGuest(@{(__bridge NSString *)kSecGuestAttributePid: @(getpid())}, @APP_ID);
}

static bool engineLink(int fd, void *unused) {
    return [signedPeer(fd, @LINK_ID).lastPathComponent isEqualToString:@"ClawtrateLink"];
}

static napi_value directory(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        napi_value result = NULL;
        napi_get_null(env, &result);
        if (desktop()) {
            const char *root = inbox().fileSystemRepresentation;
            if (linkDirectory(root)) napi_create_string_utf8(env, root, NAPI_AUTO_LENGTH, &result);
        }
        return result;
    }
}

typedef struct {
    char name[8];
    int fd;
    napi_deferred result;
    napi_async_work work;
} Claim;

static void receive(napi_env env, void *raw) {
    @autoreleasepool {
        Claim *claim = raw;
        if (desktop())
            claim->fd = takeLink(inbox().fileSystemRepresentation, claim->name, 2500, engineLink);
    }
}

static void finish(napi_env env, napi_status status, void *raw) {
    Claim *claim = raw;
    napi_value value = NULL;
    napi_get_null(env, &value);
    bool transfer = status == napi_ok && claim->fd >= 0 &&
        napi_create_int32(env, claim->fd, &value) == napi_ok;
    if ((napi_resolve_deferred(env, claim->result, value) != napi_ok || !transfer) &&
        claim->fd >= 0) close(claim->fd);
    napi_delete_async_work(env, claim->work);
    free(claim);
}

static napi_value acceptOffer(napi_env env, napi_callback_info info) {
    size_t count = 1, len = 0;
    napi_value name, promise, label;
    napi_deferred result;
    if (napi_create_promise(env, &result, &promise) != napi_ok) return NULL;
    if (linkEnabled && napi_get_cb_info(env, info, &count, &name, NULL, NULL) == napi_ok &&
        count == 1 && napi_get_value_string_utf8(env, name, NULL, 0, &len) == napi_ok && len == 7) {
        Claim *claim = calloc(1, sizeof(*claim));
        if (claim) {
            claim->fd = -1;
            claim->result = result;
            if (napi_get_value_string_utf8(env, name, claim->name, sizeof(claim->name), &len) == napi_ok &&
                napi_create_string_utf8(env, "ClawtrateLink", NAPI_AUTO_LENGTH, &label) == napi_ok &&
                napi_create_async_work(env, NULL, label, receive, finish, claim, &claim->work) == napi_ok) {
                if (napi_queue_async_work(env, claim->work) == napi_ok) return promise;
                napi_delete_async_work(env, claim->work);
            }
            free(claim);
        }
    }
    napi_value none;
    napi_get_null(env, &none);
    napi_resolve_deferred(env, result, none);
    return promise;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        {"directory", NULL, directory, NULL, NULL, NULL, napi_default, NULL},
        {"accept", NULL, acceptOffer, NULL, NULL, NULL, napi_default, NULL}
    };
    return napi_define_properties(env, exports, 2, methods) == napi_ok ? exports : NULL;
}
