// The Windows computer helper's rules (#2880): what a request line says, where a key or click
// lands, whether the next input may go out, how text is cut into pieces and which events each
// action is. computer-helper.c reads the facts on Windows and calls these. Nothing here calls
// Windows, so any C compiler can test the same code on made-up facts.
#ifndef CLAWTRATE_COMPUTER_HELPER_RULES_H
#define CLAWTRATE_COMPUTER_HELPER_RULES_H

#include <stddef.h>
#include <stdint.h>

enum {
    LINE_MAX_BYTES = 8448, // the longest request, without its newline
    TOKEN_HEX = 32,
    TEXT_MAX_POINTS = 1024,
    PIECE_POINTS = 16,
    PIECE_EVENTS_MAX = PIECE_POINTS * 4, // a code point outside the BMP is two units, each down and up
    KEYS_MAX = 5,
    OWN_MAX = 64,
    CLICKS_MAX = 3,
    SCROLL_MAX = 20,
    WHEEL_STEP = 120,
    DRAG_STEPS = 8,
    WITHIN_MAX_MS = 60000,
    DISPLAY_MAX = 32767,
    DPI_MAX = 1536,
    PLAN_MAX = PIECE_EVENTS_MAX + 2 * KEYS_MAX, // the most events one SendInput call carries
};

typedef enum { REQ_CHECK, REQ_USE, REQ_MARK, REQ_LAND, REQ_OWN, REQ_ARM, REQ_SEND, REQ_CANCEL } RequestKind;
typedef enum { ACT_MOVE, ACT_CLICK, ACT_SCROLL, ACT_DRAG, ACT_KEY, ACT_TEXT } ActionKind;
typedef enum { BUTTON_LEFT, BUTTON_RIGHT, BUTTON_MIDDLE } Button;

/** The primary display a picture was taken of: the helper's change count, physical pixels, DPI. */
typedef struct {
    uint32_t epoch, width, height, dpi;
} Display;

typedef struct {
    ActionKind kind;
    uint32_t x, y, x2, y2;
    Button button;
    uint32_t count;
    int32_t dx, dy; // scroll notches: positive is up and right
    uint8_t keys[KEYS_MAX];
    uint32_t key_count;
    uint32_t points[TEXT_MAX_POINTS];
    uint32_t point_count;
} Action;

typedef struct {
    RequestKind kind;
    int keyboard; // land keyboard, or land x y
    uint32_t x, y;
    uint32_t own[OWN_MAX];
    uint32_t own_count;
    char token[TOKEN_HEX + 1];
    uint32_t generation;
    uint32_t within_ms;
    Display display;
    Action action;
} Request;

/* ---------- Reading a request ---------- */

static inline int rule_is_digit(char c) { return c >= '0' && c <= '9'; }
static inline int rule_hex_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1; // upper case too: one spelling for each value
}

/** The next word: bytes up to a space or the end. Two spaces in a row make an empty word. */
typedef struct {
    const char *at;
    size_t left;
} Words;

static inline int rule_word(Words *words, const char **word, size_t *length) {
    if (words->left == 0) return 0;
    size_t n = 0;
    while (n < words->left && words->at[n] != ' ') n++;
    *word = words->at;
    *length = n;
    if (n == words->left) {
        words->at += n;
        words->left = 0;
    } else {
        words->at += n + 1;
        words->left -= n + 1;
        if (words->left == 0) return 0; // a space at the end
    }
    return n > 0;
}

static inline int rule_same(const char *word, size_t length, const char *literal) {
    size_t i = 0;
    for (; i < length; i++)
        if (literal[i] == '\0' || literal[i] != word[i]) return 0;
    return literal[i] == '\0';
}

/** A decimal with no sign and no leading zero, at most `max`. */
static inline int rule_unsigned(const char *word, size_t length, uint64_t max, uint64_t *out) {
    if (length == 0 || length > 20 || (length > 1 && word[0] == '0')) return 0;
    uint64_t value = 0;
    for (size_t i = 0; i < length; i++) {
        if (!rule_is_digit(word[i])) return 0;
        uint64_t digit = (uint64_t)(word[i] - '0');
        if (digit > max || value > (max - digit) / 10) return 0;
        value = value * 10 + digit;
    }
    *out = value;
    return 1;
}

static inline int rule_u32(Words *words, uint32_t max, uint32_t *out) {
    const char *word;
    size_t length;
    uint64_t value;
    if (!rule_word(words, &word, &length) || !rule_unsigned(word, length, max, &value)) return 0;
    *out = (uint32_t)value;
    return 1;
}

/** A notch count: an unsigned decimal, or one with a minus sign that isn't zero. */
static inline int rule_notches(Words *words, int32_t *out) {
    const char *word;
    size_t length;
    uint64_t value;
    if (!rule_word(words, &word, &length)) return 0;
    int negative = word[0] == '-';
    if (!rule_unsigned(word + negative, length - (size_t)negative, SCROLL_MAX, &value)) return 0;
    if (negative && value == 0) return 0;
    *out = negative ? -(int32_t)value : (int32_t)value;
    return 1;
}

static inline int rule_point(Words *words, const Display *display, uint32_t *x, uint32_t *y) {
    return rule_u32(words, display->width - 1, x) && rule_u32(words, display->height - 1, y);
}

/** Strict UTF-8 to code points: no overlong forms, no surrogates, nothing past U+10FFFF. */
static inline int rule_utf8(const uint8_t *bytes, size_t length, uint32_t *points, uint32_t *count) {
    uint32_t n = 0;
    for (size_t i = 0; i < length;) {
        uint8_t first = bytes[i];
        uint32_t point, extra, least;
        if (first < 0x80) point = first, extra = 0, least = 0;
        else if ((first & 0xE0) == 0xC0) point = first & 0x1Fu, extra = 1, least = 0x80;
        else if ((first & 0xF0) == 0xE0) point = first & 0x0Fu, extra = 2, least = 0x800;
        else if ((first & 0xF8) == 0xF0) point = first & 0x07u, extra = 3, least = 0x10000;
        else return 0;
        if (length - i <= extra) return 0;
        for (uint32_t k = 1; k <= extra; k++) {
            uint8_t next = bytes[i + k];
            if ((next & 0xC0) != 0x80) return 0;
            point = (point << 6) | (next & 0x3Fu);
        }
        if (point < least || point > 0x10FFFF || (point >= 0xD800 && point <= 0xDFFF)) return 0;
        // Line breaks and tabs are keys. Other control characters are refused, not typed.
        if ((point < 0x20 && point != '\t' && point != '\n' && point != '\r') ||
            (point >= 0x7F && point <= 0x9F))
            return 0;
        if (n == TEXT_MAX_POINTS) return 0;
        points[n++] = point;
        i += extra + 1;
    }
    *count = n;
    return n > 0;
}

static inline int rule_text(Words *words, Action *action) {
    const char *word;
    size_t length;
    if (!rule_word(words, &word, &length) || length % 2 != 0 || length > TEXT_MAX_POINTS * 8)
        return 0;
    uint8_t bytes[TEXT_MAX_POINTS * 4];
    size_t count = length / 2;
    if (count > sizeof bytes) return 0;
    for (size_t i = 0; i < count; i++) {
        int high = rule_hex_value(word[2 * i]), low = rule_hex_value(word[2 * i + 1]);
        if (high < 0 || low < 0) return 0;
        bytes[i] = (uint8_t)(high << 4 | low);
    }
    return rule_utf8(bytes, count, action->points, &action->point_count);
}

static inline int rule_is_modifier(uint8_t key) {
    return key == 0x10 || key == 0x11 || key == 0x12 || key == 0x5B || key == 0x5C ||
           (key >= 0xA0 && key <= 0xA5);
}

/** Virtual keys joined by +: modifiers first, then one key. No mouse buttons and no VK_PACKET. */
static inline int rule_keys(Words *words, Action *action) {
    const char *word;
    size_t length;
    if (!rule_word(words, &word, &length)) return 0;
    uint32_t n = 0;
    size_t start = 0;
    for (size_t i = 0; i <= length; i++) {
        if (i < length && word[i] != '+') continue;
        uint64_t key;
        if (n == KEYS_MAX || !rule_unsigned(word + start, i - start, 0xFE, &key)) return 0;
        if (key < 0x08 || key == 0xE7) return 0;
        for (uint32_t k = 0; k < n; k++)
            if (action->keys[k] == key) return 0;
        action->keys[n++] = (uint8_t)key;
        start = i + 1;
    }
    for (uint32_t k = 0; k + 1 < n; k++)
        if (!rule_is_modifier(action->keys[k])) return 0;
    action->key_count = n;
    return 1;
}

static inline int rule_action(Words *words, const Display *display, Action *action) {
    const char *word;
    size_t length;
    if (!rule_word(words, &word, &length)) return 0;
    if (rule_same(word, length, "move")) {
        action->kind = ACT_MOVE;
        return rule_point(words, display, &action->x, &action->y);
    }
    if (rule_same(word, length, "click")) {
        action->kind = ACT_CLICK;
        if (!rule_point(words, display, &action->x, &action->y)) return 0;
        if (!rule_word(words, &word, &length)) return 0;
        if (rule_same(word, length, "left")) action->button = BUTTON_LEFT;
        else if (rule_same(word, length, "right")) action->button = BUTTON_RIGHT;
        else if (rule_same(word, length, "middle")) action->button = BUTTON_MIDDLE;
        else return 0;
        return rule_u32(words, CLICKS_MAX, &action->count) && action->count > 0;
    }
    if (rule_same(word, length, "scroll")) {
        action->kind = ACT_SCROLL;
        return rule_point(words, display, &action->x, &action->y) &&
               rule_notches(words, &action->dx) && rule_notches(words, &action->dy) &&
               (action->dx != 0 || action->dy != 0);
    }
    if (rule_same(word, length, "drag")) {
        action->kind = ACT_DRAG;
        return rule_point(words, display, &action->x, &action->y) &&
               rule_point(words, display, &action->x2, &action->y2);
    }
    if (rule_same(word, length, "key")) {
        action->kind = ACT_KEY;
        return rule_keys(words, action);
    }
    if (rule_same(word, length, "text")) {
        action->kind = ACT_TEXT;
        return rule_text(words, action);
    }
    return 0;
}

/**
 * One request line, without its newline. It needs no terminating zero and reads no byte past
 * `length`. Anything it doesn't expect, including a word too many, is 0: the helper then exits.
 */
static inline int parse_request(const char *line, size_t length, Request *out) {
    if (length == 0 || length > LINE_MAX_BYTES) return 0;
    Words words;
    words.at = line;
    words.left = length;
    const char *word;
    size_t n;
    *out = (Request){0};
    if (!rule_word(&words, &word, &n)) return 0;
    int ok;
    if (rule_same(word, n, "check")) ok = 1;
    else if (rule_same(word, n, "use")) out->kind = REQ_USE, ok = 1;
    else if (rule_same(word, n, "mark")) out->kind = REQ_MARK, ok = 1;
    else if (rule_same(word, n, "cancel")) out->kind = REQ_CANCEL, ok = 1;
    else if (rule_same(word, n, "land")) {
        out->kind = REQ_LAND;
        Words peek = words;
        if (rule_word(&peek, &word, &n) && rule_same(word, n, "keyboard")) {
            out->keyboard = 1;
            words = peek;
            ok = 1;
        } else {
            out->keyboard = 0;
            ok = rule_u32(&words, DISPLAY_MAX - 1, &out->x) && rule_u32(&words, DISPLAY_MAX - 1, &out->y);
        }
    } else if (rule_same(word, n, "own")) {
        // The process IDs whose windows are Clawtrate's, joined by commas. They replace the last list.
        out->kind = REQ_OWN;
        ok = rule_word(&words, &word, &n);
        uint32_t count = 0;
        size_t start = 0;
        for (size_t i = 0; ok && i <= n; i++) {
            if (i < n && word[i] != ',') continue;
            uint64_t pid = 0;
            ok = count < OWN_MAX && rule_unsigned(word + start, i - start, UINT32_MAX, &pid) && pid != 0;
            if (ok) out->own[count++] = (uint32_t)pid;
            start = i + 1;
        }
        out->own_count = count;
    } else if (rule_same(word, n, "arm") || rule_same(word, n, "send")) {
        out->kind = word[0] == 'a' ? REQ_ARM : REQ_SEND;
        ok = rule_word(&words, &word, &n) && n == TOKEN_HEX;
        for (size_t i = 0; ok && i < n; i++) ok = rule_hex_value(word[i]) >= 0;
        if (ok) {
            for (size_t i = 0; i < n; i++) out->token[i] = word[i];
            out->token[n] = '\0';
        }
        ok = ok && rule_u32(&words, INT32_MAX, &out->generation) && out->generation > 0;
        if (ok && out->kind == REQ_SEND) {
            Display *d = &out->display;
            ok = rule_u32(&words, WITHIN_MAX_MS, &out->within_ms) && out->within_ms > 0 &&
                 rule_u32(&words, UINT32_MAX, &d->epoch) && rule_u32(&words, DISPLAY_MAX, &d->width) &&
                 rule_u32(&words, DISPLAY_MAX, &d->height) && rule_u32(&words, DPI_MAX, &d->dpi) &&
                 d->width > 0 && d->height > 0 && d->dpi > 0 && rule_action(&words, d, &out->action);
        }
    } else ok = 0;
    return ok && words.left == 0 && words.at == line + length;
}

/* ---------- Where input lands ---------- */

typedef enum { LAND_CLEAR, LAND_CLAWTRATE, LAND_ELEVATED, LAND_UNKNOWN } Landing;
typedef enum { INTEGRITY_READ, INTEGRITY_DENIED, INTEGRITY_UNREAD } IntegrityRead;

/** A window the input would reach, its root or its root owner, by the process that owns it. */
typedef struct {
    uint32_t pid; // 0: it couldn't be read
    IntegrityRead read;
    uint32_t integrity; // the mandatory label's RID, when read
} WindowOwner;

/**
 * Clawtrate's own windows come first, then a higher integrity level, then anything unread. A token
 * Windows won't let this process query belongs to a higher level (or a protected process): either
 * way input can't be sent there, and it is refused as elevated.
 */
static inline Landing land_of(const WindowOwner *owners, size_t count, const uint32_t *own,
                              size_t own_count, int own_integrity_read, uint32_t own_integrity) {
    if (count == 0 || own_count == 0) return LAND_UNKNOWN;
    int elevated = 0, unknown = !own_integrity_read;
    for (size_t i = 0; i < count; i++) {
        if (owners[i].pid == 0) {
            unknown = 1;
            continue;
        }
        for (size_t k = 0; k < own_count; k++)
            if (own[k] == owners[i].pid) return LAND_CLAWTRATE;
        if (owners[i].read == INTEGRITY_DENIED) elevated = 1;
        else if (owners[i].read != INTEGRITY_READ) unknown = 1;
        else if (own_integrity_read && owners[i].integrity > own_integrity) elevated = 1;
    }
    return elevated ? LAND_ELEVATED : unknown ? LAND_UNKNOWN : LAND_CLEAR;
}

/** Alt+Tab and the Windows key leave Clawtrate, as Cmd+Tab and Cmd+Space do on a Mac. */
static inline int rule_is_escape(const Action *action) {
    if (action->kind != ACT_KEY) return 0;
    if (action->key_count == 1) return action->keys[0] == 0x5B;
    return action->key_count == 2 && action->keys[0] == 0x12 && action->keys[1] == 0x09;
}

static inline int may_land(Landing landing, const Action *action) {
    return landing == LAND_CLEAR || (landing == LAND_CLAWTRATE && rule_is_escape(action));
}

/* ---------- Whether the next input may go out ---------- */

typedef enum { FACT_UNREAD = -1, FACT_NO = 0, FACT_YES = 1 } Fact;

/** What the helper read right before an input. Every fact it couldn't read is FACT_UNREAD. */
typedef struct {
    int stopping;
    uint32_t armed_generation; // 0: nothing is armed, or it was cancelled
    const char *armed_token;
    uint64_t now_ms, deadline_ms;
    Fact dpi_aware;      // per-monitor aware (v2) on this thread
    Fact own_desktop;    // the helper runs on WinSta0\Default, so not in a service's session
    Fact console;        // this session is the console's, and not session 0
    Fact active;         // the session is connected (WTSActive)
    Fact unlocked;       // the session isn't locked
    Fact input_desktop;  // the desktop taking input is Default: no UAC prompt or Ctrl+Alt+Del
    uint32_t session_changes; // lock, unlock, connect or disconnect notices since the arm
    Fact hooks;          // both low-level hooks are in and their thread runs
    uint32_t keys_sent, keys_seen;   // the helper's keyboard events, sent and seen by the keyboard hook
    uint32_t mouse_sent, mouse_seen; // the same for the mouse hook
    Fact last_input_read;
    uint32_t last_input_tick; // GetLastInputInfo: the session's last input, whoever sent it
    uint32_t hooks_tick;      // the last time either hook was called, or when they went in
    uint32_t person;     // events without the helper's tag since the last mark
    Fact display_read;
    Display display;
    Landing landing;
} GateFacts;

typedef enum {
    GATE_OPEN,
    GATE_CANCELLED,
    GATE_TOKEN,
    GATE_DEADLINE,
    GATE_SERVICE,
    GATE_SESSION,
    GATE_LOCKED,
    GATE_DIALOG,
    GATE_DISPLAY,
    GATE_HOOK,
    GATE_PERSON,
    GATE_CLAWTRATE,
    GATE_ELEVATED,
    GATE_UNKNOWN,
    GATE_FAILED,
} Reason;

static inline const char *reason_word(Reason reason) {
    static const char *const words[] = {
        "none",    "cancelled", "token", "deadline", "service",   "session",  "locked",
        "dialog",  "display",   "hook",  "person",   "clawtrate", "elevated", "unknown",
        "failed",
    };
    return (unsigned)reason < sizeof words / sizeof *words ? words[reason] : "unknown";
}

static inline int rule_token_equal(const char *a, const char *b) {
    if (!a || !b) return 0;
    unsigned diff = 0;
    for (int i = 0; i < TOKEN_HEX; i++) diff |= (unsigned)(a[i] ^ b[i]);
    return diff == 0 && a[TOKEN_HEX] == '\0' && b[TOKEN_HEX] == '\0';
}

/** How much later than the hooks' last call Windows may date the last input. */
enum { HOOK_SLACK_MS = 50 };

/**
 * Whether both hooks are known to be alive. Windows drops a hook that is slow to answer and tells
 * nobody. Each hook must have seen every event of its own kind the helper sent, and Windows' own
 * record of the last input must be no newer than the last event a hook saw: input no hook saw means
 * one of them is gone. The ticks are GetTickCount's, which wraps after 49 days.
 */
static inline int hooks_alive(const GateFacts *f) {
    return f->hooks == FACT_YES && f->keys_seen >= f->keys_sent && f->mouse_seen >= f->mouse_sent &&
           f->last_input_read == FACT_YES && (int32_t)(f->last_input_tick - f->hooks_tick) <= HOOK_SLACK_MS;
}

/** An event is the helper's own only when it carries the tag. Windows' injected flag doesn't count. */
static inline int own_event(uint64_t extra, uint64_t tag) { return tag != 0 && extra == tag; }

/** The one check before each SendInput call. Only FACT_YES passes, so a fact not read refuses. */
static inline Reason gate(const Request *send, const GateFacts *f) {
    if (f->stopping || f->armed_generation == 0) return GATE_CANCELLED;
    if (send->generation != f->armed_generation || !rule_token_equal(send->token, f->armed_token))
        return GATE_TOKEN;
    if (f->now_ms >= f->deadline_ms) return GATE_DEADLINE;
    if (f->own_desktop != FACT_YES) return GATE_SERVICE;
    if (f->console != FACT_YES || f->active != FACT_YES || f->session_changes != 0) return GATE_SESSION;
    if (f->unlocked != FACT_YES) return GATE_LOCKED;
    if (f->input_desktop != FACT_YES) return GATE_DIALOG;
    if (f->dpi_aware != FACT_YES || f->display_read != FACT_YES ||
        f->display.epoch != send->display.epoch || f->display.width != send->display.width ||
        f->display.height != send->display.height || f->display.dpi != send->display.dpi)
        return GATE_DISPLAY;
    if (!hooks_alive(f)) return GATE_HOOK;
    if (f->person != 0) return GATE_PERSON;
    if (!may_land(f->landing, &send->action))
        return f->landing == LAND_CLAWTRATE ? GATE_CLAWTRATE
               : f->landing == LAND_ELEVATED ? GATE_ELEVATED
                                             : GATE_UNKNOWN;
    return GATE_OPEN;
}

/** What `check` answers, from the same facts: ready, service, locked, dialog, display or unknown. */
static inline const char *check_word(const GateFacts *f) {
    if (f->own_desktop != FACT_YES) return "service";
    if (f->console != FACT_YES || f->active != FACT_YES || f->unlocked != FACT_YES) return "locked";
    if (f->input_desktop != FACT_YES) return "dialog";
    if (f->dpi_aware != FACT_YES || f->display_read != FACT_YES || f->display.width == 0 ||
        f->display.height == 0 || f->display.dpi == 0)
        return "display";
    if (!hooks_alive(f)) return "unknown";
    return "ready";
}

/* ---------- Text pieces ---------- */

static inline int rule_line_break(uint32_t point) { return point == '\n' || point == '\r'; }

/** Where the piece starting at `start` ends: a line break goes alone, other text in 16s. */
static inline size_t piece_end(const uint32_t *points, size_t count, size_t start) {
    if (start >= count) return count;
    if (rule_line_break(points[start])) return start + 1;
    size_t end = start;
    while (end < count && end - start < PIECE_POINTS && !rule_line_break(points[end])) end++;
    return end;
}

/** UTF-16 units, as the engine counts what was typed. */
static inline uint32_t utf16_units(const uint32_t *points, size_t count) {
    uint32_t units = 0;
    for (size_t i = 0; i < count; i++) units += points[i] > 0xFFFF ? 2u : 1u;
    return units;
}

/* ---------- Events ---------- */

typedef enum { EV_KEY_DOWN, EV_KEY_UP, EV_CHAR_DOWN, EV_CHAR_UP, EV_MOVE, EV_BUTTON_DOWN, EV_BUTTON_UP, EV_WHEEL, EV_HWHEEL } EventKind;

/** One input event. Mouse events carry SendInput's absolute 0 to 65535 place. */
typedef struct {
    EventKind kind;
    uint32_t value; // the virtual key, the UTF-16 unit or the button
    int32_t amount; // wheel movement
    uint32_t ax, ay;
} Event;

static inline Event rule_event(EventKind kind, uint32_t value, int32_t amount, uint32_t ax, uint32_t ay) {
    Event e;
    e.kind = kind;
    e.value = value;
    e.amount = amount;
    e.ax = ax;
    e.ay = ay;
    return e;
}

/**
 * A physical pixel on the primary display in SendInput's absolute range: the smallest value that
 * Windows maps back to this pixel, pixel = value * size / 65536, rounded down. The parser keeps
 * the pixel below the size, so the value stays at most 65535.
 */
static inline uint32_t to_absolute(uint32_t pixel, uint32_t size) {
    if (size == 0) return 0;
    return (uint32_t)(((uint64_t)pixel * 65536u + size - 1) / size);
}

static inline int rule_is_extended(uint8_t key) {
    switch (key) {
    case 0x21: case 0x22: case 0x23: case 0x24: // Page Up, Page Down, End, Home
    case 0x25: case 0x26: case 0x27: case 0x28: // arrows
    case 0x2C: case 0x2D: case 0x2E:            // Print Screen, Insert, Delete
    case 0x5B: case 0x5C: case 0x5D:            // Windows keys, Menu
    case 0x6F: case 0x90:                       // keypad divide, Num Lock
    case 0xA3: case 0xA5:                       // right Ctrl, right Alt
        return 1;
    default:
        return 0;
    }
}

/** A key with its modifiers: each down in order, then each up in reverse. Nothing is left down. */
static inline size_t plan_key(const Action *action, Event *out) {
    size_t n = 0;
    for (uint32_t i = 0; i < action->key_count; i++)
        out[n++] = rule_event(EV_KEY_DOWN, action->keys[i], 0, 0, 0);
    for (uint32_t i = action->key_count; i-- > 0;)
        out[n++] = rule_event(EV_KEY_UP, action->keys[i], 0, 0, 0);
    return n;
}

/** One piece of text: Return for a line break, Tab for a tab, and each UTF-16 unit down then up. */
static inline size_t plan_piece(const uint32_t *points, size_t count, Event *out) {
    size_t n = 0;
    for (size_t i = 0; i < count; i++) {
        uint32_t point = points[i];
        if (rule_line_break(point) || point == '\t') {
            uint32_t key = point == '\t' ? 0x09u : 0x0Du;
            out[n++] = rule_event(EV_KEY_DOWN, key, 0, 0, 0);
            out[n++] = rule_event(EV_KEY_UP, key, 0, 0, 0);
        } else if (point > 0xFFFF) {
            uint32_t high = 0xD800 + ((point - 0x10000) >> 10), low = 0xDC00 + ((point - 0x10000) & 0x3FF);
            out[n++] = rule_event(EV_CHAR_DOWN, high, 0, 0, 0);
            out[n++] = rule_event(EV_CHAR_UP, high, 0, 0, 0);
            out[n++] = rule_event(EV_CHAR_DOWN, low, 0, 0, 0);
            out[n++] = rule_event(EV_CHAR_UP, low, 0, 0, 0);
        } else {
            out[n++] = rule_event(EV_CHAR_DOWN, point, 0, 0, 0);
            out[n++] = rule_event(EV_CHAR_UP, point, 0, 0, 0);
        }
    }
    return n;
}

/** The move that comes first for every mouse action, to where it starts. */
static inline Event plan_move(uint32_t x, uint32_t y, const Display *display) {
    return rule_event(EV_MOVE, 0, 0, to_absolute(x, display->width), to_absolute(y, display->height));
}

/**
 * What a mouse action does once the pointer is at its start. Every press is released in the same
 * call, and each event names the place, so the pointer can't have moved in between.
 */
static inline size_t plan_mouse(const Action *action, const Display *display, Event *out) {
    uint32_t ax = to_absolute(action->x, display->width), ay = to_absolute(action->y, display->height);
    size_t n = 0;
    if (action->kind == ACT_CLICK) {
        for (uint32_t i = 0; i < action->count; i++) {
            out[n++] = rule_event(EV_BUTTON_DOWN, (uint32_t)action->button, 0, ax, ay);
            out[n++] = rule_event(EV_BUTTON_UP, (uint32_t)action->button, 0, ax, ay);
        }
    } else if (action->kind == ACT_SCROLL) {
        if (action->dy != 0) out[n++] = rule_event(EV_WHEEL, 0, action->dy * WHEEL_STEP, ax, ay);
        if (action->dx != 0) out[n++] = rule_event(EV_HWHEEL, 0, action->dx * WHEEL_STEP, ax, ay);
    } else if (action->kind == ACT_DRAG) {
        out[n++] = rule_event(EV_BUTTON_DOWN, BUTTON_LEFT, 0, ax, ay);
        for (uint32_t step = 1; step <= DRAG_STEPS; step++) {
            int64_t x = action->x + ((int64_t)action->x2 - action->x) * step / DRAG_STEPS;
            int64_t y = action->y + ((int64_t)action->y2 - action->y) * step / DRAG_STEPS;
            out[n++] = rule_event(EV_MOVE, 0, 0, to_absolute((uint32_t)x, display->width),
                              to_absolute((uint32_t)y, display->height));
        }
        Event up = out[n - 1];
        up.kind = EV_BUTTON_UP;
        up.value = BUTTON_LEFT;
        out[n++] = up;
    }
    return n;
}

/** The keys and buttons the helper holds down: what went in without its release. */
typedef struct {
    uint8_t keys[256];
    uint8_t buttons[3];
} Held;

/** Account for the first `inserted` events of a call: SendInput may insert fewer than asked. */
static inline void held_apply(Held *held, const Event *events, size_t inserted) {
    for (size_t i = 0; i < inserted; i++) {
        const Event *e = &events[i];
        if (e->kind == EV_KEY_DOWN) held->keys[e->value & 0xFF] = 1;
        else if (e->kind == EV_KEY_UP) held->keys[e->value & 0xFF] = 0;
        else if (e->kind == EV_BUTTON_DOWN && e->value < 3) held->buttons[e->value] = 1;
        else if (e->kind == EV_BUTTON_UP && e->value < 3) held->buttons[e->value] = 0;
    }
}

/** The releases for everything still held. A Unicode unit holds nothing: it is a character. */
static inline size_t plan_release(const Held *held, Event *out) {
    size_t n = 0;
    for (uint32_t key = 0; key < 256; key++)
        if (held->keys[key]) out[n++] = rule_event(EV_KEY_UP, key, 0, 0, 0);
    for (uint32_t button = 0; button < 3; button++)
        if (held->buttons[button]) out[n++] = rule_event(EV_BUTTON_UP, button, 0, 0, 0);
    return n;
}

/** Everything a call could hold if it went in only up to some point: for a stop that can't wait. */
static inline void held_downs(Held *held, const Event *events, size_t count) {
    for (size_t i = 0; i < count; i++) {
        if (events[i].kind == EV_KEY_DOWN) held->keys[events[i].value & 0xFF] = 1;
        else if (events[i].kind == EV_BUTTON_DOWN && events[i].value < 3) held->buttons[events[i].value] = 1;
    }
}

static inline int rule_is_keyboard(const Event *e) { return e->kind <= EV_CHAR_UP; }

/* ---------- One send, from first check to answer ---------- */

/**
 * What the Windows side does for the steps below. `read` fills every fact but the landing; `land`
 * finds where input would land; `refresh` reads the fast facts again (the arm, the person count
 * and the hooks) inside the input lock; `inject` is SendInput, and accounts for what went in;
 * `release` lets go of whatever is held; `cursor` says where the pointer is.
 */
typedef struct {
    void *context;
    void (*wait_hooks)(void *context);
    void (*read)(void *context, GateFacts *facts, uint64_t deadline);
    Landing (*land)(void *context, int keyboard, uint32_t x, uint32_t y);
    void (*lock)(void *context);
    void (*refresh)(void *context, GateFacts *facts);
    size_t (*inject)(void *context, const Event *events, size_t count);
    void (*release)(void *context);
    void (*unlock)(void *context);
    int (*cursor)(void *context, uint32_t *x, uint32_t *y);
} Ops;

typedef enum { SENT_NONE, SENT_PART, SENT_ALL } Sent;

/** Where a step lands: the keyboard's window, or one point, or both ends of a drag. */
typedef struct {
    int keyboard, two;
    uint32_t x, y, x2, y2;
} Target;

/**
 * One SendInput call. The hooks catch up first, then every fact is read and judged, then the
 * fast facts are read and judged again inside the lock, and the call follows at once. Whatever it
 * leaves held is let go, even when it went in only in part.
 */
static inline Sent send_step(const Request *r, uint64_t deadline, const Ops *ops, const Target *t,
                             const Event *events, size_t count, Reason *reason) {
    GateFacts f;
    ops->wait_hooks(ops->context);
    ops->read(ops->context, &f, deadline);
    f.landing = ops->land(ops->context, t->keyboard, t->x, t->y);
    if (t->two && f.landing == LAND_CLEAR) f.landing = ops->land(ops->context, 0, t->x2, t->y2);
    *reason = gate(r, &f);
    if (*reason != GATE_OPEN) return SENT_NONE;
    ops->lock(ops->context);
    ops->refresh(ops->context, &f);
    *reason = gate(r, &f);
    size_t done = *reason == GATE_OPEN ? ops->inject(ops->context, events, count) : 0;
    if (done < count) ops->release(ops->context);
    ops->unlock(ops->context);
    if (*reason != GATE_OPEN) return SENT_NONE;
    if (done < count) *reason = GATE_FAILED;
    return done == count ? SENT_ALL : done ? SENT_PART : SENT_NONE;
}

/** How a send ended: why it stopped (GATE_OPEN when all went in), and what went in. */
typedef struct {
    Reason reason;
    int any;        // something went in
    uint32_t units; // UTF-16 units of whole pieces of text that went in
    int unsure;     // a call went in only in part
} Outcome;

/**
 * A whole send. Keys are one call. Text is one call per piece, each checked again, so a stop
 * lets at most the piece already inside SendInput through. A mouse action first moves the pointer
 * to its start, and presses only if the pointer got there exactly.
 */
static inline Outcome run_send(const Request *r, uint64_t deadline, const Ops *ops) {
    const Action *a = &r->action;
    Outcome out = {GATE_OPEN, 0, 0, 0};
    Event events[PLAN_MAX];
    Target keyboard = {1, 0, 0, 0, 0, 0};
    Target point = {0, 0, 0, 0, 0, 0};
    point.two = a->kind == ACT_DRAG;
    point.x = a->x, point.y = a->y, point.x2 = a->x2, point.y2 = a->y2;
    Sent sent;
    if (a->kind == ACT_KEY) {
        sent = send_step(r, deadline, ops, &keyboard, events, plan_key(a, events), &out.reason);
        out.any = sent != SENT_NONE;
        out.unsure = sent == SENT_PART;
    } else if (a->kind == ACT_TEXT) {
        for (size_t start = 0; start < a->point_count && out.reason == GATE_OPEN;) {
            size_t end = piece_end(a->points, a->point_count, start);
            sent = send_step(r, deadline, ops, &keyboard, events, plan_piece(a->points + start, end - start, events),
                             &out.reason);
            if (sent == SENT_ALL) out.units += utf16_units(a->points + start, end - start);
            out.any |= sent != SENT_NONE;
            out.unsure |= sent == SENT_PART;
            start = end;
        }
    } else {
        events[0] = plan_move(a->x, a->y, &r->display);
        sent = send_step(r, deadline, ops, &point, events, 1, &out.reason);
        out.any = sent != SENT_NONE;
        if (sent == SENT_ALL && a->kind != ACT_MOVE) {
            uint32_t x, y;
            if (!ops->cursor(ops->context, &x, &y) || x != a->x || y != a->y) {
                out.reason = GATE_FAILED;
            } else {
                sent = send_step(r, deadline, ops, &point, events, plan_mouse(a, &r->display, events), &out.reason);
                out.unsure = sent == SENT_PART;
            }
        }
    }
    return out;
}

#endif
