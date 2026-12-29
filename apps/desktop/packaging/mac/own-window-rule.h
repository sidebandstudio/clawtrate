// The rule alone, in plain C: given what is on the screen, may this input go ahead?
// Anything it can't place is refused.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum { OwnerUnknown, OwnerOther, OwnerClawtrate } Owner;

/** One window on the screen, in points from the top left of the main display. */
typedef struct {
    uint32_t id;
    Owner owner;
    int layer;
    double x, y, width, height;
    int pid;
} ScreenWindow;

// The levels in CGWindowLevel.h.
enum { WINDOW_LAYER = 0, DIALOG_LAYER = 8, MENU_BAR_LAYER = 24, MENU_BAR_ITEM_LAYER = 25, MENU_LAYER = 101 };
// The shortest menu bar on any Mac.
#define MENU_BAR_HEIGHT 22

static inline bool holds(const ScreenWindow *window, double x, double y) {
    return x >= window->x && y >= window->y && x < window->x + window->width && y < window->y + window->height;
}

static inline bool inMenuBar(const ScreenWindow *windows, size_t count, double x, double y) {
    if (y < MENU_BAR_HEIGHT) return true;
    for (size_t i = 0; i < count; i++)
        if (windows[i].layer == MENU_BAR_LAYER && holds(&windows[i], x, y)) return true;
    return false;
}

/**
 * `windows` runs front to back. `target` is the window macOS would give the press, which can lie
 * under others that let it through. It must be another app's, with nothing of Clawtrate's over it.
 * The menu bar belongs to the app in front.
 */
static inline bool mayPress(const ScreenWindow *windows, size_t count, double x, double y,
                            uint32_t target, Owner front) {
    if (inMenuBar(windows, count, x, y) && front != OwnerOther) return false;
    for (size_t i = 0; target && i < count; i++) {
        if (windows[i].id == target) return windows[i].owner == OwnerOther;
        if (windows[i].owner == OwnerClawtrate && holds(&windows[i], x, y)) return false;
    }
    return false;
}

/** The main display, whose top left is where points count from. A bot's picture shows no other. */
typedef struct { double width, height; } Shown;

/** Whether any of it is on that display. The driver's own windows, whose owner is unknown, never count. */
static inline bool inPicture(const ScreenWindow *window, Shown shown) {
    return window->owner != OwnerUnknown && window->x < shown.width && window->y < shown.height &&
        window->x + window->width > 0 && window->y + window->height > 0;
}

/** An ordinary window, a panel or a dialog: one that comes and goes over what a bot saw. */
static inline bool ordinary(const ScreenWindow *window) {
    return window->owner != OwnerUnknown && window->layer >= WINDOW_LAYER && window->layer <= DIALOG_LAYER;
}

/** The first window at this level, front to back: one in the picture, or of the app with the keyboard. */
static inline const ScreenWindow *firstAt(const ScreenWindow *windows, size_t count, int layer, int pid, Shown shown) {
    for (size_t i = 0; i < count; i++)
        if (windows[i].layer == layer && windows[i].owner != OwnerUnknown &&
            (inPicture(&windows[i], shown) || windows[i].pid == pid)) return &windows[i];
    return NULL;
}

static inline bool samePlace(const ScreenWindow *a, const ScreenWindow *b) {
    return a->x == b->x && a->y == b->y && a->width == b->width && a->height == b->height;
}

/**
 * Which window of the app has the keyboard: the front one at the place the app says, given to half a
 * point, or else the only one it has. 0 for an app without any. -1 where more than one could be it.
 */
static inline int64_t keyboardAt(const ScreenWindow *windows, size_t count, int pid, const double *place) {
    int64_t only = 0;
    for (size_t i = 0; i < count; i++) {
        const ScreenWindow *each = &windows[i];
        if (each->pid != pid) continue;
        only = only ? -1 : (int64_t)each->id;
        const double at[] = {each->x, each->y, each->width, each->height};
        bool same = place != NULL;
        for (int j = 0; same && j < 4; j++) same = at[j] - place[j] <= 0.5 && place[j] - at[j] <= 0.5;
        if (same) return each->id;
    }
    return only;
}

/**
 * Whether two lists have the same ordinary windows, front to back, and those in the picture at the
 * same places. One that only moves on another display changes nothing.
 */
static inline bool sameWindows(const ScreenWindow *a, size_t m, const ScreenWindow *b, size_t n, Shown shown) {
    for (size_t i = 0, j = 0;; i++, j++) {
        while (i < m && !ordinary(&a[i])) i++;
        while (j < n && !ordinary(&b[j])) j++;
        if (i == m || j == n) return i == m && j == n;
        if (a[i].id != b[j].id) return false;
        if ((inPicture(&a[i], shown) || inPicture(&b[j], shown)) && !samePlace(&a[i], &b[j])) return false;
    }
}

/** The app with the keyboard decides, not the app in front. An open menu takes keys from both. */
static inline bool mayType(const ScreenWindow *windows, size_t count, Owner focus) {
    if (!count || focus != OwnerOther) return false;
    for (size_t i = 0; i < count; i++)
        if (windows[i].owner == OwnerClawtrate && windows[i].layer == MENU_LAYER) return false;
    return true;
}
