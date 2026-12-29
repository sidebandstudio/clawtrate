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

    // The first ordinary window and a dialog, front to back. The driver's own are none, and so are a
    // menu bar, the Dock and a menu (#7296).
    const Shown shown = {1000, 600};
    assert(firstAt(screen, count, WINDOW_LAYER, 0, shown) == &screen[3]);
    assert(!firstAt(screen, count, DIALOG_LAYER, 0, shown));
    assert(!firstAt(screen, 1, WINDOW_LAYER, 0, shown) && !firstAt(screen, 0, WINDOW_LAYER, 0, shown));
    const ScreenWindow asked[] = {{MENU, OwnerOther, DIALOG_LAYER, 300, 200, 300, 150}, screen[4], screen[3]};
    assert(firstAt(asked, COUNT(asked), DIALOG_LAYER, 0, shown)->id == MENU);
    assert(firstAt(asked, COUNT(asked), WINDOW_LAYER, 0, shown)->id == CLAWTRATE);
    assert(ordinary(&asked[0]) && ordinary(&screen[3]) && ordinary(&screen[4]));
    assert(!ordinary(&screen[0]) && !ordinary(&screen[1]) && !ordinary(&screen[2]));

    // One on another display counts only for the app with the keyboard.
    enum { CHAT = 700, NOTES = 701 };
    const ScreenWindow two[] = {{CHAT, OwnerOther, 0, 1000, 0, 400, 400, 7}, {NOTES, OwnerOther, 0, 990, 0, 400, 400, 8}};
    assert(!inPicture(&two[0], shown) && inPicture(&two[1], shown) && !inPicture(&screen[0], shown));
    assert(firstAt(two, 2, WINDOW_LAYER, 8, shown)->id == NOTES);
    assert(firstAt(two, 2, WINDOW_LAYER, 7, shown)->id == CHAT);

    // The window with the keyboard: by its place, or as the app's only one. Of two that lie exactly on
    // top of each other it is the front one. Two whose app says no place can't be told apart.
    const ScreenWindow app[] = {
        {1, OwnerOther, 0, 10, 10, 300, 200, 7}, {2, OwnerOther, 0, 20, 10, 300, 200, 7},
        {3, OwnerOther, 3, 20, 10, 300, 200, 7}, {4, OwnerOther, 0, 10, 10, 300, 200, 8},
    };
    const double first[] = {10, 10.5, 300, 200}, second[] = {20, 10, 300, 200}, none[] = {10, 10, 300, 100};
    assert(keyboardAt(app, 4, 7, first) == 1);
    assert(keyboardAt(app, 4, 7, second) == 2 && keyboardAt(app + 2, 2, 7, second) == 3);
    const ScreenWindow raised[] = {app[2], app[1], app[0]};
    assert(keyboardAt(raised, 3, 7, second) == 3 && keyboardAt(raised, 3, 7, first) == 1);
    assert(keyboardAt(app, 4, 7, none) == -1 && keyboardAt(app, 4, 7, NULL) == -1);
    assert(keyboardAt(app, 4, 8, none) == 4 && keyboardAt(app, 4, 8, NULL) == 4);
    assert(keyboardAt(app, 4, 9, first) == 0 && keyboardAt(app, 0, 7, first) == 0);

    // Before and after the slow questions: another order, place or window is a change. A menu isn't, nor
    // is a window that moves on another display.
    ScreenWindow later[] = {two[0], two[1], screen[1], screen[3]};
    const ScreenWindow before[] = {two[0], two[1], screen[3]};
    assert(sameWindows(before, 3, later, 4, shown) && sameWindows(before, 0, later, 0, shown));
    later[0].x += 50;
    assert(sameWindows(before, 3, later, 4, shown));
    later[0].x = 500; // onto the one in the picture
    assert(!sameWindows(before, 3, later, 4, shown));
    later[0] = two[0];
    later[1].x -= 1;
    assert(!sameWindows(before, 3, later, 4, shown));
    later[1] = two[0], later[0] = two[1];
    assert(!sameWindows(before, 3, later, 4, shown));
    assert(!sameWindows(before, 3, before, 2, shown) && !sameWindows(before, 2, before, 3, shown));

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
