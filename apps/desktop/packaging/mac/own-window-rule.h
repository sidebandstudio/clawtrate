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
} ScreenWindow;

// The levels in CGWindowLevel.h.
enum { MENU_BAR_LAYER = 24, MENU_BAR_ITEM_LAYER = 25, MENU_LAYER = 101 };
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

/** The app with the keyboard decides, not the app in front. An open menu takes keys from both. */
static inline bool mayType(const ScreenWindow *windows, size_t count, Owner focus) {
    if (!count || focus != OwnerOther) return false;
    for (size_t i = 0; i < count; i++)
        if (windows[i].owner == OwnerClawtrate && windows[i].layer == MENU_LAYER) return false;
    return true;
}
