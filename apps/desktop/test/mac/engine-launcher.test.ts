// The app's launcher on a Mac (#4124), built as packaging builds it: what it starts is a program of
// its own for macOS, and the launcher's own process becomes it. Every program here is a test's own.
// The macos job runs this file.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildLauncher, checkLauncher } from "../../packaging/engine-launcher.ts";
import { ENGINE_LAUNCHER } from "../../src/host/engine-launcher.ts";
import { tempDir } from "../../../../test/temp-dir.ts";

/** Says its number, the number of the process macOS counts it as part of, its folder and arguments. */
const WHO = `#include <stdio.h>
#include <unistd.h>
extern pid_t responsibility_get_pid_responsible_for_pid(pid_t);
int main(int argc, char *argv[]) {
  char in[1024]; getcwd(in, sizeof in);
  printf("%d %d %s", getpid(), responsibility_get_pid_responsible_for_pid(getpid()), in);
  for (int i = 1; i < argc; i++) printf(" [%s]", argv[i]);
  return 7;
}`;

describe.runIf(process.platform === "darwin")("#4124: the app's launcher on a Mac", () => {
  let helpers: string;
  let who: string;
  beforeAll(() => {
    helpers = tempDir("launcher-");
    buildLauncher(helpers);
    who = join(helpers, "who");
    execFileSync("/usr/bin/xcrun", ["clang", "-x", "c", "-", "-o", who], {
      input: WHO,
      env: { ...process.env, TMPDIR: helpers },
    });
  }, 60_000);
  const launcher = () => join(helpers, ENGINE_LAUNCHER);

  it("#4124: what it starts is a program of its own, with the same number, folder, arguments and exit code", async () => {
    const run = async (file: string, args: string[]) => {
      const child = spawn(file, args, { cwd: "/usr", stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (piece) => (out += piece));
      const code = await new Promise((ended) => child.once("close", ended));
      const [, me, counts, rest] = /^(\d+) (\d+) (.*)$/.exec(out)!;
      return { pid: child.pid, me: Number(me), counts: Number(counts), rest, code };
    };
    const direct = await run(who, ["a b"]);
    expect(direct.counts).not.toBe(direct.me);
    const through = await run(launcher(), [who, "a b", "--json"]);
    expect(through.me).toBe(through.pid);
    expect(through.counts).toBe(through.me);
    expect(through).toMatchObject({ rest: "/usr [a b] [--json]", code: 7 });
  });

  it("#4124: it is ended by its handle, as the program it became", async () => {
    const child = spawn(launcher(), ["/bin/sleep", "60"], { stdio: "ignore" });
    const named = () =>
      execFileSync("/bin/ps", ["-o", "command=", "-p", String(child.pid)], { encoding: "utf8" });
    await expect.poll(named).toBe("/bin/sleep 60\n");
    child.kill("SIGKILL");
    expect(await new Promise((ended) => child.once("exit", (_, signal) => ended(signal)))).toBe(
      "SIGKILL",
    );
  });

  it("#4124: a program that isn't there, or isn't one, prints nothing and ends as a shell says it", () => {
    const text = join(helpers, "text");
    writeFileSync(text, "no program");
    for (const [file, status] of [
      [join(helpers, "nowhere"), 127],
      [text, 126],
    ] as const)
      expect(spawnSync(launcher(), [file], { encoding: "utf8" })).toMatchObject({
        status,
        stdout: "",
        stderr: "",
      });
    expect(spawnSync(launcher(), []).status).toBe(126);
  });

  it("#4124: the packaged app's check takes it signed for both architectures, and nothing in its place", () => {
    const app = join(tempDir("launcher-app-"), "Clawtrate.app");
    const folder = join(app, "Contents", "Helpers");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, ENGINE_LAUNCHER);
    expect(() => checkLauncher(app)).toThrow(/ENOENT/);
    copyFileSync(launcher(), file);
    execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: "ignore" });
    checkLauncher(app);
    // For this Mac's architecture alone.
    copyFileSync(who, file);
    expect(() => checkLauncher(app)).toThrow();
  });
});
