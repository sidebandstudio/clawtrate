import { spawn } from "node:child_process";
import { join } from "node:path";
import { onTestFinished } from "vitest";

/** On Windows, holds `path` open in another program that shares it as `share` says, until `release`. */
export async function heldOpen(path: string, share: "None" | "ReadWrite") {
  const program = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const script =
    "$ErrorActionPreference='Stop'\n" +
    "$f=[IO.File]::Open($env:CLAWTRATE_HELD,'Open','ReadWrite',$env:CLAWTRATE_SHARE)\n" +
    "[Console]::Out.WriteLine('held')\n" +
    "[void][Console]::In.ReadToEnd()\n" +
    "$f.Close()";
  const child = spawn(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, CLAWTRATE_HELD: path, CLAWTRATE_SHARE: share },
    windowsHide: true,
  });
  let said = "";
  child.stderr.on("data", (data: Buffer) => (said += String(data)));
  const ended = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", (error) => {
      said += error.message;
      resolve();
    });
  });
  const release = async () => {
    child.stdin.end();
    await ended;
  };
  onTestFinished(release);
  await Promise.race([
    new Promise((resolve) => child.stdout.once("data", resolve)),
    ended.then(() => {
      throw new Error(`The other program ended first: ${said}`);
    }),
  ]);
  return { release };
}
