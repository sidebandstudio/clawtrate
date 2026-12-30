// Whether a password or permission prompt, or a dialog in System Settings, waits for the person. Every
// build has this. The build's signature changes nothing about it.
#pragma once

// Of the last look: the app that said it has the keyboard, and whether one didn't answer in time.
static pid_t keyboardApp;
static BOOL silent;
// Whether the windows on the screen couldn't be read.
static BOOL unread;
// Whether System Settings was in front or had the keyboard.
static BOOL settingsUp;

// Query only app identity and accessibility roles and places. Never read prompt text or operate its controls.
static id attribute(id element, CFStringRef name) {
    CFTypeRef value = NULL;
    AXUIElementRef item = (__bridge AXUIElementRef)element;
    if (!item || CFGetTypeID(item) != AXUIElementGetTypeID()) return nil;
    AXError error = AXUIElementCopyAttributeValue(item, name, &value);
    if (error == kAXErrorCannotComplete) silent = YES;
    if (error) return nil;
    return CFBridgingRelease(value);
}

// The programs of macOS that only ask: for a password or a fingerprint, a permission, the way into a
// server or whether to open something. Each by its identifier and, if macOS names none, its program.
static NSDictionary<NSString *, NSString *> *approvalAgents(void) {
    return @{
        @"com.apple.SecurityAgent": @"SecurityAgent",
        @"com.apple.UserNotificationCenter": @"UserNotificationCenter",
        @"com.apple.coreservices.uiagent": @"CoreServicesUIAgent",
        @"com.apple.accessibility.universalAccessAuthWarn": @"universalAccessAuthWarn",
        @"com.apple.LocalAuthentication.UIAgent": @"coreautha",
        @"com.apple.CoreLocationAgent": @"CoreLocationAgent",
        @"com.apple.NetAuthAgent": @"NetAuthAgent",
    };
}

static NSString *bundleOf(pid_t pid) {
    return [NSRunningApplication runningApplicationWithProcessIdentifier:pid].bundleIdentifier;
}

static BOOL approvalAgent(pid_t pid) {
    NSString *bundle = bundleOf(pid);
    if (bundle.length) return approvalAgents()[bundle] != nil;
    NSString *program = programOf(pid).lastPathComponent;
    return program && [approvalAgents().allValues containsObject:program];
}

static BOOL approvalWindow(id window, BOOL settings) {
    id subrole = attribute(window, kAXSubroleAttribute);
    if ([subrole isEqual:(__bridge NSString *)kAXSystemDialogSubrole]) return YES;
    return settings && ([subrole isEqual:(__bridge NSString *)kAXDialogSubrole] ||
        [attribute(window, kAXRoleAttribute) isEqual:(__bridge NSString *)kAXSheetRole]);
}

static BOOL controlPlace(id element, CGRect *place) {
    id origin = attribute(element, kAXPositionAttribute), size = attribute(element, kAXSizeAttribute);
    return origin && size && CFGetTypeID((__bridge CFTypeRef)origin) == AXValueGetTypeID() &&
        CFGetTypeID((__bridge CFTypeRef)size) == AXValueGetTypeID() &&
        AXValueGetValue((__bridge AXValueRef)origin, kAXValueCGPointType, &place->origin) &&
        AXValueGetValue((__bridge AXValueRef)size, kAXValueCGSizeType, &place->size) &&
        place->size.width > 0 && place->size.height > 0;
}

// Whether one of these windows of System Settings, beside its largest, asks the person something. Only a
// list, as under the search field, doesn't: it lies to the side, and the control with the keyboard,
// `focus`, is in the largest window and not in it. A question lies in the middle. Its own buttons can have
// the keyboard, and then nothing keeps that to itself. `unread` if only the silence hides which one it is.
static BOOL secondAsks(NSArray<NSValue *> *pages, id focus) {
    if (pages.count < 2) return NO;
    NSUInteger most = 0;
    for (NSUInteger i = 1; i < pages.count; i++) {
        NSSize size = pages[i].rectValue.size, largest = pages[most].rectValue.size;
        if (size.width * size.height > largest.width * largest.height) most = i;
    }
    CGRect page = pages[most].rectValue, at;
    BOOL known = controlPlace(focus, &at), hidden = NO;
    CGPoint middle = known ? CGPointMake(CGRectGetMidX(at), CGRectGetMidY(at)) : CGPointZero;
    for (NSUInteger i = 0; i < pages.count; i++) {
        CGRect other = pages[i].rectValue;
        if (i == most) continue;
        if (fabs(CGRectGetMidX(other) - CGRectGetMidX(page)) < page.size.width / 4) return YES;
        if (!known && (silent || !keyboardApp)) hidden = YES;
        else if (!known || !CGRectContainsPoint(page, middle) || CGRectContainsPoint(other, middle)) return YES;
    }
    return unread = hidden;
}

// What the windows on the screen say, by owner, level and place alone, as a prompt can keep back its role.
// One that can be seen of a program that only asks is enough, wherever it lies and whoever has the
// keyboard. `settings`: System Settings, if it is in front or has the keyboard. It asks for the password
// in a second window of its own. It shows one on every page, so any other one that can be seen counts,
// also where a person has moved it, unless it is a list (`secondAsks`).
static BOOL windowsAsk(pid_t settings, id focus) {
    if (settings) {
        // macOS names the app that keeps the keyboard to itself, as for a password. Nothing says it
        // always does, so without a name the windows still decide.
        NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
        id holder = session[@"kCGSSessionSecureInputPID"];
        if ([holder isKindOfClass:NSNumber.class] && [holder intValue] == settings) return YES;
    }
    NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    NSMutableDictionary<NSNumber *, NSNumber *> *agents = [NSMutableDictionary dictionary];
    NSMutableArray<NSValue *> *pages = [NSMutableArray array];
    BOOL lost = !list.count;
    for (NSDictionary *window in list) {
        double owner, layer, alpha;
        CGRect place;
        if (!number(window, kCGWindowOwnerPID, &owner)) {
            if (settings) lost = YES;
            continue;
        }
        BOOL page = settings && owner == settings;
        if (!page && !(agents[@(owner)] ?: (agents[@(owner)] = @(approvalAgent(owner)))).boolValue) continue;
        NSDictionary *bounds = window[(__bridge NSString *)kCGWindowBounds];
        if (!number(window, kCGWindowLayer, &layer) || !bounds ||
            !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &place)) {
            lost = YES;
            continue;
        }
        // Nobody sees a clear window or one of a few points, and such a program can keep one open.
        if (place.size.width < 20 || place.size.height < 20 || (number(window, kCGWindowAlpha, &alpha) && alpha <= 0)) continue;
        if (!page) return YES;
        // Its menus lie higher.
        if (layer >= WINDOW_LAYER && layer <= DIALOG_LAYER) [pages addObject:[NSValue valueWithRect:place]];
    }
    if (secondAsks(pages, focus)) return YES;
    // None at all can't be the page in front. Where it can't be told nothing goes in, as if it did ask.
    return unread = lost || (settings && !pages.count);
}

static BOOL needsPerson(void) {
    keyboardApp = 0;
    silent = unread = settingsUp = NO;
    id system = CFBridgingRelease(AXUIElementCreateSystemWide());
    AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)system, 0.2);
    id app = attribute(system, kAXFocusedApplicationAttribute);
    pid_t pid;
    NSString *bundle = nil;
    if (app && CFGetTypeID((__bridge CFTypeRef)app) == AXUIElementGetTypeID() &&
        AXUIElementGetPid((__bridge AXUIElementRef)app, &pid) == kAXErrorSuccess)
        bundle = bundleOf(keyboardApp = pid);
    if (approvalAgent(keyboardApp)) return YES;
    BOOL settings = [bundle isEqualToString:@"com.apple.systempreferences"];
    // Spotlight's panel has a system dialog's subrole, and a bot opens apps with it.
    BOOL spotlight = [bundle isEqualToString:@"com.apple.Spotlight"];
    if (!spotlight && approvalWindow(attribute(app, kAXFocusedWindowAttribute), settings)) return YES;
    // A Settings sheet can own the focused control while the ordinary window remains focused.
    id focus = nil;
    if (settings) {
        focus = attribute(app, kAXFocusedUIElementAttribute);
        if (approvalWindow(attribute(focus, kAXTopLevelUIElementAttribute), YES)) return YES;
    }
    // NSWorkspace needs a run loop to notice a new front app, and this helper has none.
    pid_t front = frontApp();
    if (approvalAgent(front)) return YES;
    if (![bundleOf(front) isEqualToString:@"com.apple.systempreferences"]) front = settings ? keyboardApp : 0;
    settingsUp = front != 0;
    return windowsAsk(front, focus);
}

// The same for the app's own engine, right before a bot's input. `clear` only when that is known. An app
// that doesn't say it has the keyboard, as some browsers, is told by being in front. System Settings has
// to answer everything itself, as its sheets are told by nothing else. While it loads a page it can be
// too slow for that, and then the answer is `settings`. `nobody`: no app is in front or has the keyboard.
static const char *personAnswer(void) {
    if (!AXIsProcessTrusted()) return "unknown";
    BOOL asks = needsPerson();
    if (asks && !unread) return "dialog";
    if (asks) return settingsUp ? "settings" : "unknown";
    pid_t pid = keyboardApp ?: frontApp();
    if (!pid) return "nobody";
    BOOL settings = [bundleOf(pid) isEqualToString:@"com.apple.systempreferences"];
    return settings && (silent || !keyboardApp) ? "settings" : "clear";
}
