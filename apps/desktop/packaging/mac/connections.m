// The engine process owns these generic passwords. Only an absent item means no credential.
#define NAPI_VERSION 8
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <LocalAuthentication/LocalAuthentication.h>
#include <node_api.h>

static napi_value failed(napi_env env) {
    napi_throw_error(env, NULL, "The account keychain is unavailable.");
    return NULL;
}

static napi_value item(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        napi_value args[3], result;
        size_t count = 3, length;
        int32_t action;
        char account[160];
        if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count < 2 ||
            napi_get_value_int32(env, args[0], &action) != napi_ok ||
            napi_get_value_string_utf8(env, args[1], account, sizeof(account), &length) != napi_ok ||
            !length || length >= sizeof(account) - 1 || length != strlen(account)) return failed(env);
        LAContext *context = [LAContext new];
        context.interactionNotAllowed = YES;
        NSMutableDictionary *query = [@{
            (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
            (__bridge id)kSecAttrService: @"dev.clawtrate.connections.google",
            (__bridge id)kSecAttrAccount: [NSString stringWithUTF8String:account],
            (__bridge id)kSecAttrSynchronizable: @NO,
            (__bridge id)kSecUseAuthenticationContext: context,
        } mutableCopy];
        OSStatus status;
        if (action == 0) {
            query[(__bridge id)kSecReturnData] = @YES;
            CFTypeRef data = NULL;
            status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &data);
            if (status == errSecSuccess) {
                NSData *bytes = CFBridgingRelease(data);
                if (napi_create_buffer_copy(env, bytes.length, bytes.bytes, NULL, &result) != napi_ok)
                    return failed(env);
                return result;
            }
        } else if (action == 1 && count == 3) {
            void *bytes;
            if (napi_get_buffer_info(env, args[2], &bytes, &length) != napi_ok ||
                !length || length > 32768) return failed(env);
            NSData *value = [NSData dataWithBytes:bytes length:length];
            NSDictionary *change = @{(__bridge id)kSecValueData: value};
            status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)change);
            if (status == errSecItemNotFound) {
                [query addEntriesFromDictionary:change];
                query[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
                status = SecItemAdd((__bridge CFDictionaryRef)query, NULL);
            }
            if (status != errSecSuccess) return failed(env);
        } else if (action == 2) {
            status = SecItemDelete((__bridge CFDictionaryRef)query);
        } else return failed(env);
        if (status != errSecSuccess && status != errSecItemNotFound) return failed(env);
        napi_get_undefined(env, &result);
        return result;
    }
}

NAPI_MODULE_INIT() {
    napi_value function, config;
    if (napi_create_string_utf8(env, CLAWTRATE_CONNECTIONS, NAPI_AUTO_LENGTH, &config) != napi_ok ||
        napi_set_named_property(env, exports, "config", config) != napi_ok ||
        napi_create_function(env, "item", NAPI_AUTO_LENGTH, item, NULL, &function) != napi_ok ||
        napi_set_named_property(env, exports, "item", function) != napi_ok) return NULL;
    return exports;
}
