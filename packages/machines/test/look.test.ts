import { describe, expect, it } from "vitest";
import {
  glibcRuns,
  look,
  LOOK_COMMAND,
  LOOK_SCRIPT,
  macosRuns,
  readLines,
  WINDOWS_PROBE,
} from "../src/look.ts";
import { shownCommands } from "../src/shown.ts";
import { ANSWER_LIMIT_BYTES, type Answer } from "../src/transport.ts";
import { fakeTransport, lines } from "./fake.ts";

const BOX = {
  system: "Darwin",
  machine: "arm64",
  bits: "64",
  uid: "501",
  user: "sam",
  home: "/var/people/sam",
  engine: "no",
};
const MAC = { ...BOX, macos: "15.4" };
const LINUX = {
  ...BOX,
  system: "Linux",
  machine: "x86_64",
  uid: "1000",
  home: "/srv/sam",
  glibc: "glibc 2.39",
};
const ENGINE = {
  engine: "yes",
  "engine-version": JSON.stringify({ version: "0.40.1", protocol: 3, schema: 12, team: null }),
  "engine-status": JSON.stringify({
    running: true,
    home: "/srv/sam/.clawtrate-engine",
    port: 4000,
  }),
};

const lookAt = (stdout: string, more: Partial<Answer> = {}, probe?: Partial<Answer>) => {
  const transport = fakeTransport({
    run: {
      [LOOK_COMMAND]: { stdout, ...more },
      ...(probe === undefined ? {} : { [WINDOWS_PROBE]: probe }),
    },
  });
  return { transport, result: look(transport, "box") };
};

describe("look", () => {
  it("looks at a Mac with no engine", async () => {
    const { transport, result } = lookAt(lines(MAC));
    expect(await result).toEqual({
      state: "ready-to-install",
      system: "darwin",
      arch: "arm64",
      user: "sam",
      home: "/var/people/sam",
      engine: null,
    });
    expect(transport.calls.map((call) => call.args.slice(0, 2))).toEqual([["box", LOOK_COMMAND]]);
  });

  it("looks at a Linux box of each machine type, with and without a running engine", async () => {
    for (const [machine, arch] of [
      ["x86_64", "x64"],
      ["amd64", "x64"],
      ["aarch64", "arm64"],
      ["arm64", "arm64"],
    ] as const) {
      expect(await lookAt(lines({ ...LINUX, machine })).result).toMatchObject({
        state: "ready-to-install",
        system: "linux",
        arch,
      });
    }
    expect(await lookAt(lines({ ...LINUX, ...ENGINE })).result).toMatchObject({
      state: "installed",
      home: "/srv/sam",
      engine: { version: "0.40.1", running: true },
    });
    const stopped = {
      ...ENGINE,
      "engine-status": JSON.stringify({ running: false, home: "/srv/sam" }),
    };
    expect(await lookAt(lines({ ...LINUX, ...stopped })).result).toMatchObject({
      engine: { version: "0.40.1", running: false },
    });
    for (const status of ["", "not json", '{"running":"yes"}', "{}"]) {
      expect(
        await lookAt(lines({ ...LINUX, ...ENGINE, "engine-status": status })).result,
        status,
      ).toMatchObject({ state: "installed", engine: { version: "0.40.1", running: null } });
    }
  });

  it("counts an engine whose version cannot be read as installed, never as not there", async () => {
    for (const version of [
      "",
      "clawtrate-engine 0.40.1",
      "[]",
      '{"version":"source"}',
      '{"version":"1.2.3; reboot"}',
      `{"version":"1.2.3","x":"${"y".repeat(5000)}"}`,
    ]) {
      expect(
        await lookAt(lines({ ...LINUX, ...ENGINE, "engine-version": version })).result,
        version.slice(0, 30),
      ).toMatchObject({
        state: "installed",
        engine: { version: null, running: true },
      });
    }
  });

  it("tells a Windows box by its POSIX layer's system, or by a second probe when there is no sh", async () => {
    expect(await lookAt(lines({ ...MAC, system: "MINGW64_NT-10" })).result).toEqual({
      state: "windows",
    });
    expect(await lookAt(lines({ ...MAC, system: "CYGWIN_NT-10" })).result).toEqual({
      state: "windows",
    });
    const noSh = "'sh' is not recognized as an internal or external command,\r\n";
    const { transport, result } = lookAt(
      "",
      { code: 1, stderr: noSh },
      { stdout: "\r\nMicrosoft Windows [Version 10]\r\n" },
    );
    expect(await result).toEqual({ state: "windows" });
    expect(transport.calls.map((call) => call.args[1])).toEqual([LOOK_COMMAND, WINDOWS_PROBE]);
    expect(
      await lookAt("", { code: 127 }, { code: 127, stderr: "sh: cmd: not found" }).result,
    ).toEqual({ state: "look-failed" });
  });

  it("refuses root by its id, whatever its name", async () => {
    expect(await lookAt(lines({ ...LINUX, uid: "0", user: "admin" })).result).toEqual({
      state: "root",
    });
    expect(await lookAt(lines({ ...MAC, uid: "0", system: "SunOS" })).result).toEqual({
      state: "root",
    });
  });

  it("says unsupported for another system, another machine type or another C library", async () => {
    for (const values of [
      { ...MAC, system: "FreeBSD" },
      { ...MAC, machine: "i686" },
      { ...LINUX, machine: "armv7l" },
      { ...LINUX, glibc: "" },
      { ...LINUX, glibc: "glibc 2.17" },
      { ...LINUX, glibc: "musl" },
      { ...LINUX, machine: "aarch64", bits: "32" },
      { ...LINUX, bits: "" },
      { ...MAC, bits: "64 " },
      { ...MAC, macos: "" },
    ]) {
      expect(await lookAt(lines(values)).result, JSON.stringify(values)).toEqual({
        state: "unsupported-system",
      });
    }
  });

  it("takes a Mac from macOS 13.5 on, by its version as numbers, and nothing else", async () => {
    for (const macos of ["13.5", "13.5.1", "14.0", "15.4", "26.1"]) {
      expect(await lookAt(lines({ ...MAC, macos })).result, macos).toMatchObject({
        state: "ready-to-install",
        system: "darwin",
      });
    }
    for (const macos of ["13.4", "12.7.6", "10.15", "", "13", "13.x", "1".repeat(200)]) {
      expect(await lookAt(lines({ ...MAC, macos })).result, macos).toEqual({
        state: "unsupported-system",
      });
    }
    // A Linux box is looked at as before: no macOS version is asked of it.
    expect(await lookAt(lines(LINUX)).result).toMatchObject({ state: "ready-to-install" });
    expect(await lookAt(lines({ ...LINUX, macos: "10.15" })).result).toMatchObject({
      state: "ready-to-install",
    });
  });

  it("ignores extra keys and lines", async () => {
    const extra = `Welcome to the box\n${lines({ shell: "fish", ...MAC, colour: "red" })}x=y\n`;
    expect(await lookAt(extra).result).toMatchObject({
      state: "ready-to-install",
      home: "/var/people/sam",
    });
  });

  it("fails on a missing key, a value that fails its pattern, or an answer that is not whole", async () => {
    const failures: [string, string, Partial<Answer>?][] = [
      ["no home", lines(MAC).replace(/^home=.*\n/m, "")],
      ["no uid", lines(MAC).replace(/^uid=.*\n/m, "")],
      ["no engine", lines(MAC).replace(/^engine=.*\n/m, "")],
      ["no machine", lines(MAC).replace(/^machine=.*\n/m, "")],
      ["no bits", lines(MAC).replace(/^bits=.*\n/m, "")],
      ["no glibc on Linux", lines(LINUX).replace(/^glibc=.*\n/m, "")],
      ["no macOS version on a Mac", lines(MAC).replace(/^macos=.*\n/m, "")],
      ["a home with a quote", lines({ ...MAC, home: "/var/people/a'b" })],
      ["a home with a dollar", lines({ ...MAC, home: "/var/people/$(reboot)" })],
      ["a home with a newline", lines({ ...MAC, home: "/var/people/a\nb" })],
      ["a newline that makes a second home", lines({ ...MAC, home: "/var/people/a\nhome=4:/tmp" })],
      ["a wrong length", lines(MAC).replace("home=15:", "home=14:")],
      ["a user that is not a name", lines({ ...MAC, user: "a b" })],
      ["an engine that is neither", lines({ ...MAC, engine: "maybe" })],
      ["a uid that is not a number", lines({ ...MAC, uid: "-1" })],
      ["a duplicate", `${lines(MAC)}system=5:Linux\n`],
      ["a cut answer", lines(MAC), { cut: true, code: null }],
      ["a timed-out answer", lines(MAC), { timedOut: true, code: null }],
      ["ssh's own failure", lines(MAC), { code: 255 }],
      ["an answer with no system", lines({ uid: "501" })],
    ];
    for (const [what, stdout, more] of failures) {
      expect(await lookAt(stdout, more).result, what).toEqual({ state: "look-failed" });
    }
  });

  it("fails on an over-long answer, which the transport cuts", async () => {
    const long = lines({ ...MAC, junk: "x".repeat(ANSWER_LIMIT_BYTES) }).slice(
      0,
      ANSWER_LIMIT_BYTES,
    );
    expect(await lookAt(long, { cut: true, code: null }).result).toEqual({ state: "look-failed" });
  });
});

describe("the script", () => {
  it("is one line with no single quote, so any shell hands it to sh whole", () => {
    expect(LOOK_SCRIPT).not.toMatch(/['\n\r!]/);
    expect(LOOK_COMMAND).toBe(`sh -c '${LOOK_SCRIPT}'`);
    expect(LOOK_SCRIPT).toContain("$HOME/.clawtrate-engine/program/current/bin/clawtrate-engine");
  });

  it("asks a Mac its version, and Show what runs shows it", () => {
    expect(LOOK_SCRIPT).toContain(
      `if [ "$(uname -s)" = Darwin ]; then put macos "$(sw_vers -productVersion 2>/dev/null)"; fi`,
    );
    expect(
      shownCommands("connected", "box").some((line) => line.includes("sw_vers -productVersion")),
    ).toBe(true);
  });
});

describe("readLines and glibcRuns", () => {
  it("read only lines whose value is its stated length", () => {
    expect(readLines("a=3:abc\nb=2:abc\nc=0:\nnot a line\n")).toEqual(
      new Map([
        ["a", "abc"],
        ["c", ""],
      ]),
    );
  });

  it("take macOS from 13.5 on, compared as numbers", () => {
    expect(macosRuns("13.5")).toBe(true);
    expect(macosRuns("13.10")).toBe(true);
    expect(macosRuns("9.9")).toBe(false);
    expect(macosRuns("13.5 ")).toBe(false);
  });

  it("take GNU's C library from 2.28 on", () => {
    expect(glibcRuns("glibc 2.28")).toBe(true);
    expect(glibcRuns("glibc 3.0")).toBe(true);
    expect(glibcRuns("glibc 2.27")).toBe(false);
    expect(glibcRuns("glibc 2.39 extra")).toBe(false);
  });
});
