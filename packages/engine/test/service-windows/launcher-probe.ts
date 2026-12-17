// Copied beside the built engine so the disposable account can run it without access to the
// checkout. Only that account can read its installed launcher and the report in its private home.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A line of Windows PowerShell that declares one call of `dll` on `$native`. */
export const native = (dll: string, name: string, returns: string, takes: string) =>
  `$native.DefinePInvokeMethod('${name}', '${dll}', 'Public, Static, PinvokeImpl', 'Standard', ${returns}, [Type[]]@(${takes}), 'Winapi', 'Unicode').SetImplementationFlags('PreserveSig')`;

/** Read the named Node process's token. A failed read must never count as unelevated. */
export const TOKEN_OF_NODE = [
  "$PSModuleAutoLoadingPreference = 'None'",
  "$ErrorActionPreference = 'Stop'",
  "$native = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Own'), 'Run').DefineDynamicModule('Own').DefineType('Native', 'Public, Class')",
  native("kernel32.dll", "OpenProcess", "[IntPtr]", "[UInt32], [Boolean], [UInt32]"),
  native(
    "advapi32.dll",
    "OpenProcessToken",
    "[Boolean]",
    "[IntPtr], [UInt32], [IntPtr].MakeByRefType()",
  ),
  native(
    "advapi32.dll",
    "GetTokenInformation",
    "[Boolean]",
    "[IntPtr], [Int32], [byte[]], [Int32], [Int32].MakeByRefType()",
  ),
  "$native = $native.CreateType()",
  "$t = [IntPtr]::Zero; $b = [byte[]]::new(4); $n = 0",
  "$p = $native::OpenProcess(0x1000, $false, [int]$env:CLAWTRATE_PID)",
  "if ($p -eq [IntPtr]::Zero -or -not $native::OpenProcessToken($p, 8, [ref]$t)) { throw 'No Node token.' }",
  "if (-not $native::GetTokenInformation($t, 20, $b, 4, [ref]$n) -or $n -ne 4) { throw 'No elevation.' }",
  "[Console]::Out.Write([Security.Principal.WindowsIdentity]::new($t).User.Value + '|' + [BitConverter]::ToInt32($b, 0))",
].join("\n");

if (import.meta.main) {
  const [mode, file, expected] = process.argv.slice(2);
  if (!file) throw new Error("Missing probe path.");
  if (mode === "child") {
    const shell = join(
      process.env.SystemRoot!,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const identity = execFileSync(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(TOKEN_OF_NODE, "utf16le").toString("base64"),
      ],
      {
        env: { SystemRoot: process.env.SystemRoot, CLAWTRATE_PID: String(process.pid) },
        windowsHide: true,
        timeout: 15_000,
        encoding: "utf8",
      },
    );
    writeFileSync(
      file,
      JSON.stringify({
        parent: process.ppid,
        identity: identity.trim(),
        names: Object.keys(process.env),
        home: process.env.HOME,
        path: process.env.PATH,
        marker: process.env.CLAWTRATE_ENGINE_SERVICE,
        execArgv: process.execArgv,
      }),
      { flag: "wx" },
    );
  } else if (mode === "launch") {
    const { CLAWTRATE_LAUNCH_WORDS: words, ...env } = process.env;
    if (!words) throw new Error("Missing launcher arguments.");
    const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (hash !== expected)
      throw new Error("The installed launcher differs from the production image.");
    const report = join(dirname(file), "launcher-probe.json");
    try {
      const child = spawnSync(file, words.split(" "), {
        env: {
          ...env,
          NODE_OPTIONS: "--invalid-if-passed-to-node",
          CLAWTRATE_ENGINE_SERVICE: "0",
          UNRELATED: "leave out",
        },
        windowsHide: true,
        stdio: "ignore",
        timeout: 30_000,
      });
      if (child.error) throw child.error;
      const seen: unknown =
        child.status === 0 ? JSON.parse(readFileSync(report, "utf8")) : undefined;
      console.log(JSON.stringify({ pid: child.pid, code: child.status, seen }));
    } finally {
      rmSync(report, { force: true });
    }
  }
}
