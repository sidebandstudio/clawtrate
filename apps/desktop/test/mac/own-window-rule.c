// The rule on made-up screens. Nothing here can see or operate a real one.
#include "../../packaging/mac/own-window-rule.h"
#include <assert.h>

#define COUNT(list) (sizeof(list) / sizeof(*(list)))
enum { EDITOR = 1, CLAWTRATE, OVERLAY, BAR, ITEM, MENU, DOCK, UNKNOWN };

int main(void) {
    // Clawtrate behind an editor, a menu bar and the Dock, with a window over everything.
    const ScreenWindow screen[] = {
        {OVERLAY, OwnerUnknown, 0, 0, 0, 1000, 600},
        {BAR, OwnerOther, MENU_BAR_LAYER, 0, 0, 1000, 37},
        {DOCK, OwnerOther, 20, 0, 0, 1000, 600},
        {EDITOR, OwnerOther, 0, 100, 100, 200, 200},
        {CLAWTRATE, OwnerClawtrate, 0, 200, 100, 700, 480},
    };
    size_t count = COUNT(screen);
    assert(mayPress(screen, count, 250, 150, EDITOR, OwnerClawtrate)); // the editor covers it
    assert(!mayPress(screen, count, 250, 150, CLAWTRATE, OwnerOther)); // the editor lets it through
    assert(!mayPress(screen, count, 350, 150, CLAWTRATE, OwnerOther));
    assert(mayPress(screen, count, 500, 590, DOCK, OwnerClawtrate));
    assert(!mayPress(screen, count, 350, 150, OVERLAY, OwnerOther)); // an owner nobody can name
    assert(!mayPress(screen, count, 350, 150, 0, OwnerOther));
    assert(!mayPress(screen, count, 350, 150, 99, OwnerOther)); // a window the list doesn't have
    assert(!mayPress(screen, 0, 150, 150, EDITOR, OwnerOther));

    // The menu bar belongs to the app in front, down to its own last row.
    assert(mayPress(screen, count, 20, 36, BAR, OwnerOther));
    assert(!mayPress(screen, count, 20, 36, BAR, OwnerClawtrate));
    assert(!mayPress(screen, count, 20, 36, BAR, OwnerUnknown));
    assert(!mayPress(screen + 3, count - 3, 150, 5, EDITOR, OwnerClawtrate)); // even one not listed
    assert(mayPress(screen, count, 20, 37, DOCK, OwnerClawtrate));

    // A place Clawtrate reports for its item counts, whoever owns the window behind it.
    const ScreenWindow item[] = {
        {0, OwnerClawtrate, MENU_BAR_ITEM_LAYER, 600, 0, 30, 37},
        {ITEM, OwnerOther, MENU_BAR_ITEM_LAYER, 590, 0, 60, 37},
        {BAR, OwnerOther, MENU_BAR_LAYER, 0, 0, 1000, 37},
    };
    assert(!mayPress(item, COUNT(item), 600, 0, ITEM, OwnerOther));
    assert(!mayPress(item, COUNT(item), 629.9, 36.9, ITEM, OwnerOther));
    assert(mayPress(item, COUNT(item), 599.9, 5, ITEM, OwnerOther));
    assert(mayPress(item, COUNT(item), 630, 5, ITEM, OwnerOther));

    // Keys follow the keyboard, except into an open menu.
    assert(mayType(screen, count, OwnerOther));
    assert(!mayType(screen, count, OwnerClawtrate));
    assert(!mayType(screen, count, OwnerUnknown));
    assert(!mayType(screen, 0, OwnerOther));
    const ScreenWindow menu[] = {{MENU, OwnerClawtrate, MENU_LAYER, 600, 37, 200, 300}, screen[3]};
    assert(!mayType(menu, COUNT(menu), OwnerOther));
    assert(!mayPress(menu, COUNT(menu), 700, 100, MENU, OwnerOther));
    const ScreenWindow other[] = {{MENU, OwnerOther, MENU_LAYER, 300, 37, 200, 300}, screen[4]};
    assert(mayType(other, COUNT(other), OwnerOther));
    assert(mayPress(other, COUNT(other), 400, 200, MENU, OwnerClawtrate)); // another app's menu
    return 0;
}
