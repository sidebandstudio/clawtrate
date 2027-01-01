// Lets a waiting question's notification stay in Notification Center when Clawtrate quits, as a
// Node-API module for the main process (src/main/notices.ts).
//
// As its process ends, Electron asks macOS to remove every notification the app showed, and offers no
// way to keep one. So for the last moments of a quit, keep(ids) replaces one system method, in this
// process alone: the one that removes delivered notifications. The replacement leaves the
// notifications named in `ids` out of what it is asked to remove, and passes the rest to the system's
// own method. Nothing else on the Mac changes, and it is gone with the process.
//
// keep(ids) says how many it holds: 0 where the method is missing or has another shape, and then it
// has changed nothing. If a later Electron removes notifications another way, this has no effect and
// they go when the app quits, as they did before.
//
// It also holds the app's one read of the room macOS can make: freeForImportantUse(folder) promises
// the bytes free on that folder's volume with what macOS removes by itself when an app needs room
// (src/main/update-room.ts), or -1 where macOS doesn't say within a second. The read asks a system
// service and can take a while, so it runs beside the main thread. Node has no such figure: statfs
// leaves out what macOS could remove.
#define NAPI_VERSION 8
#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import <objc/runtime.h>
#include <node_api.h>

static NSString *text(napi_env env, napi_value value) {
    size_t length = 0;
    if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok) return nil;
    NSMutableData *bytes = [NSMutableData dataWithLength:length + 1];
    if (napi_get_value_string_utf8(env, value, bytes.mutableBytes, bytes.length, &length) != napi_ok) return nil;
    return [NSString stringWithUTF8String:bytes.bytes];
}

static napi_value keep(napi_env env, napi_callback_info info) {
    NSMutableArray<NSString *> *kept = [NSMutableArray array];
    size_t count = 1;
    uint32_t length = 0;
    napi_value ids = NULL;
    if (napi_get_cb_info(env, info, &count, &ids, NULL, NULL) != napi_ok || count != 1 ||
        napi_get_array_length(env, ids, &length) != napi_ok)
        length = 0;
    for (uint32_t at = 0; at < length; at++) {
        napi_value value = NULL;
        NSString *each = napi_get_element(env, ids, at, &value) == napi_ok ? text(env, value) : nil;
        if (each != nil) [kept addObject:each];
    }

    SEL name = @selector(removeDeliveredNotificationsWithIdentifiers:);
    Method method = class_getInstanceMethod(UNUserNotificationCenter.class, name);
    const char *shape = method == NULL ? NULL : method_getTypeEncoding(method);
    // Returns nothing and takes one object.
    if (shape == NULL || strcmp(shape, "v24@0:8@16") != 0) [kept removeAllObjects];
    if (kept.count > 0) {
        void (*original)(id, SEL, NSArray<NSString *> *) =
            (void (*)(id, SEL, NSArray<NSString *> *))method_getImplementation(method);
        method_setImplementation(method, imp_implementationWithBlock(^(id center, NSArray<NSString *> *asked) {
            NSMutableArray<NSString *> *rest = [asked mutableCopy];
            [rest removeObjectsInArray:kept];
            if (rest.count > 0) original(center, name, rest);
        }));
    }

    napi_value held = NULL;
    napi_create_uint32(env, (uint32_t)kept.count, &held);
    return held;
}

typedef struct {
    napi_async_work work;
    napi_deferred answer;
    char folder[PATH_MAX];
    double bytes;
} FreeRead;

/**
 * Off the main thread: nothing of Node is touched here. Node waits for this to return before the app
 * can end, and nothing can stop it once it runs. So macOS is asked on a thread of the system's own,
 * which holds up no quit, and waited for one second. That block may outlive `read`: it keeps the
 * folder and what it found itself.
 */
static void readFree(napi_env env, void *data) {
    FreeRead *read = data;
    @autoreleasepool {
        NSURL *folder = [NSURL fileURLWithFileSystemRepresentation:read->folder isDirectory:YES relativeToURL:nil];
        dispatch_semaphore_t answered = dispatch_semaphore_create(0);
        __block double found = -1;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            @autoreleasepool {
                NSNumber *bytes = nil;
                if ([folder getResourceValue:&bytes
                                      forKey:NSURLVolumeAvailableCapacityForImportantUsageKey
                                       error:NULL] &&
                    bytes != nil)
                    found = bytes.doubleValue;
            }
            dispatch_semaphore_signal(answered);
        });
        // `found` is read only once the block is done with it.
        if (dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC)) == 0)
            read->bytes = found;
    }
}

static void answerFree(napi_env env, napi_status status, void *data) {
    FreeRead *read = data;
    napi_value bytes = NULL;
    if (napi_create_double(env, status == napi_ok ? read->bytes : -1, &bytes) == napi_ok)
        napi_resolve_deferred(env, read->answer, bytes);
    napi_delete_async_work(env, read->work);
    free(read);
}

static napi_value freeForImportantUse(napi_env env, napi_callback_info info) {
    size_t count = 1;
    size_t length = 0;
    napi_value folder = NULL;
    napi_value name = NULL;
    napi_value promise = NULL;
    FreeRead *read = calloc(1, sizeof(FreeRead));
    if (read == NULL) return NULL;
    read->bytes = -1;
    if (napi_get_cb_info(env, info, &count, &folder, NULL, NULL) == napi_ok && count == 1 &&
        napi_get_value_string_utf8(env, folder, read->folder, sizeof(read->folder), &length) == napi_ok &&
        napi_create_string_utf8(env, "freeForImportantUse", NAPI_AUTO_LENGTH, &name) == napi_ok &&
        napi_create_promise(env, &read->answer, &promise) == napi_ok &&
        napi_create_async_work(env, NULL, name, readFree, answerFree, read, &read->work) == napi_ok &&
        napi_queue_async_work(env, read->work) == napi_ok)
        return promise;
    free(read);
    return NULL;
}

static bool export(napi_env env, napi_value exports, const char *name, napi_callback call) {
    napi_value function = NULL;
    return napi_create_function(env, name, NAPI_AUTO_LENGTH, call, NULL, &function) == napi_ok &&
           napi_set_named_property(env, exports, name, function) == napi_ok;
}

NAPI_MODULE_INIT() {
    if (!export(env, exports, "keep", keep) ||
        !export(env, exports, "freeForImportantUse", freeForImportantUse))
        return NULL;
    return exports;
}
