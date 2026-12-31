// A stand-in for the signed helper. It answers with the shipped rule, from a made-up screen in the
// file beside it: the front app, the app with the keyboard, a fault, then each window front to back.
#include "../../packaging/mac/own-window-rule.h"
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static ScreenWindow windows[32];
static size_t count;
static uint32_t target;
static int front, focus;
static char fault[16];

static void look(const char *program, double x, double y) {
    char path[PATH_MAX];
    snprintf(path, sizeof(path), "%.*s/screen", (int)(strrchr(program, '/') - program), program);
    FILE *file = fopen(path, "r");
    if (!file || fscanf(file, "%d %d %15s", &front, &focus, fault) != 3) exit(1);
    count = target = 0;
    unsigned id;
    int owner, layer, through;
    double left, top, width, height;
    while (fscanf(file, "%u %d %d %lf %lf %lf %lf %d", &id, &owner, &layer, &left, &top, &width, &height, &through) == 8) {
        windows[count++] = (ScreenWindow){id, owner, layer, left, top, width, height};
        // macOS gives a press to the first window that doesn't let it through.
        if (!target && !through && holds(&windows[count - 1], x, y)) target = id;
    }
    fclose(file);
}

static int closed(const char *program) {
    char path[PATH_MAX];
    snprintf(path, sizeof(path), "%.*s/closed", (int)(strrchr(program, '/') - program), program);
    return access(path, F_OK) == 0;
}

/**
 * What the file `prompt` says of a dialog for the person, or the answer without one. Of several words
 * each question takes one, and the last one stays.
 */
static const char *waiting(const char *program, const char *without) {
    static char path[PATH_MAX], said[16], rest[256];
    snprintf(path, sizeof(path), "%.*s/prompt", (int)(strrchr(program, '/') - program), program);
    FILE *file = fopen(path, "r");
    if (!file) return without;
    said[0] = rest[0] = 0;
    if (fscanf(file, "%15s %255[^\n]", said, rest) < 1) said[0] = 0;
    fclose(file);
    if (rest[0] && (file = fopen(path, "w"))) {
        fputs(rest, file);
        fclose(file);
    }
    if (!strcmp(said, "silent")) pause();
    return said;
}

int main(int argc, char *argv[]) {
    if (argc == 1) return puts("ready") < 0;
    int command;
    while ((command = getchar()) != EOF) {
        double x = -1, y = -1;
        if (command == 'p' && scanf("%lf %lf%*c", &x, &y) != 2) return 1;
        if (command == 'u') puts("0 0 0 0 0 60.000");
        // The same windows until the driver's stand-in closes the one in front: the file `closed`.
        else if (command == 'w') {
            int points;
            if (scanf("%d", &points) != 1) return 1;
            for (int i = 0; i < points; i++)
                if (scanf("%lf %lf", &x, &y) != 2) return 1;
            getchar();
            int id = closed(argv[0]) ? 2 : 1;
            printf("501 1 1 0;%s2 0 0 9999 9999 1|", id == 1 ? "1 0 0 9999 9999 1;" : "");
            for (int i = 0; i < points; i++) printf(i ? " %d" : "%d", id);
            puts("|0 0 0 0 0 0 60.000 0");
        }
        // The app's own way in has no `--paired` before its role.
        else if (command == 'i') puts(waiting(argv[0], argc == 2 ? "clear" : "ready"));
        else if (command != 'p' && command != 'k') puts("ready");
        else {
            look(argv[0], x, y);
            if (!strcmp(fault, "exit")) return 1;
            if (!strcmp(fault, "silent")) pause();
            if (!strcmp(fault, "blank")) puts("");
            else if (!strcmp(fault, "odd")) puts("ready");
            else puts((command == 'p' ? mayPress(windows, count, x, y, target, front) : mayType(windows, count, focus))
                ? "clear" : "clawtrate");
        }
        fflush(stdout);
    }
    return 0;
}
