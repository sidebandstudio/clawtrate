// The person's PATH for the engine's agents, read from the login shell. Every shell here is a fake
// runner: no test starts a real shell or program.
import { describe, expect, it } from "vitest";
import { withLoginPath, type RunProgram } from "../src/engine/login-path.ts";

/** What a shell prints for each name, between the markers its command asks for. */
function printed(values: Record<string, string>): string {
  return Object.entries(values)
    .map(
      ([name, value]) =>
        `__CLAWTRATE_ENV_${name}_START__\n${value}\n__CLAWTRATE_ENV_${name}_END__\n`,
    )
    .join("");
}

/** A runner that answers each program from `answers`, and throws for any it isn't given. */
function runner(answers: Record<string, () => string>) {
  const ran: { file: string; args: readonly string[]; timeout: number }[] = [];
  const run: RunProgram = (file, args, options) => {
    ran.push({ file, args, timeout: options.timeout });
    const answer = answers[file];
    if (answer === undefined) throw Object.assign(new Error("not found"), { code: "ENOENT" });
    return answer();
  };
  return { run, ran };
}

const timedOut = () => {
  throw Object.assign(new Error("spawnSync /bin/zsh ETIMEDOUT"), { code: "ETIMEDOUT" });
};

describe("withLoginPath", () => {
  it("puts the login shell's PATH first, each folder once, and keeps the rest of the environment", () => {
    const { run, ran } = runner({
      "/bin/zsh": () =>
        `a greeting from the profile\n${printed({
          PATH: "/opt/homebrew/bin:/var/person/.local/bin:/usr/bin:/bin",
          JAVA_HOME: "/opt/jdk",
        })}`,
    });
    const env = withLoginPath(
      { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/zsh", HOME: "/var/person" },
      "darwin",
      run,
      () => "/bin/zsh",
    );
    expect(env).toEqual({
      PATH: "/opt/homebrew/bin:/var/person/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      SHELL: "/bin/zsh",
      HOME: "/var/person",
      JAVA_HOME: "/opt/jdk",
    });
    // One login shell, asked once, with a deadline.
    expect(ran).toEqual([{ file: "/bin/zsh", args: ["-ilc", expect.any(String)], timeout: 5_000 }]);
  });

  it("keeps the process's own PATH when every shell fails or runs out of time", () => {
    const { run, ran } = runner({ "/bin/fish": timedOut, "/bin/zsh": timedOut });
    const own = { PATH: "/usr/bin:/bin", SHELL: "/bin/fish" };
    expect(withLoginPath(own, "darwin", run, () => "/bin/zsh")).toEqual(own);
    // Each shell once, then launchd, which has no PATH to give either.
    expect(ran.map(({ file }) => file)).toEqual(["/bin/fish", "/bin/zsh", "/bin/launchctl"]);
  });

  it("asks the next shell when one gives no PATH", () => {
    const { run } = runner({
      "/bin/fish": () => printed({ JAVA_HOME: "/opt/jdk" }),
      "/bin/bash": () => printed({ PATH: "/var/person/.cargo/bin:/usr/bin" }),
    });
    expect(
      withLoginPath({ PATH: "/usr/bin", SHELL: "/bin/fish" }, "linux", run, () => undefined),
    ).toMatchObject({ PATH: "/var/person/.cargo/bin:/usr/bin" });
  });

  it("asks no shell on Windows", () => {
    const { run, ran } = runner({});
    const own = { Path: "C:\\Windows" };
    expect(withLoginPath(own, "win32", run)).toBe(own);
    expect(ran).toEqual([]);
  });
});
