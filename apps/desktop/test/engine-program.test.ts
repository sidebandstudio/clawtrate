// How the app runs the program of this Mac's background engine (#4124): the fixed lines, the
// environment each gets, and what is read of its answer. Every program and folder is a test's own.
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { macServiceFile } from "../../../packages/engine/src/control-client.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { engineLauncher } from "../src/host/engine-launcher.ts";
import { askLoginShell, ENGINE_LINES, engineProgram } from "../src/host/engine-program.ts";
import { installService, standInProgram } from "./background-program.ts";

const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const PATH = "/made/up/person/node & tools/bin:/opt/made-up/bin:/usr/bin:/bin";
const HOMES = {
  OPENCLAW_STATE_DIR: "/made/up/claws <1>",
  HERMES_HOME: "/made/up/hermes",
};

function stand(shell: () => Partial<Record<string, string>> = () => ({}), helper?: string) {
  const person = realpathSync(tempDir("tp-"));
  const home = join(person, "engine");
  const loginShell = vi.fn(async () => shell());
  const made = standInProgram(person);
  const file = macServiceFile(person);
  const program = engineProgram({ home, personHome: person, helper, loginShell });
  const ran = async (count = 1) => {
    await vi.waitFor(() => expect(made.runs()).toHaveLength(count), 10_000);
    return made.runs().at(-1)!;
  };
  return { person, home, loginShell, made, file, program, ran };
}

describe("the program of this Mac's background engine", () => {
  it("#4124: the lines the app runs are these, whole, and nothing can be added to one", () => {
    expect(ENGINE_LINES).toEqual({
      start: ["service", "install", "--json"],
      update: ["update", "--json"],
      back: ["update", "--back", "--json"],
    });
  });

  it("#4124: Start runs with the environment of the launch file that is there, and leaves every byte of it", async () => {
    const { person, home, loginShell, made, file, program, ran } = stand();
    await installService(person, home, { path: PATH, env: HOMES });
    const before = readFileSync(file, "utf8");
    expect(program.service()).toBe("own");
    vi.stubEnv("OPENCLAW_WORKSPACE_DIR", "/the/apps/own");
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    const said = program.start();
    const run = await ran();
    vi.unstubAllEnvs();
    expect(run).toMatchObject({ args: "[service] [install] [--json]", in: person });
    expect(run.env).toEqual({ HOME: person, PATH, ...HOMES });
    // The shell isn't asked: what is there is kept.
    expect(loginShell).not.toHaveBeenCalled();
    // An install run with that environment writes the same file.
    const { PATH: path, HOME: _home, ...env } = run.env as Record<string, string>;
    await installService(person, home, { path: path!, env });
    expect(readFileSync(file, "utf8")).toBe(before);
    made.say({ installed: true, running: true });
    expect(await said).toEqual({ installed: true, running: true });
  });

  it("#4124: with no launch file, Start runs with the login shell's PATH, its absolute folders once each", async () => {
    const { person, made, program, ran } = stand(() => ({
      PATH: `/opt/made-up/bin::./near:/usr/bin:/opt/made-up/bin`,
      HERMES_HOME: "/made/up/hermes",
      SECRET: "never carried",
    }));
    expect(program.service()).toBe("none");
    const said = program.start();
    expect((await ran()).env).toEqual({
      HOME: person,
      PATH: "/opt/made-up/bin:/usr/bin",
      HERMES_HOME: "/made/up/hermes",
    });
    made.say({ installed: true, running: true });
    await said;
  });

  it("#4124: with no launch file and no PATH from the login shell, nothing is run", async () => {
    for (const PATH of [undefined, "", "./near::bin"]) {
      const { made, program } = stand(() => (PATH === undefined ? {} : { PATH }));
      expect(await program.start()).toEqual({});
      expect(made.runs()).toEqual([]);
    }
  });

  it("#4124: Update runs with the system's own PATH, nothing of the app's, in a session of its own", async () => {
    const { person, home, made, file, program, ran } = stand();
    await installService(person, home, { path: PATH, env: HOMES });
    const before = readFileSync(file, "utf8");
    vi.stubEnv("CLAWTRATE_MADE_UP", "of the app");
    const said = program.update();
    const run = await ran();
    vi.unstubAllEnvs();
    expect(run).toMatchObject({ args: "[update] [--json]", in: person });
    expect(run.env).toEqual({ HOME: person, PATH: SYSTEM_PATH });
    // The leader of a group of its own, so what ends the app's doesn't end it.
    const { execFileSync } = await import("node:child_process");
    const group = execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(run.pid)], {
      encoding: "utf8",
    });
    expect(Number(group)).toBe(run.pid);
    made.say({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(await said).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#4124: Go back runs as Update does, and leaves the launch file as it is", async () => {
    const { person, home, made, file, program, ran } = stand();
    await installService(person, home, { path: PATH, env: HOMES });
    const before = readFileSync(file, "utf8");
    vi.stubEnv("CLAWTRATE_MADE_UP", "of the app");
    const said = program.back();
    const run = await ran();
    vi.unstubAllEnvs();
    expect(run).toMatchObject({ args: "[update] [--back] [--json]", in: person });
    expect(run.env).toEqual({ HOME: person, PATH: SYSTEM_PATH });
    made.say({ back: true, from: "2.0.0", to: "1.0.0" });
    expect(await said).toEqual({ back: true, from: "2.0.0", to: "1.0.0" });
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#4124: the version before is the one kept beside the program, whole and not in use", () => {
    const { made, program } = stand();
    expect(program.kept()).toBeNull();
    made.keep("0.9.0");
    expect(program.kept()).toBe("0.9.0");
    rmSync(join(made.root, "0.9.0", "lib", "engine.mjs"));
    expect(program.kept()).toBeNull();
    made.keep("0.9.0");
    symlinkSync("0.9.0", join(made.root, "current"));
    expect(program.kept()).toBeNull();
    // Words no version has, and a folder elsewhere.
    rmSync(join(made.root, "current"));
    made.keep("not a version");
    expect(program.kept()).toBeNull();
    made.keep("../elsewhere");
    expect(program.kept()).toBeNull();
    rmSync(made.link);
    expect(program.kept()).toBeNull();
  });

  it("#4124: how the last update ended is read from the note it left, for this engine and since a time", () => {
    const { person, home, made, program } = stand();
    const long = Date.now() - 60_000;
    expect(program.ended(long)).toBeNull();
    const failed = { result: "failed", step: "download" };
    made.note({ ...failed, reason: "no-room", missing: 7 });
    expect(program.ended(long)).toEqual({ refused: "no-room", missing: 7 });
    expect(program.ended(Date.now() + 60_000)).toBeNull();
    made.note({ to: "2.0.0", result: "rolled-back" });
    expect(program.ended(long)).toEqual({ refused: "rolled-back" });
    made.note({ from: "2.0.0", to: "1.0.0", result: "back" });
    expect(program.ended(long)).toEqual({ back: true, to: "1.0.0" });
    made.note({ from: "0.9.0", to: "1.0.0", result: "updated" });
    expect(program.ended(long)).toEqual({ updated: true, to: "1.0.0" });
    // Another engine's, one with no end, one of a version no longer in use, and no note at all.
    mkdirSync(home);
    mkdirSync(join(person, "another"));
    made.note({ ...failed, reason: "no-feed", home });
    expect(program.ended(long)).toEqual({ refused: "no-feed" });
    made.note({ ...failed, reason: "no-feed", home: join(person, "another") });
    expect(program.ended(long)).toBeNull();
    made.note({ endedAt: undefined });
    expect(program.ended(long)).toBeNull();
    made.note({ ...failed, reason: "no-feed", from: "0.9.0" });
    expect(program.ended(long)).toBeNull();
    writeFileSync(join(made.root, "last-update.json"), "Words of its own.\n");
    expect(program.ended(long)).toBeNull();
  });

  it("#4124: only one JSON object on the last line is an answer; anything else printed says nothing", async () => {
    for (const [printed, said] of [
      ["", {}],
      ["Something went wrong.\n", {}],
      ["[1]\n", {}],
      ['"words"\n', {}],
      ['A line before.\n{"refused":"no-feed"}\n', { refused: "no-feed" }],
    ] as const) {
      const { made, program, ran } = stand();
      const answer = program.update();
      await ran();
      made.say(printed);
      expect(await answer).toEqual(said);
    }
  });

  it("#4124: a program that can't be started answers nothing", async () => {
    const { made, program } = stand();
    rmSync(made.link);
    expect(program.there()).toBe(false);
    expect(await program.update()).toEqual({});
    writeFileSync(made.link, "not a program");
    chmodSync(made.link, 0o600);
    expect(await program.update()).toEqual({});
  });

  it("#4124: a launch file that is a link, foreign, too large or another folder's isn't this engine's", async () => {
    const { person, home, file, program } = stand();
    const text = async (at: string) => {
      rmSync(file, { force: true });
      await installService(person, at, { path: PATH });
      return readFileSync(file, "utf8");
    };
    const own = await text(home);
    expect(program.service()).toBe("own");
    await text(join(person, "another"));
    expect(program.service()).toBe("other");
    writeFileSync(file, own.replace("Written by clawtrate-engine", "Written by hand"));
    expect(program.service()).toBe("other");
    writeFileSync(file, own);
    appendFileSync(file, " ".repeat(64 * 1024));
    expect(program.service()).toBe("other");
    writeFileSync(join(person, "elsewhere"), own);
    rmSync(file);
    symlinkSync(join(person, "elsewhere"), file);
    expect(program.service()).toBe("other");
    rmSync(file);
    mkdirSync(file);
    expect(program.service()).toBe("other");
  });

  it("#4124: an update goes on while the run that holds its program's lock is alive", () => {
    const { made, program } = stand();
    expect(program.updating()).toBe(false);
    const lock = join(made.root, ".update.lock");
    writeFileSync(lock, `${process.pid}\n`);
    expect(program.updating()).toBe(true);
    // No process has this one.
    writeFileSync(lock, "2147483000\n");
    expect(program.updating()).toBe(false);
  });

  it("#4124: a packaged app starts the program and the login shell through its launcher, with nothing else changed", async () => {
    const folder = realpathSync(tempDir("tp-"));
    const helper = join(folder, "launcher");
    const log = join(folder, "log");
    // As the launcher does: it becomes the program it is given.
    writeFileSync(helper, `#!/bin/sh\nprintf '%s|' "$@" >> "${log}"\nexec "$@"\n`, { mode: 0o755 });
    const { person, home, made, program, ran } = stand(() => ({}), helper);
    await installService(person, home, { path: PATH });
    for (const [line, count] of [
      ["start", 1],
      ["update", 2],
      ["back", 3],
    ] as const) {
      writeFileSync(log, "");
      const said = program[line]();
      const run = await ran(count);
      const link = join(person, ".local", "bin", "clawtrate-engine");
      expect(readFileSync(log, "utf8")).toBe(`${[link, ...ENGINE_LINES[line]].join("|")}|`);
      expect(run).toMatchObject({
        args: ENGINE_LINES[line].map((word) => `[${word}]`).join(" "),
        in: person,
      });
      expect(run.env).toMatchObject({
        HOME: person,
        PATH: line === "start" ? PATH : SYSTEM_PATH,
      });
      made.say({ line });
      expect(await said).toEqual({ line });
    }
    writeFileSync(log, "");
    expect((await askLoginShell(person, helper)).PATH).toBeTruthy();
    expect(readFileSync(log, "utf8")).toMatch(/^\/[^|]+\|-ilc\|/);
  });

  it("#4124: with its launcher gone, a packaged app starts nothing", async () => {
    const { person, home, made, program } = stand(() => ({}), "/made/up/launcher");
    await installService(person, home, { path: PATH });
    expect(await program.start()).toEqual({});
    expect(await program.update()).toEqual({});
    expect(await askLoginShell(person, "/made/up/launcher")).toEqual({});
    expect(made.runs()).toEqual([]);
  });

  it("#4124: only a packaged app has a launcher, in its Helpers", () => {
    expect(engineLauncher("/Applications/Clawtrate.app/Contents/Resources", true)).toBe(
      "/Applications/Clawtrate.app/Contents/Helpers/ClawtrateEngineLauncher",
    );
    expect(engineLauncher("/made/up/electron/Resources", false)).toBeUndefined();
  });

  it("#4124: the login shell is asked in the person's home folder, with nothing of the app's environment", async () => {
    const person = realpathSync(tempDir("tp-"));
    // Whichever shell this account has, with only this folder's own profile.
    const profile = `echo "A greeting"
[ -z "$CLAWTRATE_MADE_UP" ] && export PATH="/made/up/bin:$PATH" HERMES_HOME="$HOME/hermes" OTHER=1
`;
    for (const name of [".zprofile", ".bash_profile", ".profile"])
      writeFileSync(join(person, name), profile);
    vi.stubEnv("CLAWTRATE_MADE_UP", "of the app");
    vi.stubEnv("OPENCLAW_STATE_DIR", "/the/apps/own");
    const said = await askLoginShell(person);
    vi.unstubAllEnvs();
    expect(said.PATH?.split(":")).toContain("/made/up/bin");
    expect(said.HERMES_HOME).toBe(join(person, "hermes"));
    expect(said).not.toHaveProperty("OTHER");
    expect(said.OPENCLAW_STATE_DIR ?? "").toBe("");
  });
});
