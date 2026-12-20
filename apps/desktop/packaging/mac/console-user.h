// Check the active login without looking at the screen.
#pragma once
#import <Foundation/Foundation.h>
#import <IOKit/IOKitLib.h>
#import <unistd.h>

static BOOL boolean(id value) {
    return [value isKindOfClass:NSNumber.class] &&
           CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID();
}

static inline BOOL unlocked(void) {
    io_registry_entry_t root = IORegistryGetRootEntry(kIOMainPortDefault);
    if (!root) return NO;
    id users = CFBridgingRelease(IORegistryEntryCreateCFProperty(root, CFSTR("IOConsoleUsers"), NULL, 0));
    IOObjectRelease(root);
    if (![users isKindOfClass:NSArray.class] || !getuid()) return NO;
    NSDictionary *active = nil;
    for (id user in users) {
        if (![user isKindOfClass:NSDictionary.class]) return NO;
        id console = user[@"kCGSSessionOnConsoleKey"];
        if (!boolean(console) || ![console boolValue]) continue;
        if (active) return NO;
        active = user;
    }
    id uid = active[@"kCGSSessionUserIDKey"];
    id login = active[@"kCGSessionLoginDoneKey"];
    id locked = active[@"CGSSessionScreenIsLocked"];
    // The active login normally omits the lock flag while unlocked.
    return [uid isKindOfClass:NSNumber.class] && [uid unsignedIntValue] == getuid()
        && boolean(login) && [login boolValue] && (!locked || (boolean(locked) && ![locked boolValue]));
}
