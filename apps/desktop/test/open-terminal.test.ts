// The file this Mac's Terminal opens with one line (`main/open-terminal.ts`), run here by `/bin/sh`
// as Terminal would, and never opened by the system.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { REMOVE_AFTER_MS, terminalFiles } from "../src/main/open-terminal.ts";

function setup(answer: () => Promise<string> = async () => "") {
  const root = join(tempDir("terminal-"), "open-terminal");
  const opened: { path: string; modes: number[]; said: string }[] = [];
  const due: { run: () => void; ms: number }[] = [];
  const files = terminalFiles({
    root,
    openPath: (path) => {
      const mode = (each: string) => statSync(each).mode & 0o777;
      opened.push({
        path,
        modes: [mode(path), mode(dirname(path)), mode(root)],
        said: execFileSync(path, { encoding: "utf8" }),
      });
      return answer();
    },
    later: (run, ms) => due.push({ run, ms }),
  });
  return { root, files, opened, due };
}

describe.skipIf(process.platform === "win32")("#4146: opening Terminal with a line", () => {
  it("#4146: the file holds the line, only this user can read or run it, and it goes a minute later", async () => {
    const { root, files, opened, due } = setup();
    expect(await files.open("printf '%s' 'a  b'")).toBe(true);
    const [{ path, modes, said }] = opened as [(typeof opened)[number]];
    expect(path.endsWith(".command")).toBe(true);
    expect(modes).toEqual([0o700, 0o700, 0o700]);
    expect(said).toBe("a  b");
    expect(existsSync(path)).toBe(true);
    expect(due.map(({ ms }) => ms)).toEqual([REMOVE_AFTER_MS]);
    due[0]!.run();
    await expect.poll(() => readdirSync(root)).toEqual([]);
  });

  it("#4146: each has a folder of its own", async () => {
    const { files, opened } = setup();
    await files.open("true");
    await files.open("true");
    expect(new Set(opened.map(({ path }) => dirname(path))).size).toBe(2);
  });

  it("#4146: one that wasn't opened is gone at once", async () => {
    for (const answer of [
      async () => "No application",
      () => Promise.reject(new Error("anything")),
    ]) {
      const { root, files, due } = setup(answer);
      expect(await files.open("true")).toBe(false);
      expect(readdirSync(root)).toEqual([]);
      expect(due).toEqual([]);
    }
  });

  it("#4146: more than one line is never written", async () => {
    const { root, files, opened } = setup();
    for (const line of ["true\ntrue", "true\rtrue", "true\0"])
      expect(await files.open(line)).toBe(false);
    expect(opened).toEqual([]);
    expect(existsSync(root)).toBe(false);
  });

  it("#4146: what an earlier launch left goes at the next start", async () => {
    const { root, files } = setup();
    files.clear();
    mkdirSync(join(root, "open-old"), { recursive: true });
    writeFileSync(join(root, "open-old", "Clawtrate.command"), "");
    files.clear();
    expect(existsSync(root)).toBe(false);
  });
});
