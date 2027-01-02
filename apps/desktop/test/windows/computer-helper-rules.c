// The Windows computer helper's rules on made-up facts and lines. Nothing here reads or operates a
// real desktop. Linux and macOS run it with sanitizers, the Windows job with the Microsoft compiler.
#define _CRT_SECURE_NO_WARNINGS // sprintf and strcat into buffers sized here
#include "../../packaging/windows/computer-helper-rules.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;
static void failed(int line, const char *condition) {
    fprintf(stderr, "computer-helper-rules.c:%d: %s\n", line, condition);
    failures++;
}
#define CHECK(condition) ((condition) ? (void)0 : failed(__LINE__, #condition))

static Request request;
static const char TOKEN[] = "0123456789abcdef0123456789abcdef";

/** Parse a copy of exactly its length, so a read past the end shows under the address sanitizer. */
static int parse(const char *line) {
    size_t length = strlen(line);
    char *copy = malloc(length ? length : 1);
    if (!copy) abort();
    memcpy(copy, line, length);
    int ok = parse_request(copy, length, &request);
    free(copy);
    return ok;
}

static char line[LINE_MAX_BYTES + 64];
static const char *send_line(const char *action) {
    snprintf(line, sizeof line, "send %s 7 5000 3 1920 1080 144 %s", TOKEN, action);
    return line;
}

static void hex_line(const char *utf8) {
    char *at = line + sprintf(line, "send %s 7 5000 3 1920 1080 144 text ", TOKEN);
    for (const unsigned char *c = (const unsigned char *)utf8; *c; c++) at += sprintf(at, "%02x", *c);
}

static void requests(void) {
    CHECK(parse("check") && request.kind == REQ_CHECK);
    CHECK(parse("use") && request.kind == REQ_USE);
    CHECK(parse("mark") && request.kind == REQ_MARK);
    CHECK(parse("cancel") && request.kind == REQ_CANCEL);
    CHECK(parse("land keyboard") && request.kind == REQ_LAND && request.keyboard);
    CHECK(parse("land 0 32766") && !request.keyboard && request.x == 0 && request.y == 32766);
    CHECK(!parse("land 0 32767") && !parse("land 5") && !parse("land keyboard 1") && !parse("land -1 2"));
    CHECK(parse("own 4,4294967295,12") && request.kind == REQ_OWN && request.own_count == 3 &&
          request.own[1] == 4294967295u);
    CHECK(!parse("own") && !parse("own 0") && !parse("own 1,,2") && !parse("own 1,") && !parse("own 4294967296"));
    {
        char many[OWN_MAX * 4 + 16] = "own 1";
        for (int i = 2; i <= OWN_MAX; i++) sprintf(many + strlen(many), ",%d", i);
        CHECK(parse(many) && request.own_count == OWN_MAX);
        strcat(many, ",99");
        CHECK(!parse(many));
    }
    snprintf(line, sizeof line, "arm %s 2147483647", TOKEN);
    CHECK(parse(line) && request.kind == REQ_ARM && request.generation == 2147483647u &&
          strcmp(request.token, TOKEN) == 0);
    snprintf(line, sizeof line, "arm %s 0", TOKEN);
    CHECK(!parse(line));
    snprintf(line, sizeof line, "arm %s 2147483648", TOKEN);
    CHECK(!parse(line));
    CHECK(!parse("arm 0123456789ABCDEF0123456789abcdef 1")); // one spelling: lower case
    CHECK(!parse("arm 0123456789abcdef0123456789abcde 1"));
    CHECK(!parse("arm 0123456789abcdef0123456789abcdef0 1"));

    // Anything else ends the helper: an empty line, stray spaces, a word too many, an unknown word.
    const char *bad[] = {"", " ", "check ", " check", "check  ", "check now", "Check", "checks", "chec",
                         "use 1", "mark x", "cancel 3", "land", "land  1 2", "land 01 2", "land 1 2 "};
    for (size_t i = 0; i < sizeof bad / sizeof *bad; i++) CHECK(!parse(bad[i]));
    CHECK(!parse_request("check\n", 6, &request) && !parse_request("check", 0, &request));
    CHECK(!parse_request("ch\0ck", 5, &request));
}

static void sends(void) {
    CHECK(parse(send_line("move 1919 1079")) && request.kind == REQ_SEND && request.action.kind == ACT_MOVE &&
          request.within_ms == 5000 && request.display.epoch == 3 && request.display.width == 1920 &&
          request.display.height == 1080 && request.display.dpi == 144 && request.generation == 7);
    CHECK(!parse(send_line("move 1920 5")) && !parse(send_line("move 5 1080")));
    CHECK(parse(send_line("click 10 20 right 2")) && request.action.kind == ACT_CLICK &&
          request.action.button == BUTTON_RIGHT && request.action.count == 2);
    CHECK(parse(send_line("click 10 20 middle 3")) && request.action.button == BUTTON_MIDDLE);
    CHECK(!parse(send_line("click 10 20 left 0")) && !parse(send_line("click 10 20 left 4")) &&
          !parse(send_line("click 10 20 side 1")) && !parse(send_line("click 10 20 left")));
    CHECK(parse(send_line("scroll 5 5 0 -20")) && request.action.dx == 0 && request.action.dy == -20);
    CHECK(parse(send_line("scroll 5 5 20 0")) && request.action.dx == 20);
    CHECK(!parse(send_line("scroll 5 5 0 0")) && !parse(send_line("scroll 5 5 21 0")) &&
          !parse(send_line("scroll 5 5 -0 1")) && !parse(send_line("scroll 5 5 - 1")) &&
          !parse(send_line("scroll 5 5 +1 1")) && !parse(send_line("scroll 5 5 --1 1")));
    CHECK(parse(send_line("drag 0 0 1919 1079")) && request.action.kind == ACT_DRAG && request.action.x2 == 1919);
    CHECK(!parse(send_line("drag 0 0 1920 1079")));

    CHECK(parse(send_line("key 17+16+65")) && request.action.kind == ACT_KEY && request.action.key_count == 3 &&
          request.action.keys[0] == 17 && request.action.keys[2] == 65);
    CHECK(parse(send_line("key 91")) && parse(send_line("key 17+16")) && parse(send_line("key 254")));
    CHECK(!parse(send_line("key 65+17"))); // a modifier after the key
    CHECK(!parse(send_line("key 17+17")) && !parse(send_line("key 1")) && !parse(send_line("key 7")) &&
          !parse(send_line("key 231")) && !parse(send_line("key 255")) && !parse(send_line("key 0")) &&
          !parse(send_line("key 17+")) && !parse(send_line("key +65")) && !parse(send_line("key 17++65")));
    CHECK(parse(send_line("key 16+17+18+91+65")) && !parse(send_line("key 16+17+18+91+92+65")));

    hex_line("Caf\xc3\xa9 \xf0\x9f\x99\x82\n\t");
    CHECK(parse(line) && request.action.kind == ACT_TEXT && request.action.point_count == 8 &&
          request.action.points[3] == 0xE9 && request.action.points[5] == 0x1F642 &&
          request.action.points[6] == '\n' && request.action.points[7] == '\t');
    // Malformed UTF-8, surrogates, past U+10FFFF, control characters and odd hex are all refused.
    const char *bad_text[] = {"\xc3", "\xc0\xaf", "\xe0\x80\xaf", "\xf0\x80\x80\xaf", "\xed\xa0\x80",
                              "\xf4\x90\x80\x80", "\xff", "a\x01", "\x7f", "\xc2\x85", "\x80", "\xc3\x28"};
    for (size_t i = 0; i < sizeof bad_text / sizeof *bad_text; i++) {
        hex_line(bad_text[i]);
        CHECK(!parse(line));
    }
    // A sequence cut short at the end is refused without reading past it.
    const char *cut[] = {"\xc3", "\xe2\x82", "\xf0\x9f\x99"};
    for (size_t i = 0; i < sizeof cut / sizeof *cut; i++) {
        size_t length = strlen(cut[i]);
        uint8_t *bytes = malloc(length);
        if (!bytes) abort();
        memcpy(bytes, cut[i], length);
        uint32_t points[4], count = 0;
        CHECK(!rule_utf8(bytes, length, points, &count));
        free(bytes);
    }
    CHECK(!parse(send_line("text 414")) && !parse(send_line("text 4")) && !parse(send_line("text 4G")) && !parse(send_line("text 4A")) &&
          !parse(send_line("text")) && !parse(send_line("text 00")));
    {
        char text[TEXT_MAX_POINTS + 2];
        memset(text, 'x', TEXT_MAX_POINTS);
        text[TEXT_MAX_POINTS] = '\0';
        hex_line(text);
        CHECK(parse(line) && request.action.point_count == TEXT_MAX_POINTS);
        text[TEXT_MAX_POINTS] = 'x';
        text[TEXT_MAX_POINTS + 1] = '\0';
        hex_line(text);
        CHECK(!parse(line));
    }
    char longest[LINE_MAX_BYTES + 2];
    memset(longest, 'a', sizeof longest);
    CHECK(!parse_request(longest, LINE_MAX_BYTES + 1, &request));

    // The header: a deadline within a minute, a real display, and a known action.
    CHECK(!parse(send_line("hover 1 1")) && !parse(send_line("move 1 1 1")));
    snprintf(line, sizeof line, "send %s 7 60001 3 1920 1080 144 move 1 1", TOKEN);
    CHECK(!parse(line));
    snprintf(line, sizeof line, "send %s 7 0 3 1920 1080 144 move 1 1", TOKEN);
    CHECK(!parse(line));
    snprintf(line, sizeof line, "send %s 7 1 3 0 1080 144 move 0 0", TOKEN);
    CHECK(!parse(line));
    snprintf(line, sizeof line, "send %s 7 1 3 32768 1080 144 move 0 0", TOKEN);
    CHECK(!parse(line));
    snprintf(line, sizeof line, "send %s 7 1 3 1920 1080 0 move 0 0", TOKEN);
    CHECK(!parse(line));
    snprintf(line, sizeof line, "send %s 7 1 3 1 1 1537 move 0 0", TOKEN);
    CHECK(!parse(line));
    snprintf(line, sizeof line, "send %s 7 1 4294967295 1 1 96 move 0 0", TOKEN);
    CHECK(parse(line) && request.display.epoch == 4294967295u);
    snprintf(line, sizeof line, "send %s 7 1 4294967296 1 1 96 move 0 0", TOKEN);
    CHECK(!parse(line));
}

static void landings(void) {
    const uint32_t own[] = {40, 41};
    WindowOwner other = {12, INTEGRITY_READ, 0x2000}, high = {13, INTEGRITY_READ, 0x3000};
    WindowOwner low = {14, INTEGRITY_READ, 0x1000}, ours = {41, INTEGRITY_READ, 0x2000};
    WindowOwner denied = {15, INTEGRITY_DENIED, 0}, unread = {16, INTEGRITY_UNREAD, 0}, nobody = {0, INTEGRITY_UNREAD, 0};
    WindowOwner list[3];
#define LAND(a, b, c) (list[0] = (a), list[1] = (b), list[2] = (c), land_of(list, 3, own, 2, 1, 0x2000))
    CHECK(LAND(other, other, other) == LAND_CLEAR);
    CHECK(LAND(low, other, other) == LAND_CLEAR);
    CHECK(LAND(other, ours, other) == LAND_CLAWTRATE); // a child in Clawtrate's window
    CHECK(LAND(other, other, ours) == LAND_CLAWTRATE); // a dialog Clawtrate owns
    CHECK(LAND(high, ours, unread) == LAND_CLAWTRATE);
    CHECK(LAND(other, high, other) == LAND_ELEVATED);
    CHECK(LAND(other, other, denied) == LAND_ELEVATED);
    CHECK(LAND(unread, high, other) == LAND_ELEVATED);
    CHECK(LAND(other, unread, other) == LAND_UNKNOWN);
    CHECK(LAND(nobody, other, other) == LAND_UNKNOWN);
    CHECK(land_of(list, 0, own, 2, 1, 0x2000) == LAND_UNKNOWN);         // no window there
    CHECK(land_of(&other, 1, own, 0, 1, 0x2000) == LAND_UNKNOWN);       // Clawtrate never named
    CHECK(land_of(&other, 1, own, 2, 0, 0) == LAND_UNKNOWN);            // its own level unread
    CHECK(land_of(&ours, 1, own, 2, 0, 0) == LAND_CLAWTRATE);
#undef LAND

    Action key = {0};
    key.kind = ACT_KEY;
    key.key_count = 2, key.keys[0] = 0x12, key.keys[1] = 0x09;
    CHECK(may_land(LAND_CLAWTRATE, &key) && may_land(LAND_CLEAR, &key));
    CHECK(!may_land(LAND_ELEVATED, &key) && !may_land(LAND_UNKNOWN, &key));
    key.key_count = 1, key.keys[0] = 0x5B;
    CHECK(may_land(LAND_CLAWTRATE, &key));
    key.keys[0] = 0x5C;
    CHECK(!may_land(LAND_CLAWTRATE, &key));
    key.key_count = 2, key.keys[0] = 0x11, key.keys[1] = 0x09;
    CHECK(!may_land(LAND_CLAWTRATE, &key));
    key.key_count = 3, key.keys[0] = 0x12, key.keys[1] = 0x09, key.keys[2] = 0x0D;
    CHECK(!may_land(LAND_CLAWTRATE, &key));
    Action click = {0};
    click.kind = ACT_CLICK;
    CHECK(may_land(LAND_CLEAR, &click) && !may_land(LAND_CLAWTRATE, &click));
}

static GateFacts open_facts(void) {
    GateFacts f;
    memset(&f, 0, sizeof f);
    f.armed_generation = request.generation;
    f.armed_token = TOKEN;
    f.now_ms = 1000;
    f.deadline_ms = 1001;
    f.dpi_aware = f.own_desktop = f.console = f.active = f.unlocked = f.input_desktop = f.hooks = FACT_YES;
    f.keys_sent = f.keys_seen = 7;
    f.mouse_sent = f.mouse_seen = 3;
    f.last_input_read = FACT_YES;
    f.hooks_tick = 0xFFFFFFF0u; // a minute before GetTickCount wraps
    f.last_input_tick = 0xFFFFFFF0u;
    f.display_read = FACT_YES;
    f.display = request.display;
    f.landing = LAND_CLEAR;
    return f;
}

/** Each fact on its own, set to each value that must refuse, refuses with its own reason. */
static void gates(void) {
    CHECK(parse(send_line("click 5 5 left 1")));
    GateFacts f = open_facts();
    CHECK(gate(&request, &f) == GATE_OPEN);
    CHECK(strcmp(check_word(&f), "ready") == 0);
    const Fact refusing[] = {FACT_NO, FACT_UNREAD, (Fact)2};
#define FAULT(change, reason)                  \
    {                                          \
        f = open_facts();                      \
        change;                                \
        CHECK(gate(&request, &f) == (reason)); \
    }
    FAULT(f.stopping = 1, GATE_CANCELLED);
    FAULT(f.armed_generation = 0, GATE_CANCELLED);
    FAULT(f.armed_generation = 8, GATE_TOKEN);
    FAULT(f.armed_generation = 6, GATE_TOKEN);
    FAULT(f.armed_token = "0123456789abcdef0123456789abcdee", GATE_TOKEN);
    FAULT(f.armed_token = "0123456789abcdef0123456789abcdef0", GATE_TOKEN);
    FAULT(f.armed_token = NULL, GATE_TOKEN);
    FAULT(f.now_ms = 1001, GATE_DEADLINE);
    FAULT(f.now_ms = 5000, GATE_DEADLINE);
    for (size_t i = 0; i < 3; i++) {
        Fact v = refusing[i];
        FAULT(f.own_desktop = v, GATE_SERVICE);
        FAULT(f.console = v, GATE_SESSION);
        FAULT(f.active = v, GATE_SESSION);
        FAULT(f.unlocked = v, GATE_LOCKED);
        FAULT(f.input_desktop = v, GATE_DIALOG);
        FAULT(f.dpi_aware = v, GATE_DISPLAY);
        FAULT(f.display_read = v, GATE_DISPLAY);
        FAULT(f.hooks = v, GATE_HOOK);
    }
    FAULT(f.session_changes = 1, GATE_SESSION);
    FAULT(f.display.epoch = 4, GATE_DISPLAY);
    FAULT(f.display.width = 1919, GATE_DISPLAY);
    FAULT(f.display.height = 1081, GATE_DISPLAY);
    FAULT(f.display.dpi = 96, GATE_DISPLAY);
    // Each hook must have seen all of its own kind the helper sent: one hook can't stand in for both.
    FAULT(f.keys_seen = 6, GATE_HOOK);
    FAULT(f.mouse_seen = 2, GATE_HOOK);
    FAULT((f.keys_seen = 9, f.mouse_seen = 2), GATE_HOOK);
    FAULT((f.keys_sent = 0, f.keys_seen = 3), GATE_OPEN);
    // Input Windows recorded after the hooks' last call means a hook is gone, across the wrap too.
    FAULT(f.last_input_read = FACT_UNREAD, GATE_HOOK);
    FAULT(f.last_input_tick = 0xFFFFFFF0u + HOOK_SLACK_MS + 1, GATE_HOOK);
    FAULT(f.last_input_tick = 0xFFFFFFF0u + 400, GATE_HOOK);
    FAULT(f.last_input_tick = 0xFFFFFFF0u + HOOK_SLACK_MS, GATE_OPEN);
    FAULT(f.last_input_tick = 5, GATE_OPEN);
    FAULT(f.person = 1, GATE_PERSON);
    FAULT(f.landing = LAND_CLAWTRATE, GATE_CLAWTRATE);
    FAULT(f.landing = LAND_ELEVATED, GATE_ELEVATED);
    FAULT(f.landing = LAND_UNKNOWN, GATE_UNKNOWN);
    FAULT(f.landing = (Landing)9, GATE_UNKNOWN);
    // The escapes pass where Clawtrate is in front, and nowhere else that refuses.
    CHECK(parse(send_line("key 18+9")));
    FAULT(f.landing = LAND_CLAWTRATE, GATE_OPEN);
    FAULT(f.landing = LAND_ELEVATED, GATE_ELEVATED);
    FAULT((f.landing = LAND_CLAWTRATE, f.person = 2), GATE_PERSON);
#undef FAULT

    // What check answers, from the same facts.
    f = open_facts();
    f.own_desktop = FACT_UNREAD;
    CHECK(strcmp(check_word(&f), "service") == 0);
    f = open_facts();
    f.unlocked = FACT_NO;
    CHECK(strcmp(check_word(&f), "locked") == 0);
    f = open_facts();
    f.active = FACT_UNREAD;
    CHECK(strcmp(check_word(&f), "locked") == 0);
    f = open_facts();
    f.input_desktop = FACT_UNREAD;
    CHECK(strcmp(check_word(&f), "dialog") == 0);
    f = open_facts();
    f.display.width = 0;
    CHECK(strcmp(check_word(&f), "display") == 0);
    f = open_facts();
    f.hooks = FACT_NO;
    CHECK(strcmp(check_word(&f), "unknown") == 0);
    f = open_facts();
    f.last_input_tick += 1000;
    CHECK(strcmp(check_word(&f), "unknown") == 0);

    // Only the tag makes an event the helper's own. Without a tag nothing is.
    CHECK(own_event(0x1234, 0x1234) && !own_event(0x1235, 0x1234) && !own_event(0, 0) && !own_event(0, 0x1234));
    for (int r = GATE_OPEN; r <= GATE_FAILED; r++) CHECK(strcmp(reason_word((Reason)r), "unknown") != 0 || r == GATE_UNKNOWN);
    CHECK(strcmp(reason_word((Reason)99), "unknown") == 0);
}

static void pieces(void) {
    uint32_t points[40];
    for (int i = 0; i < 40; i++) points[i] = 'a';
    points[20] = '\n', points[21] = '\r', points[22] = 0x1F642;
    CHECK(piece_end(points, 40, 0) == 16);
    CHECK(piece_end(points, 40, 16) == 20); // stops before the line break
    CHECK(piece_end(points, 40, 20) == 21 && piece_end(points, 40, 21) == 22);
    CHECK(piece_end(points, 40, 22) == 38 && piece_end(points, 40, 38) == 40 && piece_end(points, 40, 40) == 40);
    CHECK(utf16_units(points + 22, 16) == 17 && utf16_units(points, 0) == 0);

    Event events[PLAN_MAX];
    uint32_t text[] = {'A', 0xE9, 0x1F642, '\n', '\t'};
    size_t n = plan_piece(text, 5, events);
    CHECK(n == 12);
    CHECK(events[0].kind == EV_CHAR_DOWN && events[0].value == 'A' && events[1].kind == EV_CHAR_UP);
    CHECK(events[4].kind == EV_CHAR_DOWN && events[4].value == 0xD83D && events[5].value == 0xD83D &&
          events[6].value == 0xDE42 && events[7].kind == EV_CHAR_UP);
    CHECK(events[8].kind == EV_KEY_DOWN && events[8].value == 0x0D && events[9].kind == EV_KEY_UP);
    CHECK(events[10].value == 0x09 && events[11].kind == EV_KEY_UP);
    uint32_t widest[PIECE_POINTS];
    for (int i = 0; i < PIECE_POINTS; i++) widest[i] = 0x10FFFF;
    CHECK(plan_piece(widest, PIECE_POINTS, events) == PIECE_EVENTS_MAX);
}

static void events(void) {
    // Every pixel of every width up to 4096, and some wider, comes back to itself.
    for (uint32_t size = 1; size <= 4096; size++)
        for (uint32_t pixel = 0; pixel < size; pixel++) {
            uint32_t value = to_absolute(pixel, size);
            if (value > 65535 || (uint64_t)value * size / 65536 != pixel) {
                fprintf(stderr, "to_absolute(%u, %u) is %u\n", pixel, size, value);
                failures++;
                return;
            }
        }
    const uint32_t wide[] = {5120, 7680, 15360, 32767};
    for (size_t i = 0; i < 4; i++)
        for (uint32_t pixel = 0; pixel < wide[i]; pixel++)
            CHECK(to_absolute(pixel, wide[i]) <= 65535 && (uint64_t)to_absolute(pixel, wide[i]) * wide[i] / 65536 == pixel);
    CHECK(to_absolute(0, 0) == 0);

    Event plan[PLAN_MAX];
    Held held;
    Event release[260];
    const char *actions[] = {"key 17+16+65", "key 91", "click 100 200 left 2", "click 1 2 right 3",
                             "scroll 9 9 -3 2", "drag 10 10 1900 1000", "drag 1900 1000 0 0"};
    for (size_t a = 0; a < sizeof actions / sizeof *actions; a++) {
        CHECK(parse(send_line(actions[a])));
        size_t n = request.action.kind == ACT_KEY ? plan_key(&request.action, plan)
                                                  : plan_mouse(&request.action, &request.display, plan);
        CHECK(n > 0 && n <= PLAN_MAX);
        // Whole, nothing is left down. Cut short anywhere, the release lets go of what is.
        for (size_t inserted = 0; inserted <= n; inserted++) {
            size_t down = 0;
            for (size_t i = 0; i < inserted; i++) {
                if (plan[i].kind == EV_KEY_DOWN || plan[i].kind == EV_BUTTON_DOWN) down++;
                if (plan[i].kind == EV_KEY_UP || plan[i].kind == EV_BUTTON_UP) down--;
            }
            memset(&held, 0, sizeof held);
            held_apply(&held, plan, inserted);
            size_t r = plan_release(&held, release);
            CHECK(r == down && (inserted < n || r == 0));
            held_apply(&held, release, r);
            CHECK(plan_release(&held, release) == 0);
        }
    }
    CHECK(parse(send_line("key 17+16+65")));
    size_t n = plan_key(&request.action, plan);
    CHECK(n == 6 && plan[0].value == 17 && plan[2].value == 65 && plan[3].value == 65 && plan[5].value == 17 &&
          plan[3].kind == EV_KEY_UP);
    memset(&held, 0, sizeof held);
    held_apply(&held, plan, 2);
    CHECK(plan_release(&held, release) == 2 && release[0].value == 16 && release[1].value == 17);

    CHECK(parse(send_line("click 960 540 left 2")));
    n = plan_mouse(&request.action, &request.display, plan);
    CHECK(n == 4 && plan[0].kind == EV_BUTTON_DOWN && plan[3].kind == EV_BUTTON_UP && plan[0].value == BUTTON_LEFT &&
          plan[0].ax == to_absolute(960, 1920) && plan[0].ay == to_absolute(540, 1080));
    CHECK(parse(send_line("scroll 1 1 -2 3")));
    n = plan_mouse(&request.action, &request.display, plan);
    CHECK(n == 2 && plan[0].kind == EV_WHEEL && plan[0].amount == 360 && plan[1].kind == EV_HWHEEL &&
          plan[1].amount == -240);
    CHECK(parse(send_line("drag 0 0 1919 1079")));
    n = plan_mouse(&request.action, &request.display, plan);
    CHECK(n == DRAG_STEPS + 2 && plan[0].kind == EV_BUTTON_DOWN && plan[n - 1].kind == EV_BUTTON_UP &&
          plan[n - 2].ax == to_absolute(1919, 1920) && plan[n - 1].ay == to_absolute(1079, 1080));
    Event move = plan_move(1919, 0, &request.display);
    CHECK(move.kind == EV_MOVE && move.ax == to_absolute(1919, 1920) && move.ay == 0);
    CHECK(rule_is_extended(0x25) && rule_is_extended(0x5B) && !rule_is_extended(0x41) && !rule_is_extended(0x0D));
}

/* ---------- The whole send, against made-up Windows calls ---------- */

/** Records each call as one letter: W wait, R read, L land, K lock, F refresh, I inject,
 * X release, U unlock, C cursor. */
typedef struct {
    char log[512];
    size_t at;
    GateFacts facts;
    Landing landing[2];
    int lands;
    int injects;
    size_t events;
    size_t take;          // events each inject takes; 0 means all
    int cancel_after;     // clear the arm after this many injects
    int cancel_on_refresh;
    int person_on_refresh;
    uint32_t cursor_x, cursor_y;
    int cursor_read;
    Held held;
} Fake;

static void note(Fake *fake, char c) {
    if (fake->at < sizeof fake->log - 1) fake->log[fake->at++] = c;
    fake->log[fake->at] = '\0';
}
static void fake_wait(void *c) { note(c, 'W'); }
static void fake_read(void *c, GateFacts *f, uint64_t deadline) {
    Fake *fake = c;
    note(fake, 'R');
    *f = fake->facts;
    f->deadline_ms = deadline;
}
static Landing fake_land(void *c, int keyboard, uint32_t x, uint32_t y) {
    Fake *fake = c;
    (void)keyboard, (void)x, (void)y;
    note(fake, 'L');
    return fake->landing[fake->lands++ % 2];
}
static void fake_lock(void *c) { note(c, 'K'); }
static void fake_refresh(void *c, GateFacts *f) {
    Fake *fake = c;
    note(fake, 'F');
    if (fake->cancel_on_refresh) fake->facts.armed_generation = 0;
    if (fake->person_on_refresh) fake->facts.person = 1;
    f->armed_generation = fake->facts.armed_generation;
    f->person = fake->facts.person;
}
static size_t fake_inject(void *c, const Event *events, size_t count) {
    Fake *fake = c;
    note(fake, 'I');
    size_t done = fake->take && fake->take < count ? fake->take : count;
    held_apply(&fake->held, events, done);
    fake->events += done;
    if (++fake->injects == fake->cancel_after) fake->facts.armed_generation = 0;
    return done;
}
static void fake_release(void *c) {
    Fake *fake = c;
    Event events[260];
    note(fake, 'X');
    held_apply(&fake->held, events, plan_release(&fake->held, events));
}
static void fake_unlock(void *c) { note(c, 'U'); }
static int fake_cursor(void *c, uint32_t *x, uint32_t *y) {
    Fake *fake = c;
    note(fake, 'C');
    *x = fake->cursor_x, *y = fake->cursor_y;
    return fake->cursor_read;
}

static Fake fake;
static Ops fake_ops = {&fake, fake_wait, fake_read, fake_land, fake_lock, fake_refresh,
                       fake_inject, fake_release, fake_unlock, fake_cursor};

static Outcome send_with(const char *action) {
    CHECK(parse(send_line(action)));
    memset(&fake, 0, sizeof fake);
    fake.facts = open_facts();
    fake.facts.now_ms = 1000;
    fake.landing[0] = fake.landing[1] = LAND_CLEAR;
    fake.cursor_x = request.action.x, fake.cursor_y = request.action.y, fake.cursor_read = 1;
    return run_send(&request, 2000, &fake_ops);
}

static Outcome again(void) {
    fake.at = 0, fake.log[0] = '\0', fake.lands = 0, fake.injects = 0, fake.events = 0;
    return run_send(&request, 2000, &fake_ops);
}

static int held_any(const Held *held) {
    Event events[260];
    return plan_release(held, events) != 0;
}

static void flows(void) {
    // The hooks first, then every fact and the landing, then the fast facts inside the lock, then the call.
    Outcome out = send_with("key 17+65");
    CHECK(out.reason == GATE_OPEN && out.any && !out.unsure && strcmp(fake.log, "WRLKFIU") == 0 && fake.events == 4);
    CHECK(!held_any(&fake.held));

    // Text goes in pieces, each checked in full again, and counts what went in.
    out = send_with("text 6162636465666768696a6b6c6d6e6f707172737475767778797a");
    CHECK(out.reason == GATE_OPEN && out.units == 26 && strcmp(fake.log, "WRLKFIUWRLKFIU") == 0);
    hex_line("ab\r\ncd");
    CHECK(parse(line));
    out = again();
    CHECK(out.reason == GATE_OPEN && out.units == 6 && fake.injects == 4);

    // A cancel after the first piece stops the text before the second: one piece went in.
    CHECK(parse(send_line("text 6162636465666768696a6b6c6d6e6f707172737475767778797a")));
    fake.facts = open_facts();
    fake.cancel_after = 1;
    out = again();
    CHECK(out.reason == GATE_CANCELLED && out.any && out.units == 16 && !out.unsure && fake.injects == 1 &&
          strcmp(fake.log, "WRLKFIUWRL") == 0);

    // A cancel or a person between the check and the lock is caught inside the lock: nothing goes in.
    send_with("key 65");
    fake.facts = open_facts();
    fake.cancel_on_refresh = 1;
    out = again();
    CHECK(out.reason == GATE_CANCELLED && !out.any && fake.injects == 0 && strcmp(fake.log, "WRLKFXU") == 0);
    fake.facts = open_facts();
    fake.cancel_on_refresh = 0;
    fake.person_on_refresh = 1;
    out = again();
    CHECK(out.reason == GATE_PERSON && !out.any && fake.injects == 0);

    // A chord Windows takes only part of is let go of at once, and the send stops there.
    send_with("key 17+16+65");
    fake.take = 2;
    fake.facts = open_facts();
    memset(&fake.held, 0, sizeof fake.held);
    out = again();
    CHECK(out.reason == GATE_FAILED && out.any && out.unsure && strcmp(fake.log, "WRLKFIXU") == 0 &&
          !held_any(&fake.held));
    CHECK(parse(send_line("text 6162636465666768696a6b6c6d6e6f707172737475767778797a")));
    fake.facts = open_facts();
    out = again();
    CHECK(out.reason == GATE_FAILED && out.units == 0 && out.unsure && fake.injects == 1);

    // A click moves first, and presses only where the pointer really is.
    out = send_with("click 300 200 left 2");
    CHECK(out.reason == GATE_OPEN && strcmp(fake.log, "WRLKFIUCWRLKFIU") == 0 && fake.events == 5 &&
          !held_any(&fake.held));
    fake.cursor_x = 301;
    out = again();
    CHECK(out.reason == GATE_FAILED && out.any && fake.injects == 1 && strcmp(fake.log, "WRLKFIUC") == 0);
    fake.cursor_x = 300, fake.cursor_read = 0;
    out = again();
    CHECK(out.reason == GATE_FAILED && fake.injects == 1);
    out = send_with("move 300 200");
    CHECK(out.reason == GATE_OPEN && strcmp(fake.log, "WRLKFIU") == 0);
    out = send_with("scroll 300 200 0 -2");
    CHECK(out.reason == GATE_OPEN && fake.events == 2);

    // A drag needs both ends clear. Where the start isn't, the end isn't even looked at.
    out = send_with("drag 10 10 900 900");
    CHECK(out.reason == GATE_OPEN && strcmp(fake.log, "WRLLKFIUCWRLLKFIU") == 0 && fake.events == 1 + DRAG_STEPS + 2);
    fake.landing[1] = LAND_CLAWTRATE;
    out = again();
    CHECK(out.reason == GATE_CLAWTRATE && !out.any && strcmp(fake.log, "WRLL") == 0);
    fake.landing[0] = LAND_ELEVATED, fake.landing[1] = LAND_CLEAR;
    out = again();
    CHECK(out.reason == GATE_ELEVATED && strcmp(fake.log, "WRL") == 0);

    // Past the deadline, or with a hook gone, nothing is locked or sent.
    send_with("key 65");
    fake.facts.now_ms = 2000;
    out = again();
    CHECK(out.reason == GATE_DEADLINE && !out.any && strcmp(fake.log, "WRL") == 0);
    fake.facts = open_facts();
    fake.facts.mouse_seen = 0;
    out = again();
    CHECK(out.reason == GATE_HOOK && !out.any && fake.injects == 0);
    // Keys land where the keyboard is: Alt+Tab leaves Clawtrate, Enter doesn't go into it.
    send_with("key 18+9");
    fake.landing[0] = LAND_CLAWTRATE;
    CHECK(again().reason == GATE_OPEN);
    send_with("key 13");
    fake.landing[0] = LAND_CLAWTRATE;
    CHECK(again().reason == GATE_CLAWTRATE && fake.injects == 0);

    // A stop that can't wait for a call lets go of everything that call could have pressed.
    CHECK(parse(send_line("key 17+16+65")));
    Event plan[PLAN_MAX];
    Held maybe;
    memset(&maybe, 0, sizeof maybe);
    held_downs(&maybe, plan, plan_key(&request.action, plan));
    Event release[260];
    CHECK(plan_release(&maybe, release) == 3);
    CHECK(rule_is_keyboard(&plan[0]) && !rule_is_keyboard(&(Event){EV_MOVE, 0, 0, 0, 0}));
    CHECK(parse(send_line("click 5 5 right 2")));
    memset(&maybe, 0, sizeof maybe);
    held_downs(&maybe, plan, plan_mouse(&request.action, &request.display, plan));
    CHECK(plan_release(&maybe, release) == 1 && release[0].kind == EV_BUTTON_UP && release[0].value == BUTTON_RIGHT);
}

int main(void) {
    requests();
    sends();
    landings();
    gates();
    pieces();
    events();
    flows();
    if (failures) fprintf(stderr, "%d failed\n", failures);
    return failures != 0;
}
