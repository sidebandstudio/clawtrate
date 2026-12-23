// The line that marks this device as the person's on another computer. What a real shell makes of
// it is read back through a stand-in `ssh`, which writes its arguments and then runs its last one as
// the shell there would, with a stand-in `sudo` that does the same. Nothing real is dialled or run.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  isEngineProgram,
  markLine,
  MAX_PROGRAM_LENGTH,
  shellLine,
  SSH_SAFE_OPTIONS,
  sshLine,
} from "../src/index.ts";

const PROGRAM = "/opt/sam/.local/bin/clawtrate-engine";
const OPTIONS = ["-t", ...SSH_SAFE_OPTIONS, "-o", "RemoteCommand=none", "--"];

/** What `/bin/sh -c line` hands to `ssh` here, and to `sudo` there; null for one that never ran. */
function run(line: string) {
  const dir = tempDir("mark-line-");
  const said = (name: string) => join(dir, `${name}.args`);
  const program = (name: string, then = "") => {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\nprintf '%s\\0' "$@" > '${said(name)}'\n${then}`);
    chmodSync(file, 0o700);
  };
  program("sudo");
  program("ssh", `for there; do :; done\nexec /bin/sh -c "$there"\n`);
  execFileSync("/bin/sh", ["-c", line], {
    cwd: dir,
    env: { PATH: `${dir}:/usr/bin:/bin` },
    stdio: "ignore",
  });
  const read = (name: string) =>
    existsSync(said(name)) ? readFileSync(said(name), "utf8").split("\0").slice(0, -1) : null;
  return { ssh: read("ssh"), sudo: read("sudo"), left: existsSync(join(dir, "ran")) };
}

/** Texts a shell would take for something else, were they not quoted. */
const HOSTILE = {
  "a quote": "a'b",
  "a double quote": 'a"b',
  "$()": "a$(touch ran)b",
  "a backtick": "a`touch ran`b",
  "a line break": "a\ntouch ran\n",
  "a semicolon": "a; touch ran",
  "a leading dash": "-oProxyCommand=touch ran",
  "a very long path": `${"a/".repeat(2000)}b`,
};

describe("the line that marks this device", () => {
  it("#4146: over SSH, a real shell hands ssh the name and one command, and the shell there hands sudo the program", () => {
    for (const name of ["studio", "sam@studio.example.com"])
      for (const program of [PROGRAM, "/opt/My Tools/bin/clawtrate-engine"]) {
        const ran = run(markLine(program, name)!);
        expect(ran.ssh!.slice(0, -1)).toEqual([...OPTIONS, name]);
        expect(ran.sudo).toEqual(["-k", program, "pair", "--mine"]);
      }
  });

  it("#4146: on the engine's own computer it is the program alone, with no ssh", () => {
    const ran = run(markLine("/opt/My Tools/bin/clawtrate-engine", null)!);
    expect(ran.ssh).toBeNull();
    expect(ran.sudo).toEqual(["-k", "/opt/My Tools/bin/clawtrate-engine", "pair", "--mine"]);
  });

  it.each(Object.entries(HOSTILE))(
    "#4146: %s in the computer's name or in the program gives no command",
    (_what, text) => {
      expect(markLine(PROGRAM, text)).toBeNull();
      expect(markLine(PROGRAM, `sam@${text}`)).toBeNull();
      for (const program of [
        text,
        `/${text}`,
        `/${text}/clawtrate-engine`,
        `${PROGRAM}${text}`,
        `${PROGRAM} ${text}`,
      ]) {
        expect(markLine(program, "studio"), program.slice(0, 60)).toBeNull();
        expect(markLine(program, null), program.slice(0, 60)).toBeNull();
      }
    },
  );

  it.each(Object.entries(HOSTILE))(
    "#4146: %s would still reach ssh and sudo as one plain argument, by the quoting alone",
    (_what, text) => {
      const ran = run(sshLine(text, shellLine(["sudo", "-k", text, "pair", "--mine"])));
      expect(ran.ssh!.slice(0, -1)).toEqual([...OPTIONS, text]);
      expect(ran.sudo).toEqual(["-k", text, "pair", "--mine"]);
      expect(ran.left).toBe(false);
    },
  );

  it("#4146: the program is an absolute path of plain characters that ends in the program's own name", () => {
    expect(isEngineProgram(PROGRAM)).toBe(true);
    expect(isEngineProgram("/clawtrate-engine")).toBe(true);
    for (const value of [
      undefined,
      null,
      7,
      "",
      "clawtrate-engine",
      "~/clawtrate-engine",
      "/bin/sh",
      "/x/clawtrate-engine/",
      "/x/clawtrate-engine\n",
      "/x/not-clawtrate-engine",
      "/é/clawtrate-engine",
      `/${"a".repeat(MAX_PROGRAM_LENGTH)}/clawtrate-engine`,
    ])
      expect(isEngineProgram(value), String(value).slice(0, 40)).toBe(false);
  });

  it("#4146: on Windows the command there stands in double quotes, with nothing in it they'd change", () => {
    const line = markLine("/opt/My Tools/bin/clawtrate-engine", "studio", true)!;
    expect(line).toMatch(
      / -- studio "sudo -k '\/opt\/My Tools\/bin\/clawtrate-engine' pair --mine"$/u,
    );
    // The same words as here: a POSIX shell reads those quotes too.
    expect(run(line).sudo).toEqual(["-k", "/opt/My Tools/bin/clawtrate-engine", "pair", "--mine"]);
  });
});
