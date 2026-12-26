// The Windows computer helper (#2880). It reads one request per line on standard input and answers
// one line on standard output: whether the desktop can be used, whether a person is using it, where
// input would land, and it sends keys and clicks. Every decision is in computer-helper-rules.h,
// which tests run on any system: this file only reads facts from Windows and calls SendInput.
// It answers with words and numbers only, never a window title, typed text, a path or a user name.
//
// Threads: the main thread runs one request at a time. A reader thread reads standard input, so a
// cancel takes effect while a send is under way. A watch thread holds the low-level hooks that
// count input without the helper's own tag as the person's, a hidden window that hears session and
// display changes, and a timer that ends the helper if a send outlives its deadline. It assumes
// nothing about the process that started it.
//
// Not packaged, and nothing starts it yet.
#define WIN32_LEAN_AND_MEAN
#define _CRT_RAND_S
#include <windows.h>
#include <shellscalingapi.h>
#include <stdlib.h>
#include <wtsapi32.h>

#include "computer-helper-rules.h"

enum { EXIT_END = 0, EXIT_PARSE = 2, EXIT_UNEXPECTED = 3, EXIT_DEADLINE = 4, EXIT_START = 5, EXIT_OUTPUT = 6 };
enum { STOP_WAIT_MS = 2000, OVERDUE_MS = 1000 };

static ULONG_PTR g_tag; // dwExtraInfo on every event the helper sends
static volatile LONG g_keys_sent, g_keys_seen, g_mouse_sent, g_mouse_seen, g_person, g_hooks_tick;
static volatile LONG g_session_changes, g_display_epoch;
static volatile LONG64 g_last_person; // GetTickCount64 of the last event without the tag
static volatile LONG g_hooks;          // 1 while both hooks are in and the watch thread runs
static volatile LONG g_stopping;
static volatile LONG64 g_deadline; // of the send under way, or 0

// The arm, changed only by the reader thread; a session change clears it.
static SRWLOCK g_arm_lock = SRWLOCK_INIT;
static volatile LONG g_armed_generation;
static char g_armed_token[TOKEN_HEX + 1];
static LONG g_armed_changes; // g_session_changes when it was armed
static uint32_t g_last_generation;

static uint32_t g_own[OWN_MAX + 1];
static uint32_t g_own_count;
static uint32_t g_session;
static int g_own_integrity_read;
static uint32_t g_own_integrity;
static Fact g_own_desktop = FACT_UNREAD;

static CRITICAL_SECTION g_input; // held around each SendInput call and the Held it changes
static Held g_held;
static Held g_maybe_held; // g_held, plus every press of the call under way

static SRWLOCK g_out_lock = SRWLOCK_INIT;
static HANDLE g_out;

static Request g_request; // the one outstanding request, handed from the reader
static HANDLE g_request_ready;
static volatile LONG g_busy;
static DWORD g_worker; // the main thread, which runs requests

_Noreturn static void stop(int code);

static LONG peek(volatile LONG *value) { return InterlockedCompareExchange(value, 0, 0); }

static void answer(const char *line) {
    char buffer[192];
    size_t n = 0;
    while (line[n] && n < sizeof buffer - 1) buffer[n] = line[n], n++;
    buffer[n++] = '\n';
    // The request is done once its answer starts: the next may come as soon as it is read.
    if (GetCurrentThreadId() == g_worker) InterlockedExchange(&g_busy, 0);
    AcquireSRWLockExclusive(&g_out_lock);
    DWORD written = 0;
    BOOL ok = WriteFile(g_out, buffer, (DWORD)n, &written, NULL) && written == n;
    ReleaseSRWLockExclusive(&g_out_lock);
    if (!ok) stop(EXIT_OUTPUT);
}

/** One or two words and up to four unsigned numbers, as one answer line. */
static void say(const char *first, const char *second, int count, const uint64_t *numbers) {
    char line[192];
    size_t n = 0;
    while (*first && n < 40) line[n++] = *first++;
    if (second) {
        line[n++] = ' ';
        while (*second && n < 80) line[n++] = *second++;
    }
    for (int i = 0; i < count && i < 4; i++) {
        char digits[21];
        int d = 0;
        uint64_t value = numbers[i];
        do digits[d++] = (char)('0' + value % 10), value /= 10;
        while (value && d < 20);
        line[n++] = ' ';
        while (d) line[n++] = digits[--d];
    }
    line[n] = '\0';
    answer(line);
}

/* ---------- Reading the facts ---------- */

static int object_name_is(HANDLE object, const wchar_t *expected) {
    wchar_t name[64];
    DWORD needed = 0;
    if (!object || !GetUserObjectInformationW(object, UOI_NAME, name, (DWORD)sizeof name, &needed)) return 0;
    name[63] = L'\0';
    return CompareStringOrdinal(name, -1, expected, -1, TRUE) == CSTR_EQUAL;
}

static Fact input_desktop_default(void) {
    HDESK desk = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
    if (!desk) return FACT_UNREAD;
    Fact fact = object_name_is(desk, L"Default") ? FACT_YES : FACT_NO;
    CloseDesktop(desk);
    return fact;
}

static int integrity_of_token(HANDLE token, uint32_t *rid) {
    union {
        TOKEN_MANDATORY_LABEL label;
        BYTE bytes[64];
    } buffer;
    DWORD needed = 0;
    if (!GetTokenInformation(token, TokenIntegrityLevel, &buffer, (DWORD)sizeof buffer, &needed)) return 0;
    PSID sid = buffer.label.Label.Sid;
    if (!IsValidSid(sid) || *GetSidSubAuthorityCount(sid) == 0) return 0;
    *rid = *GetSidSubAuthority(sid, *GetSidSubAuthorityCount(sid) - 1u);
    return 1;
}

static WindowOwner owner_of(HWND window) {
    WindowOwner owner = {0, INTEGRITY_UNREAD, 0};
    DWORD pid = 0;
    if (!window || !GetWindowThreadProcessId(window, &pid) || pid == 0) return owner;
    owner.pid = pid;
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return owner;
    HANDLE token = NULL;
    if (OpenProcessToken(process, TOKEN_QUERY, &token)) {
        if (integrity_of_token(token, &owner.integrity)) owner.read = INTEGRITY_READ;
        CloseHandle(token);
    } else if (GetLastError() == ERROR_ACCESS_DENIED) {
        owner.read = INTEGRITY_DENIED;
    }
    CloseHandle(process);
    return owner;
}

/** The window under a physical point, or in front for keys, with its root and root owner. */
static Landing land(void *context, int keyboard, uint32_t x, uint32_t y) {
    (void)context;
    HWND window;
    if (keyboard) {
        window = GetForegroundWindow();
    } else {
        POINT point;
        point.x = (LONG)x;
        point.y = (LONG)y;
        window = WindowFromPoint(point);
    }
    if (!window) return LAND_UNKNOWN;
    WindowOwner owners[3];
    owners[0] = owner_of(window);
    owners[1] = owner_of(GetAncestor(window, GA_ROOT));
    owners[2] = owner_of(GetAncestor(window, GA_ROOTOWNER));
    return land_of(owners, 3, g_own, g_own_count, g_own_integrity_read, g_own_integrity);
}

static void read_display(GateFacts *f) {
    f->dpi_aware = AreDpiAwarenessContextsEqual(GetThreadDpiAwarenessContext(),
                                                DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
                       ? FACT_YES
                       : FACT_NO;
    // The change count before and after the size, so a change between the reads isn't missed.
    LONG epoch = peek(&g_display_epoch);
    int width = GetSystemMetrics(SM_CXSCREEN), height = GetSystemMetrics(SM_CYSCREEN);
    POINT origin = {0, 0};
    UINT dpi_x = 0, dpi_y = 0;
    HMONITOR primary = MonitorFromPoint(origin, MONITOR_DEFAULTTONULL);
    BOOL dpi = primary && SUCCEEDED(GetDpiForMonitor(primary, MDT_EFFECTIVE_DPI, &dpi_x, &dpi_y));
    f->display_read = FACT_UNREAD;
    if (width <= 0 || height <= 0 || !dpi || epoch != peek(&g_display_epoch)) return;
    f->display_read = FACT_YES;
    f->display.epoch = (uint32_t)epoch;
    f->display.width = (uint32_t)width;
    f->display.height = (uint32_t)height;
    f->display.dpi = dpi_x;
}

static void read_session(GateFacts *f) {
    DWORD console = WTSGetActiveConsoleSessionId();
    f->console = console == 0xFFFFFFFF ? FACT_UNREAD : (console == g_session && g_session != 0) ? FACT_YES : FACT_NO;
    f->active = f->unlocked = FACT_UNREAD;
    LPWSTR buffer = NULL;
    DWORD bytes = 0;
    if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, g_session, WTSSessionInfoEx, &buffer, &bytes)) {
        const WTSINFOEXW *info = (const WTSINFOEXW *)buffer;
        if (bytes >= sizeof *info && info->Level == 1) {
            f->active = info->Data.WTSInfoExLevel1.SessionState == WTSActive ? FACT_YES : FACT_NO;
            LONG flags = info->Data.WTSInfoExLevel1.SessionFlags;
            f->unlocked = flags == WTS_SESSIONSTATE_UNLOCK ? FACT_YES : flags == WTS_SESSIONSTATE_LOCK ? FACT_NO : FACT_UNREAD;
        }
        WTSFreeMemory(buffer);
    }
    f->input_desktop = input_desktop_default();
}

/** The facts that change fastest: the arm, the hooks and the person. Read again inside the lock. */
static void refresh(void *context, GateFacts *f) {
    (void)context;
    AcquireSRWLockShared(&g_arm_lock);
    f->armed_generation = (uint32_t)g_armed_generation;
    f->armed_token = g_armed_token;
    f->session_changes = (uint32_t)(peek(&g_session_changes) - g_armed_changes);
    ReleaseSRWLockShared(&g_arm_lock);
    f->stopping = peek(&g_stopping) != 0;
    f->hooks = peek(&g_hooks) ? FACT_YES : FACT_NO;
    f->keys_sent = (uint32_t)peek(&g_keys_sent);
    f->keys_seen = (uint32_t)peek(&g_keys_seen);
    f->mouse_sent = (uint32_t)peek(&g_mouse_sent);
    f->mouse_seen = (uint32_t)peek(&g_mouse_seen);
    f->hooks_tick = (uint32_t)peek(&g_hooks_tick);
    LASTINPUTINFO last;
    last.cbSize = sizeof last;
    last.dwTime = 0;
    f->last_input_read = GetLastInputInfo(&last) ? FACT_YES : FACT_UNREAD;
    f->last_input_tick = last.dwTime;
    f->person = (uint32_t)peek(&g_person);
}

static void read_facts(void *context, GateFacts *f, uint64_t deadline) {
    *f = (GateFacts){0};
    f->now_ms = GetTickCount64();
    f->deadline_ms = deadline;
    f->own_desktop = g_own_desktop;
    read_session(f);
    read_display(f);
    refresh(context, f);
}

/** Give the hooks a moment to see what was sent. If they don't, the check refuses with `hook`. */
static void wait_hooks(void *context) {
    (void)context;
    for (int i = 0; i < 50 && (peek(&g_keys_seen) < peek(&g_keys_sent) || peek(&g_mouse_seen) < peek(&g_mouse_sent)); i++)
        Sleep(5);
}

static int cursor(void *context, uint32_t *x, uint32_t *y) {
    (void)context;
    POINT at;
    if (!GetCursorPos(&at) || at.x < 0 || at.y < 0) return 0;
    *x = (uint32_t)at.x;
    *y = (uint32_t)at.y;
    return 1;
}

/* ---------- Sending ---------- */

static INPUT to_input(const Event *e) {
    INPUT in = {0};
    static const DWORD down[3] = {MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_MIDDLEDOWN};
    static const DWORD up[3] = {MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_MIDDLEUP};
    if (e->kind == EV_KEY_DOWN || e->kind == EV_KEY_UP) {
        in.type = INPUT_KEYBOARD;
        in.ki.wVk = (WORD)e->value;
        in.ki.wScan = (WORD)MapVirtualKeyW(e->value, MAPVK_VK_TO_VSC);
        in.ki.dwFlags = (rule_is_extended((uint8_t)e->value) ? KEYEVENTF_EXTENDEDKEY : 0) |
                        (e->kind == EV_KEY_UP ? KEYEVENTF_KEYUP : 0);
        in.ki.dwExtraInfo = g_tag;
    } else if (e->kind == EV_CHAR_DOWN || e->kind == EV_CHAR_UP) {
        in.type = INPUT_KEYBOARD;
        in.ki.wScan = (WORD)e->value;
        in.ki.dwFlags = KEYEVENTF_UNICODE | (e->kind == EV_CHAR_UP ? KEYEVENTF_KEYUP : 0);
        in.ki.dwExtraInfo = g_tag;
    } else {
        in.type = INPUT_MOUSE;
        in.mi.dx = (LONG)e->ax;
        in.mi.dy = (LONG)e->ay;
        // A release from plan_release names no place: it lets go where the pointer is.
        in.mi.dwFlags = e->ax || e->ay || e->kind == EV_MOVE ? MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE : 0;
        if (e->kind == EV_BUTTON_DOWN) in.mi.dwFlags |= down[e->value % 3];
        if (e->kind == EV_BUTTON_UP) in.mi.dwFlags |= up[e->value % 3];
        if (e->kind == EV_WHEEL) in.mi.dwFlags |= MOUSEEVENTF_WHEEL;
        if (e->kind == EV_HWHEEL) in.mi.dwFlags |= MOUSEEVENTF_HWHEEL;
        in.mi.mouseData = (DWORD)e->amount;
        in.mi.dwExtraInfo = g_tag;
    }
    return in;
}

/** SendInput, counting what went in for each hook. */
static size_t send_input(const Event *events, size_t count) {
    INPUT inputs[256 + 3];
    if (count == 0 || count > sizeof inputs / sizeof *inputs) return 0;
    for (size_t i = 0; i < count; i++) inputs[i] = to_input(&events[i]);
    UINT done = SendInput((UINT)count, inputs, (int)sizeof(INPUT));
    LONG keys = 0;
    for (UINT i = 0; i < done; i++) keys += rule_is_keyboard(&events[i]);
    InterlockedAdd(&g_keys_sent, keys);
    InterlockedAdd(&g_mouse_sent, (LONG)done - keys);
    return done;
}

/** With g_input held: SendInput, and what is held after it. */
static size_t inject(void *context, const Event *events, size_t count) {
    (void)context;
    held_downs(&g_maybe_held, events, count);
    size_t done = send_input(events, count);
    held_apply(&g_held, events, done);
    g_maybe_held = g_held;
    return done;
}

/** Let go of every key and button in `held`, a few times over if Windows takes only part. */
static void release_from(Held *held) {
    for (int attempt = 0; attempt < 3; attempt++) {
        Event events[256 + 3];
        size_t count = plan_release(held, events);
        if (count == 0) return;
        held_apply(held, events, send_input(events, count));
    }
}

static void release(void *context) {
    (void)context;
    release_from(&g_held);
    g_maybe_held = g_held;
}

static void lock(void *context) {
    (void)context;
    EnterCriticalSection(&g_input);
}

static void unlock(void *context) {
    (void)context;
    LeaveCriticalSection(&g_input);
}

static const Ops OPS = {NULL, wait_hooks, read_facts, land, lock, refresh, inject, release, unlock, cursor};

static void send_action(const Request *r) {
    uint64_t deadline = GetTickCount64() + r->within_ms;
    InterlockedExchange64(&g_deadline, (LONG64)deadline);
    Outcome out = run_send(r, deadline, &OPS);
    InterlockedExchange64(&g_deadline, 0);
    uint64_t numbers[2];
    numbers[0] = out.units;
    numbers[1] = (uint64_t)out.unsure;
    if (out.reason == GATE_OPEN) say("sent", NULL, 1, numbers);
    else if (!out.any) say("refused", reason_word(out.reason), 0, numbers);
    else say("stopped", reason_word(out.reason), 2, numbers);
    if (out.reason == GATE_DEADLINE) stop(EXIT_DEADLINE);
}

/* ---------- Stopping ---------- */

static void disarm(void) {
    AcquireSRWLockExclusive(&g_arm_lock);
    InterlockedExchange(&g_armed_generation, 0);
    ReleaseSRWLockExclusive(&g_arm_lock);
}

/**
 * Clear the arm, let a SendInput call under way finish for up to two seconds, let go of anything
 * held, and exit. A call that doesn't return in time can't hold up the exit: everything it could
 * have pressed is let go.
 */
_Noreturn static void stop(int code) {
    InterlockedExchange(&g_stopping, 1);
    disarm();
    int locked = 0;
    for (int waited = 0; waited < STOP_WAIT_MS && !(locked = TryEnterCriticalSection(&g_input)); waited += 10) Sleep(10);
    Held held = locked ? g_held : g_maybe_held;
    release_from(&held);
    ExitProcess((UINT)code);
}

/* ---------- The watch thread ---------- */

static void hook_event(ULONG_PTR extra, volatile LONG *seen) {
    InterlockedExchange(&g_hooks_tick, (LONG)GetTickCount());
    if (own_event(extra, g_tag)) {
        InterlockedIncrement(seen);
    } else {
        InterlockedIncrement(&g_person);
        InterlockedExchange64(&g_last_person, (LONG64)GetTickCount64());
    }
}

static LRESULT CALLBACK keyboard_hook(int code, WPARAM w, LPARAM l) {
    if (code == HC_ACTION) hook_event(((const KBDLLHOOKSTRUCT *)l)->dwExtraInfo, &g_keys_seen);
    return CallNextHookEx(NULL, code, w, l);
}

static LRESULT CALLBACK mouse_hook(int code, WPARAM w, LPARAM l) {
    if (code == HC_ACTION) hook_event(((const MSLLHOOKSTRUCT *)l)->dwExtraInfo, &g_mouse_seen);
    return CallNextHookEx(NULL, code, w, l);
}

static LRESULT CALLBACK watch_window(HWND window, UINT message, WPARAM w, LPARAM l) {
    if (message == WM_WTSSESSION_CHANGE) {
        // Any change ends the session's input: a lock, a disconnect, another user, a logoff.
        InterlockedIncrement(&g_session_changes);
        disarm();
        return 0;
    }
    if (message == WM_DISPLAYCHANGE || message == WM_DPICHANGED) {
        InterlockedIncrement(&g_display_epoch);
        return 0;
    }
    if (message == WM_TIMER) {
        // A send stuck past its deadline, in a call that never returns, ends the helper anyway.
        LONG64 deadline = InterlockedCompareExchange64(&g_deadline, 0, 0);
        if (deadline && GetTickCount64() > (uint64_t)deadline + OVERDUE_MS) stop(EXIT_DEADLINE);
        return 0;
    }
    return DefWindowProcW(window, message, w, l);
}

static DWORD WINAPI watch(LPVOID ready) {
    HINSTANCE instance = GetModuleHandleW(NULL);
    WNDCLASSEXW cls = {0};
    cls.cbSize = sizeof cls;
    cls.lpfnWndProc = watch_window;
    cls.hInstance = instance;
    cls.lpszClassName = L"ClawtrateComputerHelperWatch";
    HWND window = NULL;
    HHOOK keys = NULL, mouse = NULL;
    if (RegisterClassExW(&cls))
        window = CreateWindowExW(WS_EX_TOOLWINDOW, cls.lpszClassName, L"", WS_POPUP, 0, 0, 0, 0, NULL, NULL, instance, NULL);
    BOOL ok = window && WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) && SetTimer(window, 1, 250, NULL);
    if (ok) {
        keys = SetWindowsHookExW(WH_KEYBOARD_LL, keyboard_hook, instance, 0);
        mouse = SetWindowsHookExW(WH_MOUSE_LL, mouse_hook, instance, 0);
    }
    // Quiet is measured from when the hooks went in, never from nothing.
    InterlockedExchange64(&g_last_person, (LONG64)GetTickCount64());
    InterlockedExchange(&g_hooks_tick, (LONG)GetTickCount());
    InterlockedExchange(&g_hooks, ok && keys && mouse);
    SetEvent((HANDLE)ready);
    if (!peek(&g_hooks)) return 1;
    MSG message;
    while (GetMessageW(&message, NULL, 0, 0) > 0) DispatchMessageW(&message);
    InterlockedExchange(&g_hooks, 0);
    return 0;
}

/* ---------- The reader thread ---------- */

static void handle_arm(const Request *r) {
    if (r->generation <= g_last_generation) stop(EXIT_UNEXPECTED);
    AcquireSRWLockExclusive(&g_arm_lock);
    for (int i = 0; i <= TOKEN_HEX; i++) g_armed_token[i] = r->token[i];
    g_armed_changes = peek(&g_session_changes);
    g_last_generation = r->generation;
    InterlockedExchange(&g_armed_generation, (LONG)r->generation);
    ReleaseSRWLockExclusive(&g_arm_lock);
    answer("armed");
}

static void handle_line(const char *line, size_t length) {
    static Request request;
    if (!parse_request(line, length, &request)) stop(EXIT_PARSE);
    if (request.kind == REQ_CANCEL) {
        // Cleared first, then answered. A send under way stops at its next check.
        disarm();
        answer("cancelled");
        return;
    }
    if (peek(&g_busy)) stop(EXIT_UNEXPECTED); // one request at a time
    if (request.kind == REQ_ARM) {
        handle_arm(&request);
        return;
    }
    g_request = request;
    InterlockedExchange(&g_busy, 1);
    SetEvent(g_request_ready);
}

static DWORD WINAPI reader(LPVOID unused) {
    (void)unused;
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    static char line[LINE_MAX_BYTES + 1];
    size_t length = 0;
    char chunk[512];
    DWORD got = 0;
    while (ReadFile(in, chunk, (DWORD)sizeof chunk, &got, NULL) && got > 0) {
        for (DWORD i = 0; i < got; i++) {
            if (chunk[i] == '\n') {
                handle_line(line, length);
                length = 0;
            } else if (chunk[i] == '\0' || chunk[i] == '\r' || length == LINE_MAX_BYTES) {
                stop(EXIT_PARSE);
            } else {
                line[length++] = chunk[i];
            }
        }
    }
    stop(EXIT_END); // the end of input, or a read that failed
}

/* ---------- Requests ---------- */

static void run(const Request *r) {
    uint64_t numbers[4] = {0};
    if (r->kind == REQ_CHECK) {
        GateFacts f;
        read_facts(NULL, &f, 0);
        const char *word = check_word(&f);
        numbers[0] = f.display.epoch;
        numbers[1] = f.display.width;
        numbers[2] = f.display.height;
        numbers[3] = f.display.dpi;
        say(word, NULL, word[0] == 'r' ? 4 : 0, numbers);
    } else if (r->kind == REQ_USE) {
        GateFacts f = {0};
        refresh(NULL, &f);
        uint64_t now = GetTickCount64(), last = (uint64_t)InterlockedCompareExchange64(&g_last_person, 0, 0);
        numbers[0] = f.person;
        numbers[1] = now > last ? now - last : 0;
        if (hooks_alive(&f)) say("use", NULL, 2, numbers);
        else answer("use unknown");
    } else if (r->kind == REQ_MARK) {
        InterlockedExchange(&g_person, 0);
        answer("marked");
    } else if (r->kind == REQ_LAND) {
        static const char *const words[] = {"clear", "clawtrate", "elevated", "unknown"};
        say("land", words[land(NULL, r->keyboard, r->x, r->y)], 0, numbers);
    } else if (r->kind == REQ_OWN) {
        // The helper's own process is always Clawtrate's.
        for (uint32_t i = 0; i < r->own_count; i++) g_own[i] = r->own[i];
        g_own[r->own_count] = GetCurrentProcessId();
        g_own_count = r->own_count + 1;
        answer("own");
    } else if (r->kind == REQ_SEND) {
        send_action(r);
    }
}

static int start(void) {
    // System32 only, for every library loaded from here on and for the ones linked in
    // (/DEPENDENTLOADFLAG), and no legacy hook or AppInit DLL may load into this process.
    if (!SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) || !SetDllDirectoryW(L"")) return 0;
    PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY extensions = {0};
    extensions.DisableExtensionPoints = 1;
    if (!SetProcessMitigationPolicy(ProcessExtensionPointDisablePolicy, &extensions, sizeof extensions)) return 0;

    g_out = GetStdHandle(STD_OUTPUT_HANDLE);
    if (!g_out || g_out == INVALID_HANDLE_VALUE) return 0;
    unsigned int a, b;
    if (rand_s(&a) || rand_s(&b)) return 0;
    g_tag = ((ULONG_PTR)a << 16 << 16) ^ b;

    DWORD session = 0;
    if (!ProcessIdToSessionId(GetCurrentProcessId(), &session)) return 0;
    g_session = session;
    g_own_desktop = object_name_is(GetProcessWindowStation(), L"WinSta0") &&
                            object_name_is(GetThreadDesktop(GetCurrentThreadId()), L"Default")
                        ? FACT_YES
                        : FACT_NO;
    HANDLE token = NULL;
    if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) {
        g_own_integrity_read = integrity_of_token(token, &g_own_integrity);
        CloseHandle(token);
    }
    // Until the host names Clawtrate's processes, every landing is unknown and refused.
    g_own_count = 0;
    InitializeCriticalSection(&g_input);
    g_request_ready = CreateEventW(NULL, FALSE, FALSE, NULL);
    HANDLE ready = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!g_request_ready || !ready) return 0;
    HANDLE watcher = CreateThread(NULL, 0, watch, ready, 0, NULL);
    if (!watcher || WaitForSingleObject(ready, 5000) != WAIT_OBJECT_0) return 0;
    CloseHandle(watcher);
    HANDLE reading = CreateThread(NULL, 0, reader, NULL, 0, NULL);
    if (!reading) return 0;
    CloseHandle(reading);
    return 1;
}

int main(void) {
    g_worker = GetCurrentThreadId();
    if (!start()) return EXIT_START;
    for (;;) {
        // Every request answers exactly once, and answering ends it (answer()).
        WaitForSingleObject(g_request_ready, INFINITE);
        Request request = g_request;
        run(&request);
    }
}
