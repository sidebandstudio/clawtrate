// The hosted proof's stand-in for the app (computer.yml): signed ad hoc with the app's identifier,
// it starts the helper named first as its own child, the way the app does, and waits for it. The
// helper's proof build serves a parent with that identifier; the shipping build serves none of
// these, since it has no team. Only ever built by computer.yml, on a hosted runner.
//
//   launcher <helper> [args...]
#include <spawn.h>
#include <sys/wait.h>

extern char **environ;

int main(int argc, char **argv) {
  if (argc < 2) return 64;
  pid_t pid;
  if (posix_spawn(&pid, argv[1], NULL, NULL, argv + 1, environ) != 0) return 70;
  int status;
  while (waitpid(pid, &status, 0) < 0) {
  }
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
