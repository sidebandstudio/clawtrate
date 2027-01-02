#pragma once
// Which windows a bot's input could go to, to tell whether they are still the ones it saw. Numbers
// alone, and only for the app this helper is packaged in.

// The place of the window that has this app's keyboard, as the app says it. NO if it doesn't.
static BOOL placeOf(pid_t app, double place[4]) {
    AXError error;
    CGPoint corner;
    CGSize size;
    id window = valueOf(CFBridgingRelease(AXUIElementCreateApplication(app)), kAXFocusedWindowAttribute, &error);
    if (error || !window || CFGetTypeID((__bridge CFTypeRef)window) != AXUIElementGetTypeID()) return NO;
    id at = valueOf(window, kAXPositionAttribute, &error);
    if (error || !at || !AXValueGetValue((__bridge AXValueRef)at, kAXValueCGPointType, &corner)) return NO;
    id extent = valueOf(window, kAXSizeAttribute, &error);
    if (error || !extent || !AXValueGetValue((__bridge AXValueRef)extent, kAXValueCGSizeType, &size)) return NO;
    place[0] = corner.x, place[1] = corner.y, place[2] = size.width, place[3] = size.height;
    return YES;
}

// The app with the keyboard, its window with it (0 for none, -1 where it can't be told or a key would
// land in Clawtrate, as `k` says it), the first
// ordinary window, a dialog and the main display. Then each window in the picture from front to back with its place,
// and 1 for an ordinary one, a panel or a dialog, 0 for a menu, a banner, the Dock or the desktop.
// `-` when none of it can be told, `~` when it changed while the apps were asked, which can take a
// while. The packaged driver comes to the front with its first picture and has no window: the app of
// the window under it stands for it, and for no other program. No line break: the rest follows in
// the same answer.
static void windowsInFront(void) {
    CGDirectDisplayID display = CGMainDisplayID();
    CGSize size = CGDisplayBounds(display).size;
    Shown shown = {size.width, size.height};
    NSData *windows = screenWindows();
    const ScreenWindow *all = windows.bytes;
    size_t count = windows.length / sizeof(ScreenWindow);
    pid_t front = frontApp(), app = focusedApp() ?: front;
    if (packagedDriver(app)) {
        const ScreenWindow *under = firstAt(all, count, WINDOW_LAYER, 0, shown);
        app = under ? under->pid : 0;
    }
    if (!count || !app) {
        printf("-");
        return;
    }
    double place[4];
    int64_t keyboard = keyboardAt(all, count, app, placeOf(app, place) ? place : NULL);
    if (!mayType(all, count, ownerOf(app))) keyboard = -1;
    NSData *then = screenWindows();
    if (display != CGMainDisplayID() || front != frontApp() ||
        !sameWindows(all, count, then.bytes, then.length / sizeof(ScreenWindow), shown)) {
        printf("~");
        return;
    }
    const ScreenWindow *top = firstAt(all, count, WINDOW_LAYER, app, shown);
    const ScreenWindow *dialog = firstAt(all, count, DIALOG_LAYER, app, shown);
    printf("%d %lld %u %u %u", app, keyboard, top ? top->id : 0, dialog ? dialog->id : 0, display);
    for (size_t i = 0; i < count; i++)
        if (inPicture(&all[i], shown))
            printf(";%u %.0f %.0f %.0f %.0f %d", all[i].id, all[i].x, all[i].y, all[i].width, all[i].height,
                ordinary(&all[i]));
}

// At most the two ends of a drag. Who would get a press there is asked after everything slow.
static BOOL answerLast(void) {
    int points;
    double x[2], y[2];
    if (scanf("%d", &points) != 1 || points < 0 || points > 2) return NO;
    for (int i = 0; i < points; i++)
        if (scanf("%lf %lf", &x[i], &y[i]) != 2) return NO;
    getchar();
    windowsInFront();
    putchar('|');
    for (int i = 0; i < points; i++) {
        uint32_t hit;
        BOOL clear = !strcmp(pressAt(x[i], y[i], &hit), "clear");
        printf(i ? " %u" : "%u", clear ? hit : 0);
    }
    putchar('|');
    inputUse();
    sharingSessions();
    return YES;
}
