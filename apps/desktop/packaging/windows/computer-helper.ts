// The Windows computer helper (computer-helper.c, #2880): how it is built with the Microsoft C
// compiler, and what the built file must show. No build packages it yet, and nothing starts it.
// The Windows CI job builds it from test/windows.test.ts and checks it with checkComputerHelper.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const HELPER_SOURCE = join(import.meta.dirname, "computer-helper.c");
export const HELPER_MANIFEST = join(import.meta.dirname, "computer-helper.manifest");

/** Every warning is an error; the CRT is linked in, so the helper needs no runtime DLL. */
export const COMPILE = [
  "/nologo",
  "/std:c17",
  "/W4",
  "/WX",
  "/sdl",
  "/guard:cf",
  "/O2",
  "/MT",
  "/DUNICODE",
  "/D_UNICODE",
  "/D_WIN32_WINNT=0x0A00",
  "/DWINVER=0x0A00",
];

/**
 * Address randomization with a 64-bit range, no executable data, Control Flow Guard and shadow
 * stacks, and libraries it links found only in System32 (0x800 is LOAD_LIBRARY_SEARCH_SYSTEM32).
 * The manifest asks for no elevation and for per-monitor DPI awareness (v2).
 */
export const LINK = [
  "/DYNAMICBASE",
  "/NXCOMPAT",
  "/HIGHENTROPYVA",
  "/GUARD:CF",
  "/CETCOMPAT",
  "/DEPENDENTLOADFLAG:0x800",
  "/INCREMENTAL:NO",
  "/SUBSYSTEM:CONSOLE",
  "/MANIFEST:EMBED",
  `/MANIFESTINPUT:${HELPER_MANIFEST}`,
  "/MANIFESTUAC:NO",
  "user32.lib",
  "advapi32.lib",
  "wtsapi32.lib",
  "shcore.lib",
];

/**
 * The only libraries the helper may load, all from Windows itself. None reaches the network. The
 * Windows SDK links GetDpiForMonitor to SHCORE.dll by its API set name, which Windows resolves
 * from its own table.
 */
export const HELPER_LIBRARIES = [
  "ADVAPI32.dll",
  "api-ms-win-shcore-scaling-l1-1-1.dll",
  "KERNEL32.dll",
  "USER32.dll",
  "WTSAPI32.dll",
];

/** The Visual Studio C toolchain's environment script, as vswhere finds it. Windows only. */
function vcvars(): string {
  const programs = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const vswhere = join(programs, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const install = execFileSync(
    vswhere,
    [
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-property",
      "installationPath",
    ],
    { encoding: "utf8" },
  ).trim();
  const script = join(install, "VC", "Auxiliary", "Build", "vcvars64.bat");
  if (!install || !existsSync(script))
    throw new Error("The Microsoft C compiler for x64 is not installed.");
  return script;
}

const quote = (value: string) => `"${value.replace(/"/g, "")}"`;

/** Compile one C file into `output` with the given flags. Windows only. */
export function compileWindows(
  source: string,
  output: string,
  compile: string[],
  link: string[],
): void {
  const scratch = mkdtempSync(join(tmpdir(), "computer-helper-"));
  try {
    const script = join(scratch, "build.cmd");
    const words = [...compile, quote(source), `/Fe${quote(output)}`, "/link", ...link];
    writeFileSync(
      script,
      [
        "@echo off",
        `call ${quote(vcvars())} >nul || exit /b 1`,
        `cl ${words.map((w) => (w.includes(" ") ? quote(w) : w)).join(" ")}`,
        "",
      ].join("\r\n"),
    );
    // cl writes its object file into the folder it runs in.
    const cmd = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
    execFileSync(cmd, ["/d", "/c", script], { stdio: "inherit", cwd: scratch });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function buildComputerHelper(output: string): void {
  compileWindows(HELPER_SOURCE, output, COMPILE, LINK);
}

/** What the built file says about itself, read from its PE headers. */
export interface HelperImage {
  machine: number;
  dllCharacteristics: number;
  imports: string[];
  guardFlags: number;
  dependentLoadFlags: number;
  manifest: string;
}

/** Read the few PE fields the checks need. Throws on a file that isn't a 64-bit PE image. */
export function readImage(bytes: Buffer): HelperImage {
  const pe = bytes.readUInt32LE(0x3c);
  if (bytes.readUInt32LE(pe) !== 0x4550) throw new Error("not a PE image");
  const sections = bytes.readUInt16LE(pe + 6);
  const optional = pe + 24;
  if (bytes.readUInt16LE(optional) !== 0x20b) throw new Error("not a 64-bit image");
  const table = optional + bytes.readUInt16LE(pe + 20);
  const offset = (rva: number) => {
    for (let i = 0; i < sections; i++) {
      const at = table + i * 40;
      const start = bytes.readUInt32LE(at + 12);
      const size = Math.max(bytes.readUInt32LE(at + 8), bytes.readUInt32LE(at + 16));
      if (rva >= start && rva < start + size) return rva - start + bytes.readUInt32LE(at + 20);
    }
    throw new Error(`no section holds ${rva}`);
  };
  const directory = (index: number) => ({
    rva: bytes.readUInt32LE(optional + 112 + index * 8),
    size: bytes.readUInt32LE(optional + 116 + index * 8),
  });
  const imports: string[] = [];
  const importTable = directory(1);
  if (importTable.rva)
    for (let at = offset(importTable.rva); bytes.readUInt32LE(at + 12) !== 0; at += 20) {
      const name = offset(bytes.readUInt32LE(at + 12));
      imports.push(bytes.toString("latin1", name, bytes.indexOf(0, name)));
    }
  const config = directory(10);
  const load = config.rva ? offset(config.rva) : -1;
  const loadSize = load >= 0 ? bytes.readUInt32LE(load) : 0;
  const text = bytes.toString("latin1");
  const start = text.indexOf("<assembly");
  return {
    machine: bytes.readUInt16LE(pe + 4),
    dllCharacteristics: bytes.readUInt16LE(optional + 70),
    imports: imports.sort(),
    guardFlags: loadSize >= 148 ? bytes.readUInt32LE(load + 144) : 0,
    dependentLoadFlags: loadSize >= 80 ? bytes.readUInt16LE(load + 78) : 0,
    manifest: start >= 0 ? text.slice(start, text.indexOf("</assembly>", start) + 11) : "",
  };
}

/** What is missing from a built helper. Empty when it has every protection the build asks for. */
export function checkComputerHelper(bytes: Buffer): string[] {
  const image = readImage(bytes);
  const problems: string[] = [];
  const flags: [number, string][] = [
    [0x0020, "high-entropy address randomization"],
    [0x0040, "address randomization"],
    [0x0100, "no executable data"],
    [0x4000, "Control Flow Guard"],
  ];
  for (const [bit, name] of flags)
    if (!(image.dllCharacteristics & bit)) problems.push(`no ${name}`);
  if (!(image.guardFlags & 0x100)) problems.push("no Control Flow Guard checks in the code");
  if (image.dependentLoadFlags !== 0x800)
    problems.push("linked libraries may load from outside System32");
  const libraries = image.imports.map((name) => name.toUpperCase());
  const allowed = new Set(HELPER_LIBRARIES.map((name) => name.toUpperCase()));
  for (const name of libraries) if (!allowed.has(name)) problems.push(`it loads ${name}`);
  if (!/level=["']asInvoker["']/.test(image.manifest))
    problems.push("its manifest doesn't run it as the invoker");
  if (!/uiAccess=["']false["']/.test(image.manifest))
    problems.push("its manifest doesn't turn UI access off");
  if (!/>\s*PerMonitorV2\s*</.test(image.manifest))
    problems.push("its manifest isn't per-monitor DPI aware (v2)");
  return problems;
}
