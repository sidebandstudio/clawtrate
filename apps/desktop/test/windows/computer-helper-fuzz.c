// Fuzzes the Windows computer helper's request reader: changed copies of good lines, random bytes,
// and made-up good requests that must read back as made. Each line is parsed from a buffer of its
// exact size, so the sanitizers catch any read past it. Whatever reads as good must also be within
// every limit, cut into pieces of at most 16, and leave nothing held.
// Usage: computer-helper-fuzz SECONDS SEED
#define _CRT_SECURE_NO_WARNINGS
#include "../../packaging/windows/computer-helper-rules.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static uint64_t state;
static uint32_t next(void) {
    state ^= state << 13, state ^= state >> 7, state ^= state << 17;
    return (uint32_t)(state >> 11);
}
static uint32_t below(uint32_t n) { return n ? next() % n : 0; }

static void fail(const char *what, const char *line, size_t length) {
    fprintf(stderr, "%s: %.*s\n", what, (int)(length > 200 ? 200 : length), line);
    exit(1);
}

static const char *const SEEDS[] = {
    "check", "use", "mark", "cancel", "land keyboard", "land 10 20", "own 4,5,6",
    "arm 0123456789abcdef0123456789abcdef 9",
    "send 0123456789abcdef0123456789abcdef 9 5000 3 1920 1080 144 move 5 5",
    "send 0123456789abcdef0123456789abcdef 9 5000 3 1920 1080 144 click 5 5 left 2",
    "send 0123456789abcdef0123456789abcdef 9 5000 3 1920 1080 144 scroll 5 5 -3 0",
    "send 0123456789abcdef0123456789abcdef 9 5000 3 1920 1080 144 drag 1 2 3 4",
    "send 0123456789abcdef0123456789abcdef 9 5000 3 1920 1080 144 key 17+16+65",
    "send 0123456789abcdef0123456789abcdef 9 5000 3 1920 1080 144 text 43c3a9f09f99820a09",
};
enum { SEED_COUNT = sizeof SEEDS / sizeof *SEEDS };

/** Everything a good request promises the helper. */
static void check_request(const Request *r, const char *line, size_t length) {
    if (r->kind == REQ_OWN && (r->own_count == 0 || r->own_count > OWN_MAX)) fail("own count", line, length);
    if (r->kind == REQ_LAND && !r->keyboard && (r->x >= DISPLAY_MAX || r->y >= DISPLAY_MAX)) fail("land", line, length);
    if (r->kind != REQ_ARM && r->kind != REQ_SEND) return;
    for (int i = 0; i < TOKEN_HEX; i++)
        if (rule_hex_value(r->token[i]) < 0) fail("token", line, length);
    if (r->token[TOKEN_HEX] != '\0' || r->generation == 0 || r->generation > INT32_MAX) fail("generation", line, length);
    if (r->kind != REQ_SEND) return;
    const Display *d = &r->display;
    const Action *a = &r->action;
    if (r->within_ms == 0 || r->within_ms > WITHIN_MAX_MS || d->width == 0 || d->width > DISPLAY_MAX ||
        d->height == 0 || d->height > DISPLAY_MAX || d->dpi == 0 || d->dpi > DPI_MAX)
        fail("header", line, length);
    Event plan[PLAN_MAX], release[260];
    Held held;
    memset(&held, 0, sizeof held);
    size_t n = 0;
    switch (a->kind) {
    case ACT_DRAG:
        if (a->x2 >= d->width || a->y2 >= d->height) fail("drag end", line, length);
        /* fall through */
    case ACT_MOVE:
    case ACT_CLICK:
    case ACT_SCROLL:
        if (a->x >= d->width || a->y >= d->height) fail("point", line, length);
        if (a->kind == ACT_CLICK && (a->count == 0 || a->count > CLICKS_MAX || a->button > BUTTON_MIDDLE))
            fail("click", line, length);
        if (a->kind == ACT_SCROLL && ((a->dx == 0 && a->dy == 0) || a->dx > SCROLL_MAX || a->dx < -SCROLL_MAX ||
                                      a->dy > SCROLL_MAX || a->dy < -SCROLL_MAX))
            fail("scroll", line, length);
        n = plan_mouse(a, d, plan);
        break;
    case ACT_KEY:
        if (a->key_count == 0 || a->key_count > KEYS_MAX) fail("keys", line, length);
        n = plan_key(a, plan);
        break;
    case ACT_TEXT: {
        if (a->point_count == 0 || a->point_count > TEXT_MAX_POINTS) fail("text count", line, length);
        for (uint32_t i = 0; i < a->point_count; i++) {
            uint32_t p = a->points[i];
            if (p > 0x10FFFF || (p >= 0xD800 && p <= 0xDFFF) || (p < 0x20 && p != 9 && p != 10 && p != 13) ||
                (p >= 0x7F && p <= 0x9F))
                fail("code point", line, length);
        }
        for (size_t start = 0; start < a->point_count;) {
            size_t end = piece_end(a->points, a->point_count, start);
            if (end <= start || end - start > PIECE_POINTS) fail("piece", line, length);
            n = plan_piece(a->points + start, end - start, plan);
            if (n > PIECE_EVENTS_MAX) fail("piece events", line, length);
            held_apply(&held, plan, n);
            start = end;
        }
        n = 0;
        break;
    }
    default:
        fail("action", line, length);
    }
    if (n > PLAN_MAX) fail("plan", line, length);
    held_apply(&held, plan, n);
    if (plan_release(&held, release) != 0) fail("held", line, length);
}

static char buffer[LINE_MAX_BYTES + 512];

static size_t mutate(size_t length) {
    int rounds = 1 + (int)below(6);
    for (int k = 0; k < rounds; k++) {
        size_t at = below((uint32_t)length + 1);
        switch (below(7)) {
        case 0: // change a byte
            if (length) buffer[below((uint32_t)length)] = (char)next();
            break;
        case 1: // a likely byte
            if (length) buffer[below((uint32_t)length)] = " 0123456789abcdef-+,\n\0x"[below(24)];
            break;
        case 2: // insert
            if (length < sizeof buffer - 1) {
                memmove(buffer + at + 1, buffer + at, length - at);
                buffer[at] = below(4) ? " 019af-+,"[below(9)] : (char)next();
                length++;
            }
            break;
        case 3: // delete
            if (length && at < length) {
                memmove(buffer + at, buffer + at + 1, length - at - 1);
                length--;
            }
            break;
        case 4: { // repeat a run
            size_t from = below((uint32_t)length + 1), run = below(64);
            if (from + run > length) run = length - from;
            if (length + run < sizeof buffer) {
                memmove(buffer + at + run, buffer + at, length - at);
                memmove(buffer + at, buffer + (from >= at ? from + run : from), run);
                length += run;
            }
            break;
        }
        case 5: // cut
            length = at;
            break;
        default: { // splice another seed's tail
            const char *other = SEEDS[below(SEED_COUNT)];
            size_t from = below((uint32_t)strlen(other) + 1), tail = strlen(other) - from;
            if (at + tail < sizeof buffer) {
                memcpy(buffer + at, other + from, tail);
                length = at + tail;
            }
        }
        }
    }
    return length;
}

/** A good send made up at random, written out, which must read back the same. */
static size_t made_up(Request *made) {
    memset(made, 0, sizeof *made);
    made->kind = REQ_SEND;
    for (int i = 0; i < TOKEN_HEX; i++) made->token[i] = "0123456789abcdef"[below(16)];
    made->generation = 1 + below(INT32_MAX);
    made->within_ms = 1 + below(WITHIN_MAX_MS);
    made->display.epoch = next();
    made->display.width = 1 + below(DISPLAY_MAX);
    made->display.height = 1 + below(DISPLAY_MAX);
    made->display.dpi = 1 + below(DPI_MAX);
    Action *a = &made->action;
    int n = sprintf(buffer, "send %s %u %u %u %u %u %u ", made->token, made->generation, made->within_ms,
                    made->display.epoch, made->display.width, made->display.height, made->display.dpi);
    a->x = below(made->display.width), a->y = below(made->display.height);
    switch (below(5)) {
    case 0:
        a->kind = ACT_CLICK, a->button = (Button)below(3), a->count = 1 + below(3);
        n += sprintf(buffer + n, "click %u %u %s %u", a->x, a->y, (const char *[]){"left", "right", "middle"}[a->button],
                     a->count);
        break;
    case 1:
        a->kind = ACT_SCROLL, a->dx = (int32_t)below(41) - 20, a->dy = a->dx ? (int32_t)below(41) - 20 : 1 + (int32_t)below(20);
        n += sprintf(buffer + n, "scroll %u %u %d %d", a->x, a->y, a->dx, a->dy);
        break;
    case 2:
        a->kind = ACT_DRAG, a->x2 = below(made->display.width), a->y2 = below(made->display.height);
        n += sprintf(buffer + n, "drag %u %u %u %u", a->x, a->y, a->x2, a->y2);
        break;
    case 3: {
        static const uint8_t mods[] = {0x10, 0x11, 0x12, 0x5B};
        a->kind = ACT_KEY;
        a->x = a->y = 0;
        n += sprintf(buffer + n, "key ");
        for (int i = 0; i < 4; i++)
            if (below(2)) a->keys[a->key_count++] = mods[i];
        a->keys[a->key_count++] = (uint8_t)(0x41 + below(26));
        for (uint32_t i = 0; i < a->key_count; i++) n += sprintf(buffer + n, i ? "+%u" : "%u", a->keys[i]);
        break;
    }
    default: {
        a->kind = ACT_TEXT;
        a->x = a->y = 0;
        n += sprintf(buffer + n, "text ");
        a->point_count = 1 + below(TEXT_MAX_POINTS);
        for (uint32_t i = 0; i < a->point_count; i++) {
            uint32_t p;
            do p = below(8) == 0 ? (uint32_t)"\n\r\t"[below(3)] : below(2) ? 0x20 + below(0x5F) : below(0x110000);
            while ((p >= 0xD800 && p <= 0xDFFF) || (p < 0x20 && p != 9 && p != 10 && p != 13) || (p >= 0x7F && p <= 0x9F));
            a->points[i] = p;
            unsigned char bytes[4];
            int count = p < 0x80 ? 1 : p < 0x800 ? 2 : p < 0x10000 ? 3 : 4;
            if (count == 1) bytes[0] = (unsigned char)p;
            else {
                for (int k = count - 1; k > 0; k--) bytes[k] = (unsigned char)(0x80 | (p & 0x3F)), p >>= 6;
                bytes[0] = (unsigned char)((count == 2 ? 0xC0 : count == 3 ? 0xE0 : 0xF0) | p);
            }
            for (int k = 0; k < count; k++) n += sprintf(buffer + n, "%02x", bytes[k]);
        }
    }
    }
    return (size_t)n;
}

int main(int argc, char **argv) {
    double seconds = argc > 1 ? atof(argv[1]) : 2;
    state = argc > 2 ? strtoull(argv[2], NULL, 10) : 1;
    if (state == 0) state = 1;
    clock_t until = clock() + (clock_t)(seconds * CLOCKS_PER_SEC);
    static Request request, made;
    uint64_t runs = 0, good = 0;
    while (clock() < until) {
        for (int batch = 0; batch < 256; batch++, runs++) {
            size_t length;
            int kind = (int)below(10);
            if (kind == 0) {
                length = below(256);
                for (size_t i = 0; i < length; i++) buffer[i] = (char)next();
            } else if (kind == 1) {
                length = made_up(&made);
            } else {
                strcpy(buffer, SEEDS[below(SEED_COUNT)]);
                length = mutate(strlen(buffer));
            }
            char *copy = malloc(length ? length : 1);
            if (!copy) return 2;
            memcpy(copy, buffer, length);
            int ok = parse_request(copy, length, &request);
            if (kind == 1) {
                Action *got = &request.action, *want = &made.action;
                if (!ok || request.generation != made.generation || strcmp(request.token, made.token) != 0 ||
                    request.within_ms != made.within_ms || memcmp(&request.display, &made.display, sizeof made.display) != 0 ||
                    got->kind != want->kind || got->x != want->x || got->y != want->y || got->x2 != want->x2 ||
                    got->y2 != want->y2 || got->dx != want->dx || got->dy != want->dy || got->count != want->count ||
                    got->button != want->button || got->key_count != want->key_count ||
                    memcmp(got->keys, want->keys, sizeof want->keys) != 0 || got->point_count != want->point_count ||
                    memcmp(got->points, want->points, want->point_count * sizeof *want->points) != 0)
                    fail("made-up request", buffer, length);
            }
            if (ok) {
                good++;
                check_request(&request, copy, length);
            }
            free(copy);
        }
    }
    printf("%llu lines, %llu read as good\n", (unsigned long long)runs, (unsigned long long)good);
    return 0;
}
