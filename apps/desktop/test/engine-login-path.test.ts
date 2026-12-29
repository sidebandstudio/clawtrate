// The person's PATH for the engine's agents, read from the login shell. Every shell here is a fake
// runner: no test starts a real shell or program, but the one of a small shell of its own.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOGIN_PATH_FILE, loginStart, type RunProgram } from "../src/engine/login-path.ts";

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
  const run: RunProgram = async (file, args, options) => {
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

/** A start in a home where nothing is kept. */
const firstStart = async (
  ...start: Parameters<typeof loginStart> extends [string, ...infer R] ? R : never
) => (await loginStart(tempDir("login-path-"), ...start)).env;

describe("the first start, by the login shell", () => {
  it("puts the login shell's PATH first, each folder once, and keeps the rest of the environment", async () => {
    const { run, ran } = runner({
      "/bin/zsh": () =>
        `a greeting from the profile\n${printed({
          PATH: "/opt/homebrew/bin:/var/person/.local/bin:/usr/bin:/bin",
          JAVA_HOME: "/opt/jdk",
        })}`,
    });
    const env = await firstStart(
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

  it("keeps the process's own PATH when every shell fails or runs out of time", async () => {
    const { run, ran } = runner({ "/bin/fish": timedOut, "/bin/zsh": timedOut });
    const own = { PATH: "/usr/bin:/bin", SHELL: "/bin/fish" };
    expect(await firstStart(own, "darwin", run, () => "/bin/zsh")).toEqual(own);
    // Each shell once, then launchd, which has no PATH to give either.
    expect(ran.map(({ file }) => file)).toEqual(["/bin/fish", "/bin/zsh", "/bin/launchctl"]);
  });

  it("asks the next shell when one gives no PATH", async () => {
    const { run } = runner({
      "/bin/fish": () => printed({ JAVA_HOME: "/opt/jdk" }),
      "/bin/bash": () => printed({ PATH: "/var/person/.cargo/bin:/usr/bin" }),
    });
    expect(
      await firstStart({ PATH: "/usr/bin", SHELL: "/bin/fish" }, "linux", run, () => undefined),
    ).toMatchObject({ PATH: "/var/person/.cargo/bin:/usr/bin" });
  });

  it("asks no shell on Windows", async () => {
    const { run, ran } = runner({});
    const own = { Path: "C:\\Windows" };
    expect(await firstStart(own, "win32", run)).toBe(own);
    expect(ran).toEqual([]);
  });
});

describe("#7237: a start takes the login shell's last answer, and asks again beside it", () => {
  const own = { PATH: "/usr/bin", SHELL: "/bin/zsh" };
  const account = () => "/bin/zsh";
  /** A home of the engine's, and folders that programs are in. */
  function place(...names: string[]) {
    const root = tempDir("login-path-");
    const home = join(root, "home");
    mkdirSync(home);
    const folders = names.map((name) => join(root, name));
    for (const folder of folders) mkdirSync(folder);
    return { root, home, folders, file: join(home, LOGIN_PATH_FILE) };
  }
  /** A shell that answers with `values`, when `say` is called. */
  function shell(values: Record<string, string>) {
    const { promise, resolve } = Promise.withResolvers<string>();
    const run: RunProgram = async (file) => {
      if (file === "/bin/zsh") return promise;
      throw new Error("not found");
    };
    return { run, say: () => resolve(`token=of-the-profile\n${printed(values)}`) };
  }
  /** One start whose shell answers at once, through to its end. */
  async function startWith(home: string, values: Record<string, string>, env = own) {
    const { run, say } = shell(values);
    say();
    const start = await loginStart(home, env, "darwin", run, account);
    return { env: start.env, after: await start.after() };
  }

  it("#7237: the first start waits for the shell; the next doesn't, and is corrected by its answer", async () => {
    const { home, folders } = place("old", "new");
    const [old, fresh] = folders as [string, string];
    const slow = shell({ PATH: `${old}:/usr/bin` });
    let up = false;
    const first = loginStart(home, own, "darwin", slow.run, account).then((start) => {
      up = true;
      return start;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(up).toBe(false);
    slow.say();
    expect((await first).env.PATH).toBe(`${old}:/usr/bin`);
    expect(await (await first).after()).toBeNull();

    const later = shell({ PATH: `${fresh}:${old}:/usr/bin`, JAVA_HOME: fresh });
    const next = await loginStart(home, own, "darwin", later.run, account);
    expect(next.env.PATH).toBe(`${old}:/usr/bin`);
    later.say();
    expect(await next.after()).toEqual({
      env: { ...own, PATH: `${fresh}:${old}:/usr/bin`, JAVA_HOME: fresh },
      moved: true,
    });
    // And the one after starts with it.
    const third = await startWith(home, { PATH: `${fresh}:${old}:/usr/bin`, JAVA_HOME: fresh });
    expect(third.env.PATH).toBe(`${fresh}:${old}:/usr/bin`);
    expect(third.after?.moved).toBe(false);
  });

  it("#7237: only the names of folders the shell said are kept, for this user alone", async () => {
    const { home, root, folders, file } = place("bin");
    const values = { PATH: `${folders[0]}:.:${join(root, "never-there")}`, JAVA_HOME: folders[0]! };
    const env = { ...own, SOME_KEY: "secret-of-the-process", PATH: "/usr/bin" };
    await startWith(home, values, env);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      PATH: folders[0],
      JAVA_HOME: folders[0],
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("#7237: an answer with mise's value, which can hold keys, is never kept, and the one before goes", async () => {
    const { home, folders, file } = place("bin");
    await startWith(home, { PATH: folders[0]! });
    expect(existsSync(file)).toBe(true);
    await startWith(home, { PATH: folders[0]!, __MISE_DIFF: "keys-in-here" });
    expect(existsSync(file)).toBe(false);
    // So the next start waits for the shell, and has the value with its PATH.
    const { env } = await startWith(home, { PATH: folders[0]!, __MISE_DIFF: "keys-in-here" });
    expect(env.__MISE_DIFF).toBe("keys-in-here");
  });

  it("#7237: with a folder of the kept answer gone, the start waits for the shell", async () => {
    const { home, folders } = place("node-20", "node-22");
    await startWith(home, { PATH: `${folders[0]}:/usr/bin` });
    rmSync(folders[0]!, { recursive: true });
    const { env, after } = await startWith(home, { PATH: `${folders[1]}:/usr/bin` });
    expect(env.PATH).toBe(`${folders[1]}:/usr/bin`);
    expect(after).toBeNull();
  });

  it("#7237: a shell that can't say leaves what was kept, and a file that can't be read is no answer", async () => {
    const { home, folders, file } = place("bin");
    await startWith(home, { PATH: folders[0]! });
    const kept = readFileSync(file, "utf8");
    const failing = await loginStart(home, own, "darwin", runner({}).run, account);
    expect(failing.env.PATH).toBe(`${folders[0]}:/usr/bin`);
    expect(await failing.after()).toBeNull();
    expect(readFileSync(file, "utf8")).toBe(kept);
    writeFileSync(file, "{");
    expect((await startWith(home, { PATH: "/usr/bin" })).after).toBeNull();
  });

  it("#7237: another name for the same folder, as fnm gives each shell, moves nothing", async () => {
    const { home, root, folders } = place("node");
    const [one, two] = [join(root, "shell-1"), join(root, "shell-2")];
    for (const link of [one, two]) symlinkSync(folders[0]!, link);
    await startWith(home, { PATH: one, FNM_MULTISHELL_PATH: one });
    const { after } = await startWith(home, { PATH: two, FNM_MULTISHELL_PATH: two });
    expect(after).toEqual({
      env: { ...own, PATH: `${two}:/usr/bin`, FNM_MULTISHELL_PATH: two },
      moved: false,
    });
  });

  it.skipIf(process.platform === "win32")(
    "#7237: a shell whose profile leaves a program running is not waited for past its answer",
    async () => {
      const { root, home, folders } = place("bin");
      // It answers `-ilc <command>` as a login shell does, with a program of its own left behind.
      const file = join(root, "sh");
      writeFileSync(file, `#!/bin/sh\nsleep 4 &\nPATH="${folders[0]}:$PATH"\neval "$2"\n`);
      chmodSync(file, 0o755);
      const before = Date.now();
      const env = { ...process.env, SHELL: file };
      const start = await loginStart(home, env, "linux", undefined, () => file);
      expect(start.env.PATH?.split(":")[0]).toBe(folders[0]);
      expect(Date.now() - before).toBeLessThan(4_000);
    },
  );
});
