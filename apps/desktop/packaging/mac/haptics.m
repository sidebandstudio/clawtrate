// The trackpad's feedback for the desktop app's main process, as a Node-API module: one function,
// perform(pattern), with 0 for alignment, 1 for a level change and 2 for generic feedback. It acts
// only on the main thread while the app is active and has a key window, and says whether it asked
// the trackpad. Node-API is the same for every Electron, so the build needs only its header.
#define NAPI_VERSION 8
#import <AppKit/AppKit.h>
#include <node_api.h>

static napi_value perform(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value argument = NULL;
    int32_t pattern = -1;
    if (napi_get_cb_info(env, info, &count, &argument, NULL, NULL) != napi_ok || count != 1 ||
        napi_get_value_int32(env, argument, &pattern) != napi_ok)
        pattern = -1;
    static const NSHapticFeedbackPattern patterns[] = {
        NSHapticFeedbackPatternAlignment,
        NSHapticFeedbackPatternLevelChange,
        NSHapticFeedbackPatternGeneric,
    };
    bool asked = pattern >= 0 && pattern <= 2 && NSThread.isMainThread && NSApp.isActive &&
                 NSApp.keyWindow != nil;
    if (asked)
        [NSHapticFeedbackManager.defaultPerformer performFeedbackPattern:patterns[pattern]
                                                         performanceTime:NSHapticFeedbackPerformanceTimeNow];
    napi_value result = NULL;
    napi_get_boolean(env, asked, &result);
    return result;
}

NAPI_MODULE_INIT() {
    napi_value function = NULL;
    if (napi_create_function(env, "perform", NAPI_AUTO_LENGTH, perform, NULL, &function) != napi_ok ||
        napi_set_named_property(env, exports, "perform", function) != napi_ok)
        return NULL;
    return exports;
}
