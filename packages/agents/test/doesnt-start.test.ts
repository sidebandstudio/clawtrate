// A program that is there and doesn't start: what a look says of it, apart from a program that could
// not be looked at for another reason. Every program is a stand-in.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  ClaudeAdapter,
  CodexAdapter,
  COULD_NOT_LOOK,
  type AgentLook,
  type ProgramCall,
  type ProgramResult,
  type StartProgram,
} from "../src/index.ts";
import type { WindowsFiles } from "../src/find.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const signal = new AbortController().signal;
const FOLDER = "C:\\Tools\\bin";

/** An error as Node gives it for a start, whose own words hold a secret. */
const failure = (code: string) => Object.assign(new Error("spawn failed: TOKEN=made-up"), { code });

/** A Windows computer with only `<name>.exe` in `FOLDER`. */
const pc = (name: string): WindowsFiles => ({
  isFile: async (path) => path === `${FOLDER}\\${name}.exe`,
  head: async () => undefined,
  real: async (path) => path,
});

/** What Claude Code's look says when `--version` is answered with `version`, and its sign-in with `status`. */
async function claudeLook(
  platform: NodeJS.Platform,
  version: Partial<ProgramResult> | Error,
  status: Partial<ProgramResult> = { stdout: '{"loggedIn":true}' },
  given: { platform?: NodeJS.Platform } = { platform },
): Promise<{ look: AgentLook; calls: string[] }> {
  const calls: string[] = [];
  const startProgram: StartProgram = (call: ProgramCall) => {
    calls.push(call.args.join(" "));
    const answer = call.args[0] === "--version" ? version : status;
    if (answer instanceof Error && platform === "win32") throw answer;
    return {
      ended:
        answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve({ code: 0, stdout: "", ...answer }),
      stop() {},
    };
  };
  const folder = platform === "win32" ? FOLDER : tempDir("claude-");
  if (platform !== "win32") {
    writeFileSync(join(folder, "claude"), "made up");
    chmodSync(join(folder, "claude"), 0o755);
  }
  const files = platform === "win32" ? { files: pc("claude") } : {};
  const adapter = new ClaudeAdapter({ ...given, startProgram, ...files });
  const env = { PATH: folder };
  const look = await adapter.look({ env, cwd: "/tmp", signal, readModels: () => false });
  return { look, calls };
}

const REFUSED = { found: false, launcherRefused: true, brokenCopy: expect.any(String) };
const BROKEN = { found: true, couldNotLook: true, brokenCopy: expect.any(String) };

describe("a Claude Code that is there and doesn't start", () => {
  it.each(["EPERM", "EACCES", "EFTYPE", "UNKNOWN"])(
    "#8989: on Windows, a file Windows doesn't start (%s) is one Clawtrate can't start",
    async (code) => {
      const { look, calls } = await claudeLook("win32", failure(code));
      expect(look).toEqual(REFUSED);
      expect(calls).toEqual(["--version"]);
      expect(JSON.stringify(look)).not.toContain("made-up");
    },
  );

  it("#8989: so it is where nobody names the system, as the engine starts it", async () => {
    const own = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...own, value: "win32" });
    onTestFinished(() => void Object.defineProperty(process, "platform", own));
    expect((await claudeLook("win32", failure("UNKNOWN"), {}, {})).look).toEqual(REFUSED);
  });

  it.each([
    ["darwin", "EACCES"],
    ["linux", "EACCES"],
    ["linux", "ENOEXEC"],
    // macOS: a file cut off, and one for another processor.
    ["darwin", "Unknown system error -88"],
    ["darwin", "Unknown system error -86"],
  ] as const)(
    "#8989: on %s, a file the system doesn't start (%s) doesn't start",
    async (on, code) => expect((await claudeLook(on, failure(code))).look).toEqual(BROKEN),
  );

  it.each(["win32", "darwin", "linux"] as const)(
    "#8989: on %s, one that ends with an error where it only had to say its version doesn't start",
    async (platform) => {
      for (const version of [{ code: 1 }, { code: 3_221_225_781 }, { code: 127 }]) {
        const { look, calls } = await claudeLook(platform, version);
        expect(look).toEqual(BROKEN);
        // Its sign-in isn't asked for.
        expect(calls).toEqual(["--version"]);
      }
      const crashed = await claudeLook(platform, { code: null, signal: "SIGSEGV" });
      expect(crashed.look).toEqual(BROKEN);
    },
  );

  it("#8989: one that macOS kills at its start doesn't start; elsewhere, one that was killed says nothing", async () => {
    const killed = { code: null, signal: "SIGKILL" } as const;
    expect((await claudeLook("darwin", killed)).look).toEqual(BROKEN);
    expect((await claudeLook("linux", killed)).look).toEqual(COULD_NOT_LOOK);
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
      expect((await claudeLook("darwin", { code: null, signal })).look).toEqual(COULD_NOT_LOOK);
  });

  it.each(["win32", "linux"] as const)(
    "#8989: on %s, a file that is busy or gone, or a computer with too much running, could not look",
    async (platform) => {
      for (const code of ["ENOENT", "EBUSY", "ENOMEM", "EMFILE", "EAGAIN"])
        expect((await claudeLook(platform, failure(code))).look, code).toEqual(COULD_NOT_LOOK);
      expect((await claudeLook("linux", failure("UNKNOWN"))).look).toEqual(COULD_NOT_LOOK);
    },
  );

  it("#8989: one that says its version starts, whatever it says of its sign-in", async () => {
    const version = { stdout: "2.1.337 (Claude Code)\n" };
    for (const status of [{ code: 1 }, { stdout: "not json" }, { code: null }])
      expect((await claudeLook("linux", version, status)).look).toEqual(COULD_NOT_LOOK);
    const out = { code: 1, stdout: '{"loggedIn":false}' };
    expect((await claudeLook("linux", version, out)).look).toMatchObject({ signedIn: false });
  });

  it("#8989: a real program that ends by a crash, with an error or that can't be run says so, and its file is told from the next one", async () => {
    const folder = tempDir("claude-");
    const put = (text: string) => {
      writeFileSync(join(folder, "claude"), text);
      chmodSync(join(folder, "claude"), 0o755);
    };
    const look = async () => {
      const env = { PATH: `${folder}:/usr/bin:/bin` };
      const seen = await new ClaudeAdapter().look({ env, cwd: "/tmp", signal });
      expect(seen).toEqual(BROKEN);
      return (seen as { brokenCopy: string }).brokenCopy;
    };
    put("#!/bin/sh\nkill -SEGV $$\n");
    const first = await look();
    expect(await look()).toBe(first);
    put("#!/bin/sh\nexit 1\n");
    expect(await look()).not.toBe(first);
  });
});

describe("a Codex that is there and doesn't start", () => {
  const codexLook = (platform: NodeJS.Platform, code: string) => {
    const there = join(tempDir("codex-"), "codex");
    writeFileSync(there, "made up", { mode: 0o755 });
    return new CodexAdapter({
      version: "0.0.0",
      host: { platform, arch: "x64", files: pc("codex") },
      ...(platform === "win32" ? {} : { codexPath: there }),
      start: () => {
        throw failure(code);
      },
    }).look({ env: { Path: FOLDER }, cwd: "/tmp", signal });
  };

  it("#8989: on Windows, a file Windows doesn't start is one Clawtrate can't start", async () => {
    for (const code of ["EPERM", "EFTYPE", "UNKNOWN"])
      expect(await codexLook("win32", code)).toEqual(REFUSED);
  });

  it("#8989: for any other reason, or on another system, it could not look", async () => {
    for (const code of ["ENOMEM", "EBUSY", "ENOENT"])
      expect(await codexLook("win32", code)).toEqual(COULD_NOT_LOOK);
    expect(await codexLook("linux", "EPERM")).toEqual(COULD_NOT_LOOK);
  });
});
