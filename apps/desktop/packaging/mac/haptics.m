// The trackpad's feedback for the desktop app's main process, as a Node-API module. perform(pattern)
// asks for 0 alignment, 1 a level change or 2 generic feedback. It acts only on the main thread while
// the app is active and has a key window, and only while the Mac's own trackpad setting for force
// click and haptic feedback is on, and says whether it asked the trackpad. forceClick() is that
// setting as this Mac has it: true, false, or null where it was never set (on, the Mac's default).
// Both only read the setting, at each call. Node-API is the same for every Electron, so the build
// needs only its header.
#define NAPI_VERSION 8
#import <AppKit/AppKit.h>
#include <node_api.h>

/** The global `com.apple.trackpad.forceClick`, read now: nil where it was never set. */
static id forceClickSetting(void) {
    return [NSUserDefaults.standardUserDefaults objectForKey:@"com.apple.trackpad.forceClick"];
}

/** On, unless the setting says off. */
static bool feedbackOn(void) {
    id value = forceClickSetting();
    return value == nil || ![value respondsToSelector:@selector(boolValue)] || [value boolValue];
}

static napi_value forceClick(napi_env env, napi_callback_info info) {
    id value = forceClickSetting();
    napi_value result = NULL;
    if (value == nil || ![value respondsToSelector:@selector(boolValue)])
        napi_get_null(env, &result);
    else
        napi_get_boolean(env, [value boolValue], &result);
    return result;
}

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
                 NSApp.keyWindow != nil && feedbackOn();
    if (asked)
        [NSHapticFeedbackManager.defaultPerformer performFeedbackPattern:patterns[pattern]
                                                         performanceTime:NSHapticFeedbackPerformanceTimeNow];
    napi_value result = NULL;
    napi_get_boolean(env, asked, &result);
    return result;
}

static bool export(napi_env env, napi_value exports, const char *name, napi_callback call) {
    napi_value function = NULL;
    return napi_create_function(env, name, NAPI_AUTO_LENGTH, call, NULL, &function) == napi_ok &&
           napi_set_named_property(env, exports, name, function) == napi_ok;
}

NAPI_MODULE_INIT() {
    if (!export(env, exports, "perform", perform) || !export(env, exports, "forceClick", forceClick))
        return NULL;
    return exports;
}
