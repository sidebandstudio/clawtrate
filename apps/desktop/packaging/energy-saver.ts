// Build beside the app's executable, outside app.asar. Only the finished helper leaves
// the compiler's temporary directory. Neither the checkout nor the app path goes to cmd.
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const file = "ClawtrateEnergySaver.exe";

/** Compile energy-saver.c in its own directory with the installed MSVC compiler and Windows SDK. */
export async function compileEnergySaver(scratch: string): Promise<void> {
  const programFiles = process.env["ProgramFiles(x86)"];
  if (!programFiles) throw new Error("Build the Energy Saver helper on Windows.");
  const vswhere = join(programFiles, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const { stdout } = await run(
    vswhere,
    [
      "-utf8",
      "-latest",
      "-products",
      "*",
      "-version",
      "[17.0,)",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-find",
      "VC\\Auxiliary\\Build\\vcvars64.bat",
    ],
    { windowsHide: true },
  );
  const vcvars = stdout.trim();
  if (!vcvars)
    throw new Error("Install Visual Studio 2022 or later with C++ x64 tools and the Windows SDK.");

  // vcvars64 sets up the compiler and SDK in the command interpreter that runs it.
  const command =
    'call "%CLAWTRATE_VCVARS%" >nul && ' +
    `cl.exe /nologo /O2 /MT /W4 /WX /Fe:${file} energy-saver.c powrprof.lib ntdll.lib /link /machine:x64 1>&2`;
  await run("cmd.exe", ["/d", "/s", "/c", command], {
    cwd: scratch,
    env: {
      ...process.env,
      CLAWTRATE_VCVARS: vcvars,
      VSCMD_SKIP_SENDTELEMETRY: "1",
      TMP: scratch,
      TEMP: scratch,
    },
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
}

export async function buildEnergySaver(appOutDir: string): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), "energy-saver-build-"));
  try {
    await copyFile(
      join(import.meta.dirname, "win", "energy-saver.c"),
      join(scratch, "energy-saver.c"),
    );
    await compileEnergySaver(scratch);
    await mkdir(appOutDir, { recursive: true });
    await copyFile(join(scratch, file), join(appOutDir, file));
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}
