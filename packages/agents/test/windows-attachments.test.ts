// What each agent's program is handed of a person's files on Windows, opened for real: the path
// the engine copies a file to (`<home>\task-files\<task>\<file>\<safe name>`, here in a temporary
// folder of the test's whose name has a space, as a Windows account's often does), as each adapter
// passes it on. Claude Code and OpenCode read a file with Node, and Claude Code's shell on
// Windows is Git Bash; Codex runs its commands in Windows PowerShell and opens a picture's path
// itself. Each of those programs here opens the path as written and reads the same bytes. No agent
// is run. Elsewhere these are skipped.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { TurnFile } from "../src/adapter.ts";
import { turnInput } from "../src/codex/items.ts";
import { turnText } from "../src/context.ts";
import { isPicture } from "../src/files.ts";
import { isFileInside } from "../src/paths.ts";

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/**
 * Git for Windows' own bash, `bin\bash.exe` two folders above a `git.exe` on PATH. A Git Bash window
 * puts Git's own programs first on PATH, a `git.exe` a folder deeper with no bash beside it, so each
 * `git.exe` is tried in turn.
 */
function gitBash(env: NodeJS.ProcessEnv = process.env): string {
  const gits = execFileSync("where.exe", ["git.exe"], { encoding: "utf8", env })
    .split(/\r?\n/)
    .filter(Boolean);
  const bash = gits
    .map((git) => join(dirname(dirname(git)), "bin", "bash.exe"))
    .find((path) => existsSync(path));
  if (bash === undefined) throw new Error(`No Git Bash two folders above ${gits.join(", ")}`);
  return bash;
}

/** Each path's SHA-256 as each program reads the whole file at it: Node, Git Bash, PowerShell. */
function readBy(paths: readonly string[]): Record<string, string[]> {
  const node = paths.map((path) =>
    execFileSync(
      process.execPath,
      [
        "-e",
        "const b=require('node:fs').readFileSync(process.argv[1]);" +
          "process.stdout.write(require('node:crypto').createHash('sha256').update(b).digest('hex'))",
        path,
      ],
      { encoding: "utf8" },
    ),
  );
  const bash = paths.map(
    (path) =>
      execFileSync(gitBash(), ["-c", 'sha256sum < "$1"', "bash", path], {
        encoding: "utf8",
      }).split(" ")[0]!,
  );
  const powershell = execFileSync(
    join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop'\n$PSModuleAutoLoadingPreference='None'\n" +
        "$sha=[Security.Cryptography.SHA256]::Create()\n" +
        'foreach ($p in $env:CLAWTRATE_READ_PATHS -split "`n") {\n' +
        "[BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($p))).Replace('-','').ToLowerInvariant()\n" +
        "}",
    ],
    {
      env: { ...process.env, CLAWTRATE_READ_PATHS: paths.join("\n") },
      encoding: "utf8",
      windowsHide: true,
    },
  )
    .split(/\r?\n/)
    .filter(Boolean);
  return { node, bash, powershell };
}

/** The paths a turn's text names in its marked line of files, as written there. */
const namedPaths = (text: string): string[] =>
  [...text.matchAll(/ at ("(?:[^"\\]|\\.)*")/g)].map((match) => JSON.parse(match[1]!) as string);

/** A PNG's signature and header, 2 by 3 pixels, and a few bytes after: a made-up picture. */
const PICTURE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0, 0, 0, 1, 2, 3, 4]),
]);

describe.runIf(process.platform === "win32")(
  "a person's files as each agent gets them on Windows",
  () => {
    it("names a path Node, Git Bash and Windows PowerShell open whole, and Codex's picture path too", () => {
      const folder = join(realpathSync.native(tempDir("agent files ")), "task-files", "task-1");
      const files: (TurnFile & { bytes: Buffer })[] = [
        {
          name: "Plan for 2027 (final).docx",
          leaf: "plan for 2027 final.docx",
          type: "application/octet-stream",
        },
        { name: "notes.txt", leaf: "notes.txt", type: "text/plain" },
        { name: "photo.png", leaf: "photo.png", type: "image/png" },
      ].map(({ name, leaf, type }, index) => {
        const path = join(folder, `file-${index}`, leaf);
        const bytes = type === "image/png" ? PICTURE : Buffer.from(`made-up bytes of ${name}\n`);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
        return { path, name, mimeType: type, bytes };
      });
      const input = { text: "Read these", files };

      // OpenCode and Claude Code are told every file they read themselves by its path, in one line.
      const named = namedPaths(turnText(input, files));
      expect(named).toEqual(files.map((file) => file.path));
      // Codex is told the others the same way and opens the picture at its path itself.
      expect(isPicture(files[2]!)).toBe(true);
      const [words, ...pictures] = turnInput(input);
      expect(namedPaths(words?.type === "text" ? words.text : "")).toEqual(
        files.slice(0, 2).map((file) => file.path),
      );
      expect(pictures).toEqual([{ type: "localImage", path: files[2]!.path }]);

      const hashes = files.map((file) => sha256(file.bytes));
      expect(readBy(named)).toEqual({ node: hashes, bash: hashes, powershell: hashes });
      // With Git's own programs first on PATH, as in a Git Bash window, the same bash is found.
      const own = join(
        dirname(dirname(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim())),
        "bin",
      );
      expect([existsSync(join(own, "git.exe")), existsSync(join(own, "bash.exe"))]).toEqual([
        true,
        false,
      ]);
      const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
      const inGitBash = { ...process.env, [key]: `${own};${process.env[key] ?? ""}` };
      expect(gitBash(inGitBash)).toBe(gitBash());
      // Claude Code's asking mode reads each without asking: a plain file below the task's folder.
      for (const file of files) expect(isFileInside(folder, file.path)).toBe(true);
    }, 60_000);
  },
);
