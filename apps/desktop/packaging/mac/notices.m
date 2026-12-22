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

NAPI_MODULE_INIT() {
    napi_value function = NULL;
    if (napi_create_function(env, "keep", NAPI_AUTO_LENGTH, keep, NULL, &function) != napi_ok ||
        napi_set_named_property(env, exports, "keep", function) != napi_ok)
        return NULL;
    return exports;
}
