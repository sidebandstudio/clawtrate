import { spawn, spawnSync } from "node:child_process";
import type * as fs from "node:fs";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type AgentAdapter, ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  addSkillFile,
  botEffectHandlers,
  BotError,
  createBot,
  createTurnRunner,
  linkBotSkills,
  listBotFiles,
  MAX_TASKLESS_LANES,
  PLACE_ENTRIES_MAX,
  listBotFolder,
  Live,
  readBotFile,
  SESSION_IDLE_MS,
  readBot,
  writeBot,
  writeBotFile,
  type SkillCalls,
  type ToolGrants,
} from "../../src/index.ts";
import {
  type Lacking,
  type Made,
  makeJunctions,
  readAnswer,
  type SeenId,
} from "../../src/bots/junctions.ts";
import { readScan } from "../../src/bots/scan.ts";
import { linkSkills } from "../../src/bots/skills.ts";
import { BOT_WORK_POOLS } from "../../src/bots/work.ts";
import { readSkills } from "../../src/bots/learned.ts";
import {
  BOT_FILE_MAX_BYTES,
  SKILL_LINES_A_TURN,
  type SkillInventory,
} from "../../src/wire/frames.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "../helpers.ts";
import { manualClock, owner, serve, type Frame } from "../socket.ts";

// Observe the actual descriptors used by the inventory, including calls within a file helper.
interface Probe {
  refuseReference?: boolean;
  opened?: (stat: fs.Stats) => void;
  read?: (stat: fs.Stats) => void;
  listed?: (dir: fs.Dir) => void;
  beforeOpen?: (path: string) => void;
  beforeList?: () => void;
  afterStat?: (path: string, stat: fs.Stats | fs.BigIntStats) => void;
}
const probe = vi.hoisted(() => ({ current: undefined as Probe | undefined }));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  const wrapped: Record<string, unknown> = { ...actual };
  for (const key of [
    "openSync",
    "opendirSync",
    "readSync",
    "readFileSync",
    "lstatSync",
    "readdirSync",
  ] as const) {
    const run = actual[key] as (...args: unknown[]) => unknown;
    wrapped[key] = (...args: unknown[]) => {
      const check = probe.current;
      if (!check) return run(...args);
      if (check.refuseReference && /^\/(?:\.vol|proc\/self\/fd)\//.test(String(args[0])))
        throw new Error("No directory reference");
      if (key === "openSync") check.beforeOpen?.(String(args[0]));
      if (key === "opendirSync") check.beforeList?.();
      const result = run(...args);
      const target = args[0] as number | string;
      if (key === "openSync") check.opened?.(actual.fstatSync(result as number));
      if (key === "readSync" || key === "readFileSync")
        check.read?.(
          typeof target === "number" ? actual.fstatSync(target) : actual.statSync(target),
        );
      if (key === "opendirSync" || key === "readdirSync") {
        check.opened?.(actual.statSync(String(target)));
        if (key === "opendirSync") check.listed?.(result as fs.Dir);
      }
      if (key === "lstatSync")
        check.afterStat?.(String(target), result as fs.Stats | fs.BigIntStats);
      return result;
    };
  }
  return { ...wrapped, default: wrapped };
});

async function observe<T>(read: () => Promise<T>, check: Probe) {
  probe.current = check;
  try {
    return await read();
  } finally {
    probe.current = undefined;
  }
}

const PLACES = [".claude/skills", ".agents/skills"];
// The engine's own calls but for the listing, which some tests stand in for.
const SYSTEM: Partial<SkillCalls> = { list: (path) => readdirSync(path) };

const SOURCE = readFileSync(new URL("../../src/bots/skills.ts", import.meta.url), "utf8");
const HELPER = readFileSync(new URL("../../src/bots/junctions.ts", import.meta.url), "utf8");

/** What each module may give the skills code: the names it uses today, none renamed. */
const ALLOWED_IMPORTS: Record<string, string[]> = {
  "node:fs": [
    "type BigIntStats",
    "lstatSync",
    "mkdirSync",
    "opendirSync",
    "readlinkSync",
    "symlinkSync",
  ],
  "node:path": ["isAbsolute", "join", "resolve"],
  "./files.ts": ["BotError", "codeOf", "isOwnName"],
  "./junctions.ts": ["makeJunctions", "type Lacking", "type LinkFrom", "type Made", "type SeenId"],
  "./scan.ts": ["scanPlaces", "type LinkRead", "type PlaceRead"],
};

/**
 * What the Windows helper's code may import: a program's start, a real path, and a path's join and
 * resolve.
 */
const HELPER_IMPORTS: Record<string, string[]> = {
  "node:child_process": ["spawn"],
  "node:fs": ["realpathSync"],
  "node:path": ["join", "resolve"],
};

/**
 * How the helper's script may open a folder, after its access and sharing: the bot's folder, open
 * only; a place's folder, open only, or for one that was missing, open or make; a junction's
 * target, the folders on its way and its own, open only; and a junction's new folder, made only
 * where nothing is, marked to go when its handle closes.
 */
const HELPER_OPENS = [
  "1 0x00200021",
  "$(if ($word[$at + 1] -eq '-') { 3 } else { 1 }) 0x00200021",
  "1 0x00200021",
  "1 0x00200021",
  "2 0x00201021",
];

/** The helper's start, its whitespace as one space: by the system's own path, with no more. */
const HELPER_START =
  'join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ARGS, { ' +
  "env: { SystemRoot: root, CLAWTRATE_SKILL_BOT: bot },";
const HELPER_ARGS =
  'const ARGS = [ "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", ' +
  'Buffer.from(SCRIPT.replace(/^[ \\t]*#.*\\n|^[ \\t]+/gm, ""), "utf16le").toString("base64"), ];';

/** The only calls the helper's script declares, all of Windows' own ntdll. */
const HELPER_CALLS = [
  "NtCreateFile",
  "NtFsControlFile",
  "NtSetInformationFile",
  "NtQueryInformationFile",
  "NtQueryVolumeInformationFile",
  "NtClose",
];

/** Each call of `name` in `code`, by its arguments as written, nested brackets kept. */
function callsOf(code: string, name: string): string[] {
  const found: string[] = [];
  for (const match of code.matchAll(new RegExp(`(?<![.\\w])${name}\\s*\\(`, "g"))) {
    let depth = 1;
    let at = (match.index ?? 0) + match[0].length;
    const from = at;
    for (; at < code.length && depth > 0; at++) {
      if (code[at] === "(") depth += 1;
      if (code[at] === ")") depth -= 1;
    }
    found.push(code.slice(from, at - 1));
  }
  return found;
}

/** A source without its comments. */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** What `code` imports that `allowed` does not list: another module or name, or a loaded one. */
function importProblems(code: string, allowed: Record<string, string[]>): string[] {
  const problems: string[] = [];
  const imports = [...code.matchAll(/^\s*import\s+([\s\S]*?)\s+from\s+"([^"]+)";?/gm)];
  const allImports = code.match(/^\s*import\b/gm)?.length ?? 0;
  if (imports.length !== allImports) problems.push("an import that is not read as one");
  for (const [, what, from] of imports) {
    const names = /^\{([\s\S]*)\}$/.exec((what as string).trim())?.[1];
    const listed = allowed[from as string];
    if (listed === undefined || names === undefined) {
      problems.push(`import ${what} from ${from}`);
      continue;
    }
    for (const name of names.split(",").map((each) => each.trim().replace(/\s+/g, " "))) {
      if (name !== "" && !listed.includes(name)) problems.push(`${name} from ${from}`);
    }
  }
  if (/\brequire\s*\(|\bimport\s*\(|process\.binding/.test(code)) problems.push("a loaded module");
  return problems;
}

/**
 * What in the skills code's source is not on the list: an import from another module, of another
 * name, renamed or whole; a `require` or a dynamic import; a call of `walk` whose last argument is
 * not the literal `false`; any open.
 */
function scanSkillsSource(source: string): string[] {
  const code = withoutComments(source);
  const problems = importProblems(code, ALLOWED_IMPORTS);
  for (const args of callsOf(code, "walk")) {
    if (!/,\s*false\s*$/.test(args)) problems.push(`walk(${args})`);
  }
  for (const args of callsOf(code, "openSync")) problems.push(`openSync(${args})`);
  return problems;
}

/**
 * What in the Windows helper's source is not on its list: an import but its own; a program started
 * but Windows PowerShell, from the folder the kernel names, with its fixed arguments and an
 * environment of two names; anything read from this process's environment; a script that is not
 * fixed text; an execution policy named; and in its script, a call declared but the ones listed, a
 * cmdlet, a .NET file call, an open other than the ones read here, an open that could replace
 * what is there or that lets another program rename or remove what it holds, a removal by name, ids
 * compared but whole, or a change to any handle's file but the new folder's own: set as a junction
 * and its mark to go taken off.
 */
function scanHelperSource(source: string): string[] {
  const script = /String\.raw`([\s\S]*?)`;/.exec(source)?.[1] ?? "";
  const code = withoutComments(source.replace(script, ""));
  const flat = code.replace(/\s+/g, " ");
  const problems = importProblems(code, HELPER_IMPORTS);
  const starts = callsOf(code, "spawn").map((args) => args.replace(/\s+/g, " "));
  if (starts.length !== 1 || !starts[0]?.startsWith(HELPER_START)) {
    problems.push(`spawn(${starts.join("), spawn(")})`);
  }
  if (!flat.includes(HELPER_ARGS)) problems.push("other arguments");
  if (!flat.includes('const SYSTEM_ROOT = "\\\\\\\\?\\\\GLOBALROOT\\\\SystemRoot";')) {
    problems.push("another system folder");
  }
  const roots = callsOf(code, "realpathSync.native");
  if (roots.length !== 1 || roots[0] !== "SYSTEM_ROOT") problems.push("another real path");
  if (/process\.env/.test(code)) problems.push("this process's environment");
  if (script.includes("${") || (source.match(/String\.raw`/g)?.length ?? 0) !== 1) {
    problems.push("a script that is not fixed text");
  }
  if (/ExecutionPolicy|Bypass/i.test(source)) problems.push("an execution policy");
  for (const [, name] of script.matchAll(/@\('(\w+)', @\(/g)) {
    if (!HELPER_CALLS.includes(name as string)) problems.push(`a call of ${name}`);
  }
  for (const [cmdlet] of script.matchAll(/\b[A-Z][a-z]+-[A-Z][A-Za-z]+\b/g)) {
    problems.push(`a cmdlet, ${cmdlet}`);
  }
  if (/\[(System\.)?IO\./.test(script)) problems.push("a .NET file call");
  const opens = [...script.matchAll(/^.*\bOpen (?!\[).*$/gm)].map(([line]) => line.trim());
  const ways = opens.map((line) => / 0x[0-9A-F]{8} [037] (.+)$/.exec(line)?.[1] ?? line);
  if ([...ways].sort().join("\n") !== [...HELPER_OPENS].sort().join("\n")) {
    problems.push(`opens: ${opens.join(" | ")}`);
  }
  // Every folder it holds, the bot's own included, shared for reading and writing at most.
  if (opens.some((line) => / 0x[0-9A-F]{8} 7 /.test(line)))
    problems.push("an open sharing removal");
  if (script.split("0x00201021").length !== 2) problems.push("another folder marked to go");
  // A folder's ids are compared whole, as 64-bit integers: as doubles, two past 2^53 are one.
  const flatScript = script.replace(/\s+/g, " ");
  for (const compare of [
    "$serial = [UInt64][BitConverter]::ToUInt32($volume, 8)",
    "$file = [BitConverter]::ToUInt64($index, 0)",
    "return ($serial -eq [UInt64]::Parse($dev)) -and ($file -eq [UInt64]::Parse($ino))",
  ]) {
    if (!flatScript.includes(compare)) problems.push("ids compared otherwise");
  }
  const sets = callsOf(script, "NtSetInformationFile");
  if (
    sets.length !== 1 ||
    sets[0] !== "$made[1], $io, [BitConverter]::GetBytes([UInt32]8), 4, 64"
  ) {
    problems.push(`NtSetInformationFile(${sets.join("), NtSetInformationFile(")})`);
  }
  const controls = callsOf(script, "NtFsControlFile");
  if (controls.length !== 1 || !/^\$made\[1\], [\s\S]*\b0x000900A4,/.test(controls[0] ?? "")) {
    problems.push(`NtFsControlFile(${controls.join("), NtFsControlFile(")})`);
  }
  return problems;
}

const SCAN = readFileSync(new URL("../../src/bots/scan.ts", import.meta.url), "utf8");

/** What the places script's code may import: one way to start a program, a real path, a join. */
const SCAN_IMPORTS: Record<string, string[]> = {
  "node:child_process": ["spawn"],
  "node:fs": ["realpathSync"],
  "node:path": ["join"],
  "./junctions.ts": ["type SeenId"],
};

/** The only calls the places script declares, all of Windows' own ntdll. */
const SCAN_CALLS = [
  "NtCreateFile",
  "NtQueryDirectoryFile",
  "NtFsControlFile",
  "NtQueryInformationFile",
  "NtQueryVolumeInformationFile",
  "NtClose",
];

/**
 * What in the places script's source is not on its list: an import but its own; a program started
 * but Windows PowerShell, from the folder the kernel names, with its fixed arguments and an
 * environment of two names; anything read from this process's environment; a script that is not
 * fixed text; an execution policy named; and in its script, a call declared but the ones listed, a
 * cmdlet, a .NET file call, an open that could write, make, replace or remove anything, that follows
 * a link, or that lets another program rename or remove what it holds, a file system control but
 * the read of a link's target, any change to a file, or ids compared but whole.
 */
function scanPlacesSource(source: string): string[] {
  const script = /String\.raw`([\s\S]*?)`;/.exec(source)?.[1] ?? "";
  const code = withoutComments(source.replace(script, ""));
  const flat = code.replace(/\s+/g, " ");
  const problems = importProblems(code, SCAN_IMPORTS);
  const starts = [...callsOf(code, "spawn"), ...callsOf(code, "spawnSync")].map((args) =>
    args.replace(/\s+/g, " "),
  );
  const start = "path, ARGS, { env: { SystemRoot: root, CLAWTRATE_SKILL_BOT: bot },";
  if (starts.length !== 1 || !starts.every((args) => args.startsWith(start))) {
    problems.push(`starts: ${starts.join(" | ")}`);
  }
  if (!flat.includes('join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")')) {
    problems.push("another program");
  }
  if (!flat.includes(HELPER_ARGS)) problems.push("other arguments");
  if (!flat.includes('const SYSTEM_ROOT = "\\\\\\\\?\\\\GLOBALROOT\\\\SystemRoot";')) {
    problems.push("another system folder");
  }
  const roots = callsOf(code, "realpathSync.native");
  if (roots.length !== 1 || roots[0] !== "SYSTEM_ROOT") problems.push("another real path");
  if (/process\.env/.test(code)) problems.push("this process's environment");
  if (script.includes("${") || (source.match(/String\.raw`/g)?.length ?? 0) !== 1) {
    problems.push("a script that is not fixed text");
  }
  if (/ExecutionPolicy|Bypass/i.test(source)) problems.push("an execution policy");
  for (const [, name] of script.matchAll(/@\('(\w+)', @\(/g)) {
    if (!SCAN_CALLS.includes(name as string)) problems.push(`a call of ${name}`);
  }
  for (const [cmdlet] of script.matchAll(/\b[A-Z][a-z]+-[A-Z][A-Za-z]+\b/g)) {
    problems.push(`a cmdlet, ${cmdlet}`);
  }
  if (/\[(System\.)?IO\./.test(script)) problems.push("a .NET file call");
  // Every open is to pass through, read attributes and list (SYNCHRONIZE, FILE_TRAVERSE,
  // FILE_READ_ATTRIBUTES, FILE_LIST_DIRECTORY at most), shared for reading and writing only, of what
  // is there (FILE_OPEN), as itself (FILE_OPEN_REPARSE_POINT), never marked to go.
  const opens = [...script.matchAll(/^.*\bOpen (?!\[).*$/gm)].map(([line]) => line.trim());
  const holds = [...script.matchAll(/^.*\bHold \$.*$/gm)].map(([line]) => line.trim());
  if (opens.length !== 2 || holds.length !== 3) problems.push("other opens");
  for (const line of opens) {
    if (!/ (0x001000A0|\$access) 3 1 0x0020002[01]$/.test(line)) problems.push(`open: ${line}`);
  }
  for (const line of holds) {
    if (!/ 0x001000A[01]$/.test(line)) problems.push(`hold: ${line}`);
  }
  const controls = callsOf(script, "NtFsControlFile");
  if (controls.length !== 1 || !/\b0x000900A8,/.test(controls[0] ?? "")) {
    problems.push(`NtFsControlFile(${controls.join("), NtFsControlFile(")})`);
  }
  const flatScript = script.replace(/\s+/g, " ");
  for (const compare of [
    "$serial = [UInt64][BitConverter]::ToUInt32($volume, 8)",
    "$file = [BitConverter]::ToUInt64($index, 0)",
    "return ($serial -eq [UInt64]::Parse($dev)) -and ($file -eq [UInt64]::Parse($ino))",
  ]) {
    if (!flatScript.includes(compare)) problems.push("ids compared otherwise");
  }
  return problems;
}

/** What a folder holds: each plain file by its path and text, each folder and link by its path. */
function contentsOf(folder: string): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (at: string, path: string) => {
    for (const name of readdirSync(at)) {
      const entry = lstatSync(join(at, name));
      const below = `${path}/${name}`;
      if (entry.isSymbolicLink()) found.set(below, `link ${readlinkSync(join(at, name))}`);
      else if (entry.isDirectory()) {
        found.set(below, "folder");
        visit(join(at, name), below);
      } else found.set(below, `file ${readFileSync(join(at, name), "utf8")}`);
    }
  };
  visit(folder, "");
  return found;
}

/**
 * Throws unless `folder` holds what `before` held, as it was. A race may only have added an empty
 * folder or a link (the module's two leftovers); anything else added, changed or gone fails.
 */
function onlyLeftovers(before: Map<string, string>, folder: string): string[] {
  const after = contentsOf(folder);
  for (const [path, what] of before) expect(after.get(path), path).toBe(what);
  const added = [...after].filter(([path]) => !before.has(path));
  // A folder made by the race may hold links the race made in it too.
  const leftoverAt = (path: string): boolean => {
    const what = after.get(path) ?? "";
    if (what.startsWith("link ")) return true;
    return (
      what === "folder" &&
      readdirSync(join(folder, path)).every((name) => leftoverAt(`${path}/${name}`))
    );
  };
  for (const [path, what] of added) {
    const leftover = leftoverAt(path);
    expect(leftover, `${path} is ${what}`).toBe(true);
  }
  return added.map(([path]) => path);
}

/** A bot with the skills `skills` and, beside the bots root, a folder nothing may change. */
function setUp(skills: string[] = ["alpha", "beta"]) {
  const parent = tempDir("bot-skills-");
  const root = join(parent, "bots");
  const outside = join(parent, "outside");
  mkdirSync(root);
  mkdirSync(join(outside, "elsewhere"), { recursive: true });
  writeFileSync(join(outside, "elsewhere", "SKILL.md"), "not the bot's");
  writeFileSync(join(outside, "alpha"), "a file outside, at a skill's name");
  const { id } = createBot(root, { name: "Ada", job: "Job.", agent: "codex" });
  const folder = join(root, id);
  for (const name of skills) addSkill(root, id, name);
  const before = contentsOf(outside);
  onTestFinished(() => expect(contentsOf(outside)).toEqual(before));
  return { root, id, folder, outside };
}

const addSkill = (root: string, id: string, name: string, text = `# ${name}\n`) =>
  addSkillFile(root, id, ["skills", name, "SKILL.md"], new TextEncoder().encode(text));

/** A folder holding a `SKILL.md`, as an agent writes one where its program looks. */
function agentSkill(at: string, text = "the agent's\n"): void {
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "SKILL.md"), text);
}

/**
 * The target of the link at `path`. On Windows the engine's link is a junction, which holds the
 * whole path it points at: one inside the bot's folder is given from the link's own folder, with
 * `/`, as the engine writes the target elsewhere.
 */
const linkAt = (folder: string, path: string): string | undefined => {
  try {
    const at = join(folder, path);
    if (!lstatSync(at).isSymbolicLink()) return undefined;
    const target = readlinkSync(at);
    if (process.platform !== "win32" || !target.startsWith(`${folder}\\`)) return target;
    return relative(dirname(at), target).replaceAll("\\", "/");
  } catch {
    return undefined;
  }
};

const shape = (left: { reason: string; name: string | null; path: string }[]) =>
  left.map(({ reason, name, path }) => [reason, name, path]).sort();

const refusal = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof BotError) return error.code;
    throw error;
  }
  return undefined;
};

describe("the module that links a bot's skills", () => {
  it("imports only what it reads with, and makes folders and links", () => {
    expect(scanSkillsSource(SOURCE)).toEqual([]);
  });

  it("starts only Windows PowerShell for Windows, with a script that only makes and holds", () => {
    expect(scanHelperSource(HELPER)).toEqual([]);
    const script = /String\.raw`([\s\S]*?)`;/.exec(HELPER)?.[1] as string;
    const spellings: [string, string][] = [
      [
        'import { spawn } from "node:child_process";',
        'import { spawnSync } from "node:child_process";',
      ],
      ['child = spawn(join(root, "System32"', 'child = spawn(join("C:\\\\Tools", "System32"'],
      [
        "env: { SystemRoot: root, CLAWTRATE_SKILL_BOT: bot }",
        "env: { ...process.env, CLAWTRATE_SKILL_BOT: bot }",
      ],
      [
        "root = realpathSync.native(SYSTEM_ROOT);",
        'root = process.env.SystemRoot ?? "C:\\\\Windows";',
      ],
      ['"-NonInteractive",', '"-NonInteractive",\n  "-ExecutionPolicy",\n  "Bypass",'],
      ["$bot = $env:CLAWTRATE_SKILL_BOT", "$bot = '${process.cwd()}'"],
      ["@('NtClose', @($P))", "@('NtClose', @($P)),\n    @('NtDeleteFile', @($P))"],
      ["$null = $Nt::NtClose($top)", "Remove-Item -LiteralPath $bot\n$null = $Nt::NtClose($top)"],
      ["$null = $Nt::NtClose($top)", "[IO.Directory]::Delete($bot)\n$null = $Nt::NtClose($top)"],
      ["$made = Open $parent $name 0x00110182 0 2", "$made = Open $parent $name 0x00110182 0 5"],
      [
        "$null = $Nt::NtClose($top)",
        "$top2 = Open $top 'x' 0x00110182 0 1 0x00200021\n$null = $Nt::NtClose($top)",
      ],
      ["{ 3 } else { 1 }) 0x00200021", "{ 3 } else { 1 }) 0x00201021"],
      ["$Nt::NtSetInformationFile($made[1], $io", "$Nt::NtSetInformationFile($parent, $io"],
      ["[BitConverter]::GetBytes([UInt32]8), 4, 64", "[byte[]]@(1), 1, 13"],
      ["0x000900A4, $data", "0x000900AC, $data"],
      ["-eq [UInt64]::Parse($ino)", "-eq [double]::Parse($ino)"],
      ["0x001000A0 3 1 0x00200021", "0x00100080 7 1 0x00200021"],
      // A junction's target opened through a link, or shared for removal.
      [
        "Open $source $name 0x001000A0 3 1 0x00200021",
        "Open $source $name 0x001000A0 3 1 0x00000021",
      ],
      ["Open $source $steps[$at] 0x001000A0 3 1", "Open $source $steps[$at] 0x001000A0 7 1"],
    ];
    for (const [from, to] of spellings) {
      expect(HELPER.includes(from) || script.includes(from), from).toBe(true);
      expect(scanHelperSource(HELPER.replace(from, to)), to).not.toEqual([]);
    }
  });

  it("reads the Windows helper's answer only as the script gives one, ended by done", () => {
    const places: Lacking[] = [
      {
        parts: [".claude", "skills"],
        seen: [null, null],
        links: [
          { from: "skills", name: "alpha", source: [] },
          { from: "skills", name: "beta", source: [] },
        ],
      },
      {
        parts: [".agents", "skills"],
        seen: [null, null],
        links: [{ from: "skills", name: "alpha", source: [] }],
      },
    ];
    const lines = (...each: string[]) => [...each, ""].join("\r\n");
    const stopped = { made: [], taken: [], stopped: true };
    expect(readAnswer(lines("made 0 alpha", "taken 0 beta", "place 1", "done"), places)).toEqual([
      { made: ["alpha"], taken: ["beta"], stopped: false },
      stopped,
    ]);
    expect(readAnswer(lines("made 0 alpha", "place 0", "made 1 alpha", "done"), places)).toEqual([
      { made: ["alpha"], taken: [], stopped: true },
      { made: ["alpha"], taken: [], stopped: false },
    ]);
    // A link whose target was not the folder seen: answered, nothing made.
    expect(
      readAnswer(lines("changed 0 alpha", "taken 0 beta", "made 1 alpha", "done"), places),
    ).toEqual([
      { made: [], taken: ["beta"], stopped: false },
      { made: ["alpha"], taken: [], stopped: false },
    ]);
    expect(readAnswer(lines("bot", "done"), places)).toEqual([stopped, stopped]);
    expect(readAnswer(lines("place 1", "place 0", "done"), places)).toEqual([stopped, stopped]);
    for (const answer of [
      // A link with no outcome, in a place that did not stop.
      lines("done"),
      lines("made 0 alpha", "done"),
      lines("made 0 alpha", "taken 0 beta", "done"),
      lines("place 1", "made 0 alpha", "done"),
      lines("place 0", "done"),
      lines("made 0 alpha"),
      lines("made 0 alpha", "done", "made 1 alpha"),
      "made 0 alpha\r\ndone",
      "made 0 alpha\ndone\n",
      lines("", "done"),
      lines("made 2 alpha", "done"),
      lines("made 0 gamma", "done"),
      lines("made 1 beta", "done"),
      lines("made 0 alpha", "made 0 alpha", "done"),
      lines("made 0 alpha", "taken 0 alpha", "done"),
      lines("changed 0 alpha", "made 0 alpha", "taken 0 beta", "done"),
      lines("changed 0 gamma", "taken 0 beta", "made 0 alpha", "done"),
      lines("Changed 0 alpha", "taken 0 beta", "done"),
      lines("made 0 alpha extra", "done"),
      lines("made 00 alpha", "done"),
      lines("made -1 alpha", "done"),
      lines("made 0x0 alpha", "done"),
      lines("Made 0 alpha", "done"),
      lines("moved 0 alpha", "done"),
      lines("place 0 alpha", "done"),
      lines("bot 0", "done"),
    ]) {
      expect(readAnswer(answer, places), JSON.stringify(answer)).toBeUndefined();
    }
  });

  it("reads a bot's places only in Windows PowerShell, with a script that only reads and holds", () => {
    expect(scanPlacesSource(SCAN)).toEqual([]);
    const script = /String\.raw`([\s\S]*?)`;/.exec(SCAN)?.[1] as string;
    const spellings: [string, string][] = [
      [
        'import { realpathSync } from "node:fs";',
        'import { realpathSync, rmSync } from "node:fs";',
      ],
      ["env: { SystemRoot: root, CLAWTRATE_SKILL_BOT: bot }", "env: { ...process.env }"],
      ['"-NonInteractive",', '"-NonInteractive",\n  "-ExecutionPolicy",\n  "Bypass",'],
      ["@('NtClose', @($P))", "@('NtClose', @($P)),\n    @('NtSetInformationFile', @($P))"],
      ["$out.WriteLine('done')", "Remove-Item -LiteralPath $bot\n$out.WriteLine('done')"],
      ["$out.WriteLine('done')", "[IO.Directory]::Delete($bot)\n$out.WriteLine('done')"],
      // An open that follows a link, shares removal, makes or writes, or is marked to go.
      ["$access 3 1 0x00200020", "$access 3 1 0x00000020"],
      ["$access 3 1 0x00200020", "$access 7 1 0x00200020"],
      ["$access 3 1 0x00200020", "$access 3 3 0x00200020"],
      ["$access 3 1 0x00200020", "$access 3 1 0x00201020"],
      ["0x001000A0 3 1 0x00200021", "0x00110182 3 1 0x00200021"],
      ["Hold $folder $name 0x001000A0", "Hold $folder $name 0x00110182"],
      ["0x000900A8,", "0x000900A4,"],
      ["-eq [UInt64]::Parse($ino)", "-eq [double]::Parse($ino)"],
    ];
    for (const [from, to] of spellings) {
      expect(SCAN.includes(from) || script.includes(from), from).toBe(true);
      expect(scanPlacesSource(SCAN.replace(from, to)), to).not.toEqual([]);
    }
  });

  it("reads the places script's answer only as the script gives one, ended by done", () => {
    const word = (text: string) => Buffer.from(text, "utf16le").toString("base64");
    const link = (name: string, parts: string[], kinds: string) =>
      `link 0 ${word(name)} 2684354563 ${word(`\\??\\C:\\bot\\${parts.join("\\")}`)} ` +
      `p${word(parts.join("\\"))} ${kinds}`;
    const lines = (...each: string[]) => [...each, "done", ""].join("\r\n");
    const alpha = {
      name: "alpha",
      tag: 2684354563,
      target: "\\??\\C:\\bot\\skills\\alpha",
      parts: ["skills", "alpha"],
    };
    expect(
      readScan(
        lines("place 0 read", link("alpha", ["skills", "alpha"], "dir,dir"), "place 1 none"),
        2,
      ),
    ).toEqual([{ state: "read", links: [{ ...alpha, kinds: ["dir", "dir"] }] }, { state: "none" }]);
    // Walks that end: nothing there, a link, a file as the last part, or before nothing there.
    for (const kinds of ["none", "dir,link", "dir,file", "file,none", "dir,bad"]) {
      const read = readScan(
        lines("place 0 read", link("alpha", ["skills", "alpha"], kinds), "place 1 more"),
        2,
      );
      expect(read?.[0], kinds).toEqual({
        state: "read",
        links: [{ ...alpha, kinds: kinds.split(",") }],
      });
    }
    // A link it could not read leaves its place unread.
    expect(readScan(lines("place 0 read", `unread 0 ${word("x")}`, "place 1 link"), 2)).toEqual([
      { state: "bad" },
      { state: "link" },
    ]);
    // A target that names no parts inside, walked nowhere.
    expect(
      readScan(
        lines(
          "place 0 read",
          `link 0 ${word("out")} 2684354563 ${word("C:\\x")} - -`,
          "place 1 bad",
        ),
        2,
      )?.[0],
    ).toEqual({
      state: "read",
      links: [{ name: "out", tag: 2684354563, target: "C:\\x", parts: null, kinds: [] }],
    });
    for (const answer of [
      lines("bot"),
      lines("place 0 read"),
      lines("place 1 none", "place 0 none"),
      lines("place 0 none", "place 1 none", "place 2 none"),
      "place 0 none\r\nplace 1 none\r\n",
      "place 0 none\nplace 1 none\ndone\n",
      lines("place 0 sideways", "place 1 none"),
      lines("place 0 none", link("alpha", ["skills", "alpha"], "dir,dir"), "place 1 none"),
      lines("place 0 read", "place 1 none", link("alpha", ["skills", "alpha"], "dir,dir")),
      lines("place 0 read", link("alpha", ["skills", "alpha"], "dir"), "place 1 none"),
      lines("place 0 read", link("alpha", ["skills", "alpha"], "dir,dir,dir"), "place 1 none"),
      lines("place 0 read", link("alpha", ["skills", "alpha"], "none,dir"), "place 1 none"),
      lines("place 0 read", link("alpha", ["skills", "alpha"], "file,dir"), "place 1 none"),
      lines("place 0 read", link("alpha", ["skills", "alpha"], "dir,file,none"), "place 1 none"),
      lines("place 0 read", link("alpha", ["skills", "alpha"], "dir,moved"), "place 1 none"),
      lines("place 0 read", `link 0 !! 2684354563 - - -`, "place 1 none"),
      lines("place 0 read", `link 0 ${word("a")} 2684354563 - - none`, "place 1 none"),
      lines("place 0 read", `link 0 ${word("a")} -1 - - -`, "place 1 none"),
      lines("place 0 read", `link 0 ${word("a")} 2684354563 - ${word("x")} -`, "place 1 none"),
      lines("place 0 read", `unread 0`, "place 1 none"),
      lines("place 00 none", "place 1 none"),
    ]) {
      expect(readScan(answer, 2), JSON.stringify(answer)).toBeUndefined();
    }
  });

  it("fails on each harmful spelling put into a copy of its source", () => {
    const spellings = [
      'import * as fs from "node:fs";\nfs.unlinkSync("x");',
      'import { rmSync as clear } from "fs";',
      'import { writeFile as put } from "./files.ts";',
      "walk(folder, parts, make);",
      'import { renameSync as move } from "node:fs";',
      'openSync(path, "w");',
      "openSync(path, constants.O_RDONLY | 0x10000000 | constants.O_CREAT);",
    ];
    for (const spelling of spellings) {
      expect(scanSkillsSource(`${SOURCE}\n${spelling}\n`), spelling).not.toEqual([]);
    }
  });
});

describe("a bot's skills where its agent finds them", () => {
  it("links each skill in both places and keeps them across an agent change", async () => {
    const { root, id, folder } = setUp();
    expect(await linkBotSkills(root, id)).toEqual([]);
    for (const place of PLACES) {
      expect(linkAt(folder, `${place}/alpha`)).toBe("../../skills/alpha");
      expect(linkAt(folder, `${place}/beta`)).toBe("../../skills/beta");
      expect(readFileSync(join(folder, place, "alpha", "SKILL.md"), "utf8")).toBe("# alpha\n");
    }
    const seen = lstatSync(join(folder, ".claude/skills/alpha")).ino;
    await linkBotSkills(root, id);
    expect(lstatSync(join(folder, ".claude/skills/alpha")).ino).toBe(seen);
    addSkill(root, id, "gamma");
    writeBot(root, id, { ...readBot(root, id), agent: "claude" });
    await linkBotSkills(root, id);
    for (const place of PLACES) {
      expect(readdirSync(join(folder, place)).sort()).toEqual(["alpha", "beta", "gamma"]);
    }
    const listed = await listBotFolder(root, id, ".claude/skills", null, 10);
    expect(listed.entries.every((entry) => entry.engine)).toBe(true);
  });

  it("leaves a link whose skill is gone, and says nothing of it", async () => {
    const { root, id, folder } = setUp();
    await linkBotSkills(root, id);
    rmSync(join(folder, "skills", "beta"), { recursive: true });
    expect(await linkBotSkills(root, id)).toEqual([]);
    for (const place of PLACES) expect(linkAt(folder, `${place}/beta`)).toBe("../../skills/beta");
    // The skill back under that name: the link is right again.
    addSkill(root, id, "beta");
    expect(readFileSync(join(folder, ".agents/skills/beta/SKILL.md"), "utf8")).toBe("# beta\n");
  });

  it("makes a folder's link while its skill is gone for a moment, which opens once it is back", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    // The skill goes after `skills/` was read, as the place is listed before its links are made.
    const away: Partial<SkillCalls> = {
      list: (path, max) => {
        if (path === join(folder, ".claude", "skills")) {
          rmSync(join(folder, "skills", "alpha"), { recursive: true });
        }
        return readdirSync(path).slice(0, max);
      },
    };
    expect(await linkSkills(folder, away)).toEqual([]);
    addSkill(root, id, "alpha");
    for (const place of PLACES) {
      expect(readdirSync(join(folder, place, "alpha")), place).toEqual(["SKILL.md"]);
    }
  });

  it("leaves a link to elsewhere at a skill's name, says so, and leaves one at another name alone", async () => {
    const { root, id, folder, outside } = setUp();
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    symlinkSync(join(outside, "elsewhere"), join(place, "alpha"));
    symlinkSync(join(outside, "elsewhere"), join(place, "other"));
    expect(shape(await linkBotSkills(root, id))).toEqual([
      ["in-the-way", "alpha", ".claude/skills/alpha"],
    ]);
    expect(linkAt(folder, ".claude/skills/alpha")).toBe(join(outside, "elsewhere"));
    expect(linkAt(folder, ".claude/skills/other")).toBe(join(outside, "elsewhere"));
  });

  it("leaves a folder or a file at a skill's name as it is, and says so", async () => {
    const { root, id, folder } = setUp(["alpha", "beta", "gamma"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(join(place, "alpha"), { recursive: true });
    writeFileSync(join(place, "alpha", "notes.md"), "the agent's notes");
    writeFileSync(join(place, "beta"), "a file");
    expect(shape(await linkBotSkills(root, id))).toEqual([
      ["in-the-way", "alpha", ".claude/skills/alpha"],
      ["in-the-way", "beta", ".claude/skills/beta"],
    ]);
    expect(readFileSync(join(place, "alpha", "notes.md"), "utf8")).toBe("the agent's notes");
    expect(readFileSync(join(place, "beta"), "utf8")).toBe("a file");
    expect(linkAt(folder, ".claude/skills/gamma")).toBe("../../skills/gamma");
  });

  it("makes no place for a bot with no skills", async () => {
    const { root, id, folder } = setUp([]);
    expect(await linkBotSkills(root, id)).toEqual([]);
    expect(readdirSync(folder)).not.toContain(".claude");
    expect(readdirSync(folder)).not.toContain(".agents");
  });

  it("puts nothing through a place that is a link or a file, and says so", async () => {
    const { root, id, folder, outside } = setUp();
    mkdirSync(join(folder, ".claude"));
    symlinkSync(join(outside, "elsewhere"), join(folder, ".claude", "skills"));
    writeFileSync(join(folder, ".agents"), "a file");
    expect(shape(await linkBotSkills(root, id))).toEqual([
      ["place", null, ".agents/skills"],
      ["place", null, ".claude/skills"],
    ]);
    rmSync(join(folder, ".claude"), { recursive: true });
    symlinkSync(outside, join(folder, ".claude"));
    expect((await linkBotSkills(root, id))[0]).toMatchObject({
      reason: "place",
      path: ".claude/skills",
    });
  });

  // The tests below that `chmod` rest on mode bits, which Windows does not have: there `chmod` sets
  // only the read-only flag, and a folder with it can still be listed and have folders made in it.
  // skills.windows.test.ts keeps a place from being made or listed by Windows' own means.
  it.skipIf(process.platform === "win32")(
    "fills one place when the other cannot be made, and says which",
    async () => {
      const { root, id, folder } = setUp();
      mkdirSync(join(folder, ".claude"));
      chmodSync(join(folder, ".claude"), 0o555);
      onTestFinished(() => chmodSync(join(folder, ".claude"), 0o755));
      expect(shape(await linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
      expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
    },
  );

  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "skips a skill folder it cannot read in a place, says so, and still lists the rest",
    async () => {
      const { root, id, folder } = setUp(["alpha"]);
      const closed = join(folder, ".claude", "skills", "closed");
      agentSkill(closed);
      agentSkill(join(folder, ".claude", "skills", "made"));
      chmodSync(closed, 0o000);
      onTestFinished(() => chmodSync(closed, 0o755));
      expect(shape(await linkBotSkills(root, id))).toEqual([
        ["in-the-way", "closed", ".claude/skills/closed"],
      ]);
      expect(linkAt(folder, ".agents/skills/made")).toBe("../../.claude/skills/made");
      expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
      const names = listBotFiles(root, id).map((file) => file.name);
      expect(names).toContain(".claude/skills/made/SKILL.md");
      expect(names).not.toContain(".claude/skills/closed/SKILL.md");
    },
  );

  for (const mode of [0o000, 0o300]) {
    it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
      `reports a place of mode ${mode.toString(8).padStart(3, "0")} and fills the other`,
      async () => {
        const { root, id, folder } = setUp(["alpha"]);
        const place = join(folder, ".claude", "skills");
        mkdirSync(place, { recursive: true });
        chmodSync(place, mode);
        onTestFinished(() => chmodSync(place, 0o755));
        expect(shape(await linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
        expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
        expect(listBotFiles(root, id).map((file) => file.name)).toContain("skills/alpha/SKILL.md");
      },
    );
  }

  it("reads a place up to its bound: past it, the place gets no links and is said", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    for (let n = 0; n <= PLACE_ENTRIES_MAX; n++) writeFileSync(join(place, `note-${n}`), "");
    const listed: number[] = [];
    const counting: Partial<SkillCalls> = {
      ...SYSTEM,
      list: (path, max) => {
        const names = readdirSync(path).slice(0, max);
        listed.push(names.length);
        return names;
      },
    };
    expect(shape(await linkBotSkills(root, id, counting))).toEqual([
      ["place", null, ".claude/skills"],
    ]);
    expect(Math.max(...listed)).toBe(PLACE_ENTRIES_MAX + 1);
    expect(linkAt(folder, ".claude/skills/alpha")).toBeUndefined();
    expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
  });

  it("makes nothing more where a link is refused, and says so once a place", async () => {
    const { root, id, folder } = setUp();
    const refused: Partial<SkillCalls> = {
      ...SYSTEM,
      link: () => {
        throw Object.assign(new Error("links are refused here"), { code: "EPERM" });
      },
      // On Windows, where the places' folders and links are made in one go.
      junctions: async (_bot, _id, places) =>
        places.map(() => ({ made: [], taken: [], stopped: true })),
    };
    expect(shape(await linkBotSkills(root, id, refused))).toEqual([
      ["place", null, ".agents/skills"],
      ["place", null, ".claude/skills"],
    ]);
    // The place's folder may have been made; nothing is in it.
    for (const place of PLACES) {
      if (process.platform === "win32") expect(existsSync(join(folder, place))).toBe(false);
      else expect(readdirSync(join(folder, place))).toEqual([]);
    }
  });

  it("says a name the file system takes as another one is in the way, and fills the rest", async () => {
    const { root, id, folder } = setUp(["class", "alpha"]);
    // As a system that folds `ß` would: `claß` is there, so `class` cannot be made.
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    writeFileSync(join(folder, ".claude", "skills", "class"), "what the system calls claß");
    const folds: Partial<SkillCalls> = {
      ...SYSTEM,
      list: (path) =>
        readdirSync(path).map((name) =>
          name === "class" && path === join(folder, ".claude", "skills") ? "claß" : name,
        ),
    };
    expect(shape(await linkBotSkills(root, id, folds))).toEqual([
      ["in-the-way", "class", ".claude/skills/class"],
    ]);
    expect(linkAt(folder, ".claude/skills/alpha")).toBe("../../skills/alpha");
    expect(linkAt(folder, ".agents/skills/class")).toBe("../../skills/class");
  });
});

// Two names that differ only by case are one entry where case is ignored and two where it is kept,
// so no test here makes two such names on the real disk: the listing's stand-in plays each system,
// and each asserts the same.
describe("names that differ only in case or form", () => {
  it("leaves an agent's folder at another case of a skill's name, and takes it for no skill of its own", async () => {
    const { root, id, folder } = setUp(["pdf"]);
    // Only `PDF` is made, before any link, so the disk holds one name either way.
    const theirs = join(folder, ".claude", "skills", "PDF");
    agentSkill(theirs);
    writeFileSync(join(theirs, "form.md"), "fields");
    expect(shape(await linkBotSkills(root, id))).toEqual([
      ["in-the-way", "PDF", ".claude/skills/PDF"],
    ]);
    expect(readdirSync(theirs).sort()).toEqual(["SKILL.md", "form.md"]);
    expect(linkAt(folder, ".agents/skills/pdf")).toBe("../../skills/pdf");
    expect(readdirSync(join(folder, ".agents", "skills"))).toEqual(["pdf"]);
    expect(listBotFiles(root, id).map((file) => file.name)).not.toContain(
      ".claude/skills/PDF/SKILL.md",
    );
  });

  // What an `lstat` of `PDF` finds differs: where case is ignored it is the `pdf` link, where it is
  // kept the agent's own entry, here nothing at all. The line does not depend on it.
  for (const [system, extra] of [
    ["keeps case", ["PDF"]],
    ["ignores case and lists another form", []],
  ] as const) {
    it(`removes nothing at a name in another case or form, as a system that ${system} lists it`, async () => {
      const { root, id, folder } = setUp(["pdf"]);
      await linkBotSkills(root, id);
      const place = join(folder, ".claude", "skills");
      mkdirSync(join(place, "ｐｄｆ"));
      const listing: Partial<SkillCalls> = {
        ...SYSTEM,
        list: (path) => (path === place ? [...extra, ...readdirSync(path)] : readdirSync(path)),
      };
      expect(shape(await linkBotSkills(root, id, listing))).toEqual([
        ...extra.map((name) => ["in-the-way", name, `.claude/skills/${name}`]),
        ["in-the-way", "ｐｄｆ", ".claude/skills/ｐｄｆ"],
      ]);
      expect(linkAt(folder, ".claude/skills/pdf")).toBe("../../skills/pdf");
      expect(readdirSync(join(folder, ".agents", "skills"))).toEqual(["pdf"]);
    });
  }
});

describe("a skill the agent wrote where its program looks", () => {
  it("stays where it is: listed, read, linked into the other place, and never written", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    agentSkill(join(folder, ".claude", "skills", "made"), "# made\n");
    expect(await linkBotSkills(root, id)).toEqual([]);
    expect(linkAt(folder, ".agents/skills/made")).toBe("../../.claude/skills/made");
    expect(readFileSync(join(folder, ".agents/skills/made/SKILL.md"), "utf8")).toBe("# made\n");
    const names = listBotFiles(root, id).map((file) => file.name);
    expect(names).toContain(".claude/skills/made/SKILL.md");
    expect(names).not.toContain(".agents/skills/made/SKILL.md");
    expect(readBotFile(root, id, ".claude/skills/made/SKILL.md").text).toBe("# made\n");
    expect(refusal(() => writeBotFile(root, id, ".claude/skills/made/SKILL.md", "x", null))).toBe(
      "invalid",
    );
    // The bot's own folder is not moved or changed.
    expect(readdirSync(join(folder, "skills"))).toEqual(["alpha"]);
  });

  it("does not list a linked folder or a hard-linked SKILL.md", () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".agents", "skills");
    agentSkill(join(folder, "kept"));
    mkdirSync(place, { recursive: true });
    symlinkSync("../../kept", join(place, "linked"));
    mkdirSync(join(place, "hard"));
    linkSync(join(folder, "kept", "SKILL.md"), join(place, "hard", "SKILL.md"));
    const names = listBotFiles(root, id).map((file) => file.name);
    expect(names.filter((name) => name.startsWith(".agents"))).toEqual([]);
    expect(refusal(() => readBotFile(root, id, ".agents/skills/linked/SKILL.md"))).toBe("invalid");
  });

  it("is in the way, once said, when the bot has a skill of that name", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    agentSkill(join(folder, ".agents", "skills", "alpha"));
    expect(shape(await linkBotSkills(root, id))).toEqual([
      ["in-the-way", "alpha", ".agents/skills/alpha"],
    ]);
    expect(linkAt(folder, ".claude/skills/alpha")).toBe("../../skills/alpha");
    expect(readFileSync(join(folder, ".agents/skills/alpha/SKILL.md"), "utf8")).toBe(
      "the agent's\n",
    );
  });
});

/**
 * Starts a process that swaps `a` and `b` (a folder and a link beside it) over and over, each swap
 * one atomic call: `renamex_np` with its swap flag on macOS, `renameat2` with its exchange flag on
 * Linux. On Windows, which has no such call, or with no Python, each swap is three renames in a
 * tight loop, and `a` back where a swap stopped half way. Either swaps back after an odd count.
 * Stopped by its handle. A run stopped mid-way never writes the stop file, so either also ends once
 * the folder `a` is in is gone, or once the process that started it is. That is checked by tries,
 * not swaps: a folder the engine makes at `a` mid-swap can leave every swap failing. Windows keeps
 * a process's parent id after the parent ends, so there the folder alone ends it.
 */
function startSwapper(a: string, b: string): { stop: () => Promise<number>; atomic: boolean } {
  const script = `
import ctypes, sys, os
a, b = sys.argv[1].encode(), sys.argv[2].encode()
libc = ctypes.CDLL(None, use_errno=True)
if sys.platform == "darwin":
    swap = lambda: libc.renamex_np(a, b, 2)
else:
    swap = lambda: libc.renameat2(-100, a, -100, b, 2)
parent = os.getppid()
n = tries = 0
while True:
    tries += 1
    if swap() == 0:
        n += 1
    elif not os.path.isdir(os.path.dirname(a)):
        sys.exit("the folder is gone")
    if tries % 1000 == 0 and os.getppid() != parent:
        sys.exit("the test run is gone")
    if n % 1000 == 0 and os.path.exists(sys.argv[3]):
        break
if n % 2 == 1:
    swap()
print(n)
`;
  const stopFile = `${a}.stop-swapper`;
  const python =
    process.platform !== "win32" &&
    spawnSync("python3", ["-c", "import ctypes"], { stdio: "ignore" }).status === 0;
  const child = python
    ? spawn("python3", ["-c", script, a, b, stopFile])
    : spawn(process.execPath, [
        "-e",
        `const fs = require("node:fs"); const { dirname } = require("node:path");
         const [a, b, stop] = process.argv.slice(1); const parent = process.ppid; let n = 0;
         const again = (from, to) => { for (let tries = 1; ; tries++) { try { return fs.renameSync(from, to); } catch (error) { if (tries === 1000) throw error; } } };
         const swap = () => { fs.renameSync(a, a + ".x"); try { fs.renameSync(b, a); } catch (error) { again(a + ".x", a); throw error; } again(a + ".x", b); };
         for (let tries = 1; !fs.existsSync(stop); tries++) {
           try { swap(); n += 1; } catch { if (!fs.existsSync(dirname(a))) throw new Error("the folder is gone"); }
           if (tries % 1000 === 0 && process.ppid !== parent) throw new Error("the test run is gone");
         }
         if (n % 2 === 1) { try { swap(); } catch {} }
         console.log(n);`,
        a,
        b,
        stopFile,
      ]);
  let out = "";
  child.stdout?.on("data", (data) => (out += String(data)));
  const ended = new Promise<number>((resolve) =>
    child.on("exit", () => resolve(Number(out.trim()))),
  );
  return {
    atomic: python,
    stop: async () => {
      writeFileSync(stopFile, "");
      const swaps = await ended;
      rmSync(stopFile);
      return swaps;
    },
  };
}

const ROUNDS = 300;

/**
 * On Windows a step that lacks a link starts Windows PowerShell, which takes most of a second, so
 * there the rounds go in batches of this many. Each round of a batch reads the places and plans as
 * the engine does, racing the swaps; then the batch's plans go to one run of the real helper, which
 * walks, checks and holds each place of each round on its own from the bot's folder, racing the
 * swaps too. Elsewhere each round makes its own links.
 */
const BATCH = process.platform === "win32" ? 20 : 1;

/**
 * The real `makeJunctions`, with each plan handed to it waiting until `run` hands every plan
 * waiting to one run, in order, and gives each its own places' answers.
 */
function batchedJunctions() {
  let waiting: {
    bot: string;
    id: SeenId;
    places: readonly Lacking[];
    answer: (made: readonly Made[]) => void;
  }[] = [];
  const counts = { runs: 0, places: 0 };
  const calls: Partial<SkillCalls> = {
    junctions: (bot, id, places) =>
      new Promise((answer) => waiting.push({ bot, id, places, answer })),
  };
  const run = async () => {
    const batch = waiting;
    waiting = [];
    const [first] = batch;
    if (first === undefined) return;
    // The bot's folder is never swapped: every plan is of the folder the first saw.
    for (const each of batch) expect([each.bot, each.id]).toEqual([first.bot, first.id]);
    const places = batch.flatMap((each) => each.places);
    counts.runs += 1;
    counts.places += places.length;
    const made = await makeJunctions(first.bot, first.id, places);
    let at = 0;
    for (const each of batch) {
      each.answer(made.slice(at, at + each.places.length));
      at += each.places.length;
    }
  };
  return { calls, run, counts };
}

describe("a folder on the way swapped for a link while the engine makes links", () => {
  for (const swapped of [".claude/skills", ".claude", "skills"]) {
    it(`leaves the folder outside as it was when ${swapped} is swapped`, async () => {
      const { root, id, folder, outside } = setUp(["alpha"]);
      if (swapped === "skills") {
        for (let n = 0; n < 50; n++) addSkill(root, id, `kept-${n}`);
      }
      await linkBotSkills(root, id);
      const before = contentsOf(outside);
      const path = join(folder, swapped);
      const beside = `${path}-link`;
      symlinkSync(join(outside, "elsewhere"), beside);
      const swapper = startSwapper(path, beside);
      const batched = batchedJunctions();
      let places = 0;
      try {
        let steps: Promise<void>[] = [];
        for (let round = 0; round < ROUNDS; round++) {
          if (swapped === "skills") {
            // `skills/` is what is swapped: the test writes nothing there while it is, and takes
            // the links out of the places (which stay put) so each round makes them again.
            for (const place of PLACES) {
              for (const name of readdirSync(join(folder, place))) {
                if (lstatSync(join(folder, place, name)).isSymbolicLink()) {
                  unlinkSync(join(folder, place, name));
                }
              }
            }
          } else {
            // A new skill each round, so each round makes links.
            addSkill(root, id, `round-${round}`);
          }
          // The step reads and plans before this call answers; on Windows its plan then waits.
          const step = linkBotSkills(root, id, BATCH > 1 ? batched.calls : {}).then(
            (left) => {
              places += left.filter((each) => each.reason === "place").length;
            },
            () => {
              // The bot's folder could not be read at that moment.
            },
          );
          steps.push(step);
          if (steps.length === BATCH) {
            await batched.run();
            await Promise.all(steps);
            steps = [];
          }
          if (round % 25 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
        }
      } finally {
        const swaps = await swapper.stop();
        const added = onlyLeftovers(before, outside);
        const helper =
          BATCH > 1
            ? `, ${batched.counts.places} places in ${batched.counts.runs} helper runs`
            : "";
        console.log(
          `${swapped}: ${ROUNDS} rounds${helper}, ${swaps} ${swapper.atomic ? "atomic swaps" : "three-rename swaps"}, ` +
            `${places} places refused, leftovers outside: ${added.length}`,
        );
        // The link, or the folder where a swap by renames could not be undone; a link is removed,
        // never followed.
        rmSync(beside, { recursive: true, force: true });
      }
      // `.agents/skills` is never swapped, and lacks each round's new skill: every round hands the
      // helper at least that place. A round that sees `skills/` swapped has nothing to link.
      if (BATCH > 1 && swapped !== "skills") {
        expect(batched.counts.runs).toBe(ROUNDS / BATCH);
        expect(batched.counts.places).toBeGreaterThanOrEqual(ROUNDS);
      } else if (BATCH > 1) expect(batched.counts.runs).toBeGreaterThan(0);
      // On Windows the helper makes everything through folders it holds: nothing at all outside.
      if (process.platform === "win32") expect(onlyLeftovers(before, outside)).toEqual([]);
      // Only what a race may leave was added outside; the check at the test's end allows none.
      // Each leftover is removed once: one inside another leftover goes with it.
      const leftovers = onlyLeftovers(before, outside);
      for (const leftover of leftovers) {
        if (leftovers.some((each) => leftover.startsWith(`${each}/`))) continue;
        rmSync(join(outside, leftover), { recursive: true, force: true });
      }
    }, 120_000);
  }
});

/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

type LinkStep = (
  botId: string,
  signal: AbortSignal,
  incomplete: NonNullable<SkillCalls["incomplete"]>,
) => ReturnType<typeof linkBotSkills>;

/** Long enough for a step on Windows, which starts Windows PowerShell, the first time slowly. */
const STEP_WAIT = { timeout: 30_000 };

type Handlers = ReturnType<typeof createTurnRunner>["handlers"];

/**
 * A record, a turn runner whose scripted agent holds each turn, and the bot `bot-1`'s folder. Its
 * skill steps are the engine's, or `link`; its tool grants are `tools`, when given; `onHold` runs
 * as the agent takes each turn's message; the worker runs the runner's handlers, as `wrap` gives
 * them when given.
 */
function runnerWith(
  skills: string[],
  link?: LinkStep,
  tools?: ToolGrants,
  onHold?: () => void,
  wrap?: (handlers: Handlers) => Handlers,
) {
  const parent = tempDir("bot-skills-runner-");
  const root = join(parent, "bots");
  mkdirSync(root);
  createBot(root, { id: "bot-1", name: "Bot", job: "Job.", agent: "codex" });
  for (const name of skills) addSkill(root, "bot-1", name);
  const folder = join(root, "bot-1");
  const record = testRecord();
  const clock = manualClock();
  // Past every command's time, so what they queue is due.
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 4 }, () => HOLD),
    clock: {
      sleep: () =>
        new Promise<void>((resolve) => {
          onHold?.();
          held.push(resolve);
        }),
    },
  });
  // Each session the runner asked to open, by the folder it runs in.
  const opened: string[] = [];
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: (input) => (opened.push(input.cwd), agent.openSession(input)),
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", adapter]]),
    resolveBot: async () => ({ folder, agent: "codex", instructions: "" }),
    live: new Live(),
    clock,
    skills: {
      link:
        link ?? ((botId, signal, incomplete) => linkBotSkills(root, botId, { incomplete }, signal)),
      read: (botId) => readSkills(root, botId),
    },
    ...(tools === undefined ? {} : { tools }),
  });
  onTestFinished(() => runner.close());
  const handlers = wrap?.(runner.handlers) ?? runner.handlers;
  const worker = record.startWorker({ handlers, now: clock.now });
  onTestFinished(() => worker.stop());
  const taskId = taskIdOf(createTask(record));
  let sent = 0;
  const finished = () => record.snapshot(taskId).turns.filter((each) => each.status === "finished");
  /** Sends a message, waits for its turn to hold, runs `during`, then lets the turn end. */
  const turn = async (during: () => void = () => {}) => {
    sent += 1;
    sendMessage(record, taskId, `m-${sent}`, 2000 + sent);
    await vi.waitFor(() => expect(held).toHaveLength(1), STEP_WAIT);
    during();
    held.shift()?.();
    await vi.waitFor(() => expect(finished()).toHaveLength(sent), STEP_WAIT);
  };
  const lines = () =>
    record
      .snapshot(taskId)
      .messages.filter(
        (each) => each.line?.kind === "skill-left" || each.line?.kind === "skills-left",
      );
  const learned = () =>
    record.snapshot(taskId).messages.filter((each) => each.line?.kind === "skill-learned");
  const send = () => {
    sent += 1;
    sendMessage(record, taskId, `m-${sent}`, 2000 + sent);
  };
  return {
    folder,
    turn,
    lines,
    learned,
    clock,
    held,
    finished,
    send,
    runner,
    record,
    taskId,
    worker,
    opened,
  };
}

describe("the turn runner and a bot's skills", () => {
  it("links before the session, links an agent's skill after the turn, and says a clash once", async () => {
    const { folder, turn, lines } = runnerWith(["alpha"]);
    await turn(() => {
      for (const place of PLACES) {
        expect(linkAt(folder, `${place}/alpha`)).toBe("../../skills/alpha");
      }
      agentSkill(join(folder, ".claude", "skills", "made"));
      rmSync(join(folder, ".agents", "skills", "alpha"));
      agentSkill(join(folder, ".agents", "skills", "alpha"));
    });
    // The step after the turn runs once it has ended.
    await vi.waitFor(
      () => expect(linkAt(folder, ".agents/skills/made")).toBe("../../.claude/skills/made"),
      STEP_WAIT,
    );
    await vi.waitFor(
      () =>
        expect(lines().map((each) => [each.text, each.line])).toEqual([
          [
            ".agents/skills/alpha was left as it is: it is not a link to one of the bot's skills.",
            {
              kind: "skill-left",
              reason: "in-the-way",
              name: "alpha",
              path: ".agents/skills/alpha",
            },
          ],
        ]),
      STEP_WAIT,
    );
    await turn();
    expect(lines()).toHaveLength(1);
  });

  it("#2112: a link made after a turn opens one fresh session for an unchanged skill", async () => {
    const { folder, turn, opened, lines } = runnerWith(["alpha"]);
    const place = join(folder, ".agents", "skills");
    mkdirSync(dirname(place), { recursive: true });
    writeFileSync(place, "occupied");
    await turn();
    await turn(() => rmSync(place));
    expect(opened).toHaveLength(1);
    await turn();
    expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
    expect(opened).toHaveLength(2);
    await turn();
    expect(opened).toHaveLength(2);
    expect(lines()).toHaveLength(1);
  });

  it("#2112: a partial junction repair refreshes the session once while the place stays blocked", async () => {
    let delivered = false;
    const link: LinkStep = (id) => {
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      try {
        return linkBotSkills(dirname(folder), id, {
          junctions: async (_bot, _id, places) =>
            places.map(() => ({ made: delivered ? ["alpha"] : [], taken: [], stopped: true })),
        });
      } finally {
        vi.unstubAllGlobals();
      }
    };
    const { folder, turn, opened, lines } = runnerWith(["alpha", "beta"], link);
    await turn(() => {
      expect(lines()).toHaveLength(2);
      delivered = true;
    });
    await turn();
    expect(opened).toHaveLength(2);
    await turn();
    expect(opened).toHaveLength(2);
    expect(lines()).toHaveLength(2);
  });

  it("#2112: a skill clash with a large file ID is not reported again after an update", async () => {
    const { folder, record, taskId, turn, lines } = runnerWith(["alpha", "beta"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    for (const name of ["alpha", "beta"]) writeFileSync(join(place, name), "in the way");
    const path = ".claude/skills/alpha";
    record.commit({
      id: `effect:skill-left:bot-1:in-the-way:7:9007199254740992:${path}`,
      kind: "turn.skill.left",
      payload: { taskId, reason: "in-the-way", name: "alpha", path },
      at: 2000,
    });
    expect(lines()).toHaveLength(1);
    await observe(turn, {
      afterStat(file, stat) {
        if (file !== join(place, "alpha") || typeof stat.ino !== "bigint") return;
        stat.dev = 7n;
        stat.ino = 9_007_199_254_740_993n;
      },
    });
    expect(lines().map((each) => each.line)).toMatchObject([{ name: "alpha" }, { name: "beta" }]);
  });

  it("opens a session only once its step has ended, and runs a bot's steps one after another", async () => {
    const steps: { botId: string; end: () => void }[] = [];
    const link: LinkStep = (botId, signal) =>
      new Promise((resolve) => {
        steps.push({ botId, end: () => resolve([]) });
        signal?.addEventListener("abort", () => resolve([]));
      });
    const { held, finished, send, clock } = runnerWith(["alpha"], link);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    send();
    await vi.waitFor(() => expect(steps).toHaveLength(1));
    await settle();
    // No session opens while the step before it waits.
    expect(held).toHaveLength(0);
    steps[0]?.end();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held.shift()?.();
    await vi.waitFor(() => expect(finished()).toHaveLength(1));
    // The step after the turn.
    await vi.waitFor(() => expect(steps).toHaveLength(2));
    // A new session for the next message: its step waits for the one after the last turn.
    clock.advance(SESSION_IDLE_MS + 1);
    send();
    await settle();
    expect(steps).toHaveLength(2);
    expect(held).toHaveLength(0);
    steps[1]?.end();
    await vi.waitFor(() => expect(steps).toHaveLength(3));
    await settle();
    expect(held).toHaveLength(0);
    steps[2]?.end();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held.shift()?.();
    await vi.waitFor(() => expect(finished()).toHaveLength(2));
    await vi.waitFor(() => expect(steps).toHaveLength(4));
    expect(steps.map((each) => each.botId)).toEqual(["bot-1", "bot-1", "bot-1", "bot-1"]);
  });

  it("runs another bot's turn while a step of one bot waits on its program", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    db.exec(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES ('bot-2', 'Other', 'null', 'codex', 'full', 0, 'ready')`,
    );
    db.close();
    const root = join(tempDir("bot-skills-runner-"), "bots");
    mkdirSync(root);
    for (const id of ["bot-1", "bot-2"])
      createBot(root, { id, name: "Bot", job: "", agent: "codex" });
    addSkill(root, "bot-2", "alpha");
    const clock = manualClock();
    clock.advance(10_000);
    const waiting: string[] = [];
    const say: ScriptStep[] = [{ type: "say", pieces: ["Done"] }];
    const runner = createTurnRunner({
      record,
      agents: new Map([["codex", new ScriptedAgent({ turns: [say, say] })]]),
      resolveBot: async (botId) => ({
        folder: join(root, botId),
        agent: "codex",
        instructions: "",
      }),
      live: new Live(),
      clock,
      skills: {
        // bot-1's step never ends until it is stopped; bot-2's are the engine's own.
        link: (botId, signal) =>
          botId === "bot-1"
            ? new Promise((resolve) => {
                waiting.push(botId);
                signal?.addEventListener("abort", () => resolve([]));
              })
            : linkBotSkills(root, botId, {}, signal),
      },
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
    onTestFinished(() => worker.stop());
    const first = taskIdOf(createTask(record, "create-1"));
    const second = taskIdOf(
      record.commit({
        id: "create-2",
        kind: "task.create",
        payload: { botId: "bot-2", title: "Plan" },
        at: 1000,
      }),
    );
    const ended = (taskId: string) =>
      record.snapshot(taskId).turns.filter((each) => each.status === "finished");
    sendMessage(record, first, "m-1", 2001);
    await vi.waitFor(() => expect(waiting).toEqual(["bot-1"]));
    sendMessage(record, second, "m-2", 2002);
    await vi.waitFor(() => expect(ended(second)).toHaveLength(1), STEP_WAIT);
    expect(
      readFileSync(join(root, "bot-2", ".claude", "skills", "alpha", "SKILL.md"), "utf8"),
    ).toBe("# alpha\n");
    expect(ended(first)).toHaveLength(0);
    // As the engine shuts down: the runner's close stops the step, so the work in hand ends.
    await Promise.all([worker.stop(), runner.close()]);
  });

  it("stops a step that waits on its program when the runner closes, and says nothing of it", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    // A step whose program never answers: it ends only when stopped.
    const link: LinkStep = (_botId, signal) =>
      new Promise((resolve) => {
        signals.push(signal);
        signal?.addEventListener("abort", () =>
          resolve([{ reason: "place", name: null, path: ".claude/skills", key: "none" }]),
        );
      });
    const { held, send, runner, lines } = runnerWith(["alpha"], link);
    send();
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(held).toHaveLength(0);
    await runner.close();
    expect(signals[0]?.aborted).toBe(true);
    expect(held).toHaveLength(0);
    expect(lines()).toEqual([]);
  });

  for (const action of ["stopped", "deleted"] as const) {
    it(`grants no tools and opens no session for a turn ${action === "stopped" ? "stopped" : "whose task is deleted"} while its step waits`, async () => {
      const ends: (() => void)[] = [];
      const link: LinkStep = () => new Promise((resolve) => ends.push(() => resolve([])));
      const granted: string[] = [];
      const tools: ToolGrants = {
        grant: (_botId, taskId) => {
          granted.push(taskId);
          const toolServer = { url: "http://localhost:9/mcp", bearerToken: "t".repeat(32) };
          return { toolServer, revoke: () => {} };
        },
        answer: () => false,
      };
      const { record, taskId, send, opened, worker, held } = runnerWith(["alpha"], link, tools);
      send();
      await vi.waitFor(() => expect(ends).toHaveLength(1));
      const turn = record.snapshot(taskId).turns[0];
      expect(turn?.status).toBe("running");
      if (action === "stopped") {
        record.commit({ id: "stop-1", kind: "turn.stop", payload: { turnId: turn?.id }, at: 3000 });
      } else {
        record.commit({ id: "delete-1", kind: "task.delete", payload: { taskId }, at: 3000 });
      }
      // The step ends after the Stop or the delete: its turn goes no further.
      ends[0]?.();
      await worker.drain();
      expect(granted).toEqual([]);
      expect(opened).toEqual([]);
      expect(held).toHaveLength(0);
      if (action === "stopped") expect(record.snapshot(taskId).turns[0]?.status).toBe("stopped");
      else expect(record.snapshot(taskId).task).toBeUndefined();
    });
  }

  /** Hold each step. Windows can leave a link missing when the target has changed. */
  async function afterATurn(wrap?: (handlers: Handlers) => Handlers, changed = true) {
    const steps: { end: () => void }[] = [];
    const at = { root: "", folder: "" };
    const link: LinkStep = async (botId, signal, incomplete) => {
      const first = steps.length === 0;
      await new Promise<void>((resolve) => {
        steps.push({ end: resolve });
        // The runner's close stops a step still waiting.
        signal?.addEventListener("abort", () => resolve());
      });
      if (!first || !changed) return linkBotSkills(at.root, botId, { incomplete }, signal);
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      try {
        return linkBotSkills(at.root, botId, {
          incomplete,
          junctions: async (_bot, _id, places) => {
            const replies = places.flatMap((place, index) =>
              place.links.map(({ name }) => `changed ${index} ${name}`),
            );
            return readAnswer([...replies, "done", ""].join("\r\n"), places)!;
          },
        });
      } finally {
        vi.unstubAllGlobals();
      }
    };
    // Whether the agent's skill had its link in the other place as each turn reached the agent.
    const linked: boolean[] = [];
    const made = () => linkAt(at.folder, ".agents/skills/made") === "../../.claude/skills/made";
    const runner = runnerWith(["alpha"], link, undefined, () => linked.push(made()), wrap);
    at.folder = runner.folder;
    at.root = dirname(runner.folder);
    agentSkill(join(at.folder, ".claude", "skills", "made"));
    runner.send();
    await vi.waitFor(() => expect(steps).toHaveLength(1));
    steps[0]?.end();
    await vi.waitFor(() => expect(runner.held).toHaveLength(1), STEP_WAIT);
    runner.held.shift()?.();
    await vi.waitFor(() => expect(runner.finished()).toHaveLength(1));
    // The step after the turn, waiting until it is ended.
    await vi.waitFor(() => expect(steps).toHaveLength(2));
    const second = () => runner.record.snapshot(runner.taskId).turns[1];
    return { ...runner, steps, linked, second };
  }

  it("#2112: a link made after a changed target opens one fresh session without a warning", async () => {
    const { steps, linked, send, second, held, opened, finished, lines } = await afterATurn();
    send();
    await vi.waitFor(() => expect(second()?.status).toBe("running"));
    expect(held).toHaveLength(0);
    steps[1]?.end();
    // A stale session would take the message without waiting for a new opening step.
    await vi.waitFor(() => expect(steps[2] || held[0]).toBeDefined(), STEP_WAIT);
    const waiting = held.length === 0;
    steps[2]?.end();
    await vi.waitFor(() => expect(held).toHaveLength(1), STEP_WAIT);
    held.shift()?.();
    await vi.waitFor(() => expect(finished()).toHaveLength(2));
    expect(linked).toEqual([false, true]);
    expect(opened).toHaveLength(2);
    expect(waiting).toBe(true);
    expect(lines()).toEqual([]);
  });

  it("gives a kept session the next message only once the step after the last turn has linked", async () => {
    const { steps, linked, send, second, held, opened, finished } = await afterATurn(
      undefined,
      false,
    );
    send();
    await vi.waitFor(() => expect(second()?.status).toBe("running"));
    // Its session is kept, and the step after the last turn has not ended: the agent waits.
    expect(held).toHaveLength(0);
    steps[1]?.end();
    await vi.waitFor(() => expect(held).toHaveLength(1), STEP_WAIT);
    // Both turns saw the same link.
    expect(linked).toEqual([true, true]);
    expect(opened).toHaveLength(1);
    expect(steps).toHaveLength(2);
    held.shift()?.();
    await vi.waitFor(() => expect(finished()).toHaveLength(2));
  });

  for (const action of ["stopped", "deleted"] as const) {
    it(`gives a kept session no message for a turn ${action === "stopped" ? "stopped" : "whose task is deleted"} while the step after the last turn waits`, async () => {
      const { steps, send, second, held, record, taskId, worker, linked } = await afterATurn();
      send();
      await vi.waitFor(() => expect(second()?.status).toBe("running"));
      if (action === "stopped") {
        const turnId = second()?.id;
        record.commit({ id: "stop-2", kind: "turn.stop", payload: { turnId }, at: 3000 });
        // It ends at once, though the step it waited for has not.
        await vi.waitFor(() => expect(second()?.status).toBe("stopped"));
      } else {
        record.commit({ id: "delete-1", kind: "task.delete", payload: { taskId }, at: 3000 });
        await vi.waitFor(() => expect(record.snapshot(taskId).task).toBeUndefined());
      }
      expect(held).toHaveLength(0);
      steps[1]?.end();
      await worker.drain();
      // The agent never took the second message, and no step of the turn's own started.
      expect(held).toHaveLength(0);
      expect(linked).toEqual([false]);
      expect(steps).toHaveLength(2);
    });
  }

  it("lets a stopped turn go at once behind two steps, starts none of its own, and a removal waits for the steps that run", async () => {
    const steps: { end: () => void }[] = [];
    const link: LinkStep = (_botId, signal) =>
      new Promise((resolve) => {
        steps.push({ end: () => resolve([]) });
        signal?.addEventListener("abort", () => resolve([]));
      });
    const { record, taskId, send, held, finished, clock, runner, opened } = runnerWith(
      ["alpha"],
      link,
    );
    const other = taskIdOf(createTask(record, "create-2"));
    const ended = (id: string) =>
      record.snapshot(id).turns.filter((each) => each.status === "finished");
    // A turn of each task holds, each opened after its own step.
    send();
    await vi.waitFor(() => expect(steps).toHaveLength(1));
    steps[0]?.end();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    sendMessage(record, other, "o-1", 2100);
    await vi.waitFor(() => expect(steps).toHaveLength(2));
    steps[1]?.end();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    // Both end: a step after each, the second waiting for the first.
    held.shift()?.();
    await vi.waitFor(() => expect(finished()).toHaveLength(1));
    held.shift()?.();
    await vi.waitFor(() => expect(ended(other)).toHaveLength(1));
    await vi.waitFor(() => expect(steps).toHaveLength(3));
    // The sessions close, idle: the next message's turn waits behind both steps.
    clock.advance(SESSION_IDLE_MS + 1);
    send();
    const next = () => record.snapshot(taskId).turns[1];
    await vi.waitFor(() => expect(next()?.status).toBe("running"));
    record.commit({ id: "stop-2", kind: "turn.stop", payload: { turnId: next()?.id }, at: 3000 });
    // It ends while both steps ahead of it still wait.
    await vi.waitFor(() => expect(next()?.status).toBe("stopped"));
    expect(steps).toHaveLength(3);
    expect(opened).toHaveLength(2);
    // Removing the bot waits for every step that runs: the first, then the second it held back.
    let closed = false;
    const closing = runner.closeBot("bot-1").then(() => (closed = true));
    steps[2]?.end();
    await vi.waitFor(() => expect(steps).toHaveLength(4));
    expect(closed).toBe(false);
    steps[3]?.end();
    await closing;
    // No step of the stopped turn's own ever started.
    expect(steps).toHaveLength(4);
    expect(held).toHaveLength(0);
  });

  it("lets a turn go once the record holds its Stop, though its interrupt waits, and starts no step of its own", async () => {
    // The Stop's interrupt waits for a lane until the test lets it run.
    const interrupts: (() => void)[] = [];
    const wrap = (handlers: Handlers): Handlers => ({
      ...handlers,
      "turn.interrupt": async (effect) => {
        await new Promise<void>((resolve) => interrupts.push(resolve));
        return handlers["turn.interrupt"]?.(effect);
      },
    });
    const { steps, record, held, opened, worker } = await afterATurn(wrap);
    const turnOf = (taskId: string) => record.snapshot(taskId).turns[0];
    // Two more tasks' turns wait, one after the other, behind the step after the last turn.
    const second = taskIdOf(createTask(record, "create-2"));
    const third = taskIdOf(createTask(record, "create-3"));
    sendMessage(record, second, "b-1", 2100);
    await vi.waitFor(() => expect(turnOf(second)?.status).toBe("running"));
    sendMessage(record, third, "c-1", 2101);
    await vi.waitFor(() => expect(turnOf(third)?.status).toBe("running"));
    // That step ends: the second turn's own step runs, and the third's is queued behind it.
    steps[1]?.end();
    await vi.waitFor(() => expect(steps).toHaveLength(3), STEP_WAIT);
    record.commit({
      id: "stop-3",
      kind: "turn.stop",
      payload: { turnId: turnOf(third)?.id },
      at: 3000,
    });
    // It ends at once, while its interrupt and the step ahead of it still wait.
    await vi.waitFor(() => expect(turnOf(third)?.status).toBe("stopped"));
    expect(interrupts).toHaveLength(1);
    // The step ahead ends: the second turn's session opens, and no step of the third's starts.
    steps[2]?.end();
    await vi.waitFor(() => expect(held).toHaveLength(1), STEP_WAIT);
    interrupts[0]?.();
    held.shift()?.();
    await worker.drain();
    expect(steps).toHaveLength(4);
    expect(opened).toHaveLength(2);
    expect(held).toHaveLength(0);
    expect(turnOf(third)).toMatchObject({ status: "stopped", handed: false });
    expect(turnOf(second)?.status).toBe("finished");
  });

  it("runs another bot's Stop while removals wait on their bots' skill steps, and removes those once the steps end", async () => {
    const path = recordPath();
    const record = testRecord(path);
    // As many removals as there are lanes for work with no task.
    const others = Array.from({ length: MAX_TASKLESS_LANES }, (_, n) => `bot-${n + 2}`);
    const db = new DatabaseSync(path);
    for (const id of others) {
      db.exec(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
         VALUES ('${id}', 'Other ${id}', 'null', 'codex', 'full', 0, 'ready')`,
      );
    }
    db.close();
    const root = join(tempDir("bot-skills-runner-"), "bots");
    mkdirSync(root);
    for (const id of ["bot-1", ...others])
      createBot(root, { id, name: "Bot", job: "", agent: "codex", at: 0 });
    const clock = manualClock();
    clock.advance(10_000);
    const held: (() => void)[] = [];
    const agent = new ScriptedAgent({
      turns: [HOLD],
      clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
    });
    // Each other bot has a program of its steps still running until the test lets them end.
    const running: string[] = [];
    const endSteps: (() => void)[] = [];
    const runner = createTurnRunner({
      record,
      agents: new Map([["codex", agent]]),
      resolveBot: async (botId) => ({
        folder: join(root, botId),
        agent: "codex",
        instructions: "",
      }),
      live: new Live(),
      clock,
      skills: {
        link: async () => [],
        ended: (botId, signal) =>
          botId === "bot-1"
            ? Promise.resolve(true)
            : new Promise((resolve) => {
                running.push(botId);
                endSteps.push(() => resolve(true));
                signal?.addEventListener("abort", () => resolve(false));
              }),
      },
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({
      handlers: {
        ...runner.handlers,
        ...botEffectHandlers(record, root, (botId) => runner.closeBot(botId)),
      },
      now: clock.now,
      pools: BOT_WORK_POOLS,
    });
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "m-1", 2001);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    others.forEach((botId, n) =>
      record.commit({ id: `remove-${n}`, kind: "bot.remove", payload: { botId }, at: 3000 }),
    );
    await vi.waitFor(() => expect(running).toHaveLength(others.length));
    const turn = () => record.snapshot(taskId).turns[0];
    record.commit({ id: "stop-1", kind: "turn.stop", payload: { turnId: turn()?.id }, at: 3100 });
    await vi.waitFor(() => expect(turn()?.status).toBe("stopped"));
    // Each removal still waits for its bot's step: its folder is where it was.
    const statuses = () => record.view((state) => others.map((id) => state.bot(id)?.status));
    expect(statuses()).toEqual(others.map(() => "ready"));
    expect(others.filter((id) => existsSync(join(root, id)))).toEqual(others);
    for (const end of endSteps) end();
    await worker.drain();
    expect(statuses()).toEqual(others.map(() => "removed"));
    expect(others.filter((id) => existsSync(join(root, id)))).toEqual([]);
    await worker.stop();
  });

  it("says at most five things a turn, cleaned, then how many more, and names those later", async () => {
    const { folder, turn, lines, clock } = runnerWith([]);
    // Windows takes no line break in a name.
    const odd = process.platform === "win32" ? "odd‮name" : "odd‮name\nwith break";
    const names = [odd, ...Array.from({ length: 7 }, (_, n) => `s-${n}`)];
    const own = join(folder, "skills");
    mkdirSync(own);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    for (const name of names.slice(1)) {
      agentSkill(join(own, name));
      writeFileSync(join(place, name), "in the way");
    }
    // The odd name is not a skill's: a link the agent made at another name is its own and not said.
    symlinkSync(join(folder, "SOUL.md"), join(place, names[0] as string));
    await turn();
    const first = lines();
    expect(first.map((each) => each.line?.kind)).toEqual([
      ...Array.from({ length: SKILL_LINES_A_TURN }, () => "skill-left"),
      "skills-left",
    ]);
    expect(first.at(-1)?.line).toEqual({ kind: "skills-left", count: 2 });
    expect(first.at(-1)?.text).toBe(
      "2 more things were left as they were in the bot's skill folders.",
    );
    for (const each of first) expect(each.text).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    // The next session leaves out what was said: the two left are named, with no count.
    clock.advance(SESSION_IDLE_MS + 1);
    await turn();
    const second = lines().slice(first.length);
    expect(second.map((each) => (each.line as { name?: string }).name).sort()).toEqual([
      "s-5",
      "s-6",
    ]);
    clock.advance(SESSION_IDLE_MS + 1);
    await turn();
    expect(lines()).toHaveLength(first.length + 2);
  });

  it("#4491: says in the task that a turn changed another file of a skill than its SKILL.md, and nothing of a skill it left alone", async () => {
    const { folder, turn, learned } = runnerWith(["alpha", "beta"]);
    writeFileSync(join(folder, "skills/alpha/read.sh"), "echo old\n");
    await turn();
    expect(learned()).toEqual([]);
    await turn(() => writeFileSync(join(folder, "skills/alpha/read.sh"), "echo new\n"));
    expect(learned().map((each) => each.text)).toEqual(["Updated the skill alpha"]);
    await turn();
    expect(learned()).toHaveLength(1);
  });

  it("cleans a name and a path with breaks and marks", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const odd = "Alpha\u202E\nx";
    record.commit({
      id: "effect:skill-left:odd",
      kind: "turn.skill.left",
      payload: { taskId, reason: "in-the-way", name: odd, path: `.claude/skills/${odd}` },
      at: 3000,
    });
    const said = record.snapshot(taskId).messages.at(-1);
    expect(said?.line).toEqual({
      kind: "skill-left",
      reason: "in-the-way",
      name: "Alpha x",
      path: ".claude/skills/Alpha x",
    });
    expect(said?.text).toBe(
      ".claude/skills/Alpha x was left as it is: it is not a link to one of the bot's skills.",
    );
  });
});

describe("skill metadata", () => {
  async function reader(
    root: string,
    id: string,
    extra: string[] = [],
    seed?: (db: DatabaseSync) => void,
  ) {
    const path = join(tempDir("inventory-"), "record.sqlite");
    const record = testRecord(path, { botsRoot: root });
    const db = new DatabaseSync(path);
    try {
      db.prepare("UPDATE bots SET id = ?, created_at = ? WHERE id = 'bot-1'").run(
        id,
        readBot(root, id).createdAt,
      );
      for (const other of extra) {
        db.prepare(`INSERT INTO bots (id,name,picture_json,agent,permissions,created_at,status)
          VALUES (?,?,'null','codex','full',?,'ready')`).run(
          other,
          other,
          readBot(root, other).createdAt,
        );
      }
      seed?.(db);
    } finally {
      db.close();
    }
    const peer = await owner((await serve(record)).port);
    return async (payload: Frame = {}) => {
      peer.send({ t: "read", kind: "skills.inventory", id: "page", payload });
      const answer = await peer.next();
      expect(answer.ok).toBe(true);
      return answer.value as SkillInventory;
    };
  }

  it("#3610: lists program folders once and reads no skill text or unrelated bot files", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    agentSkill(join(folder, ".agents/skills/native"));
    await linkBotSkills(root, id);
    mkdirSync(join(folder, "memory"), { recursive: true });
    writeFileSync(join(folder, "memory", "note.md"), "Private note");
    const read = await reader(root, id);
    const opened: number[] = [];
    const reads: number[] = [];
    const memory = lstatSync(join(folder, "memory")).ino;
    const page = await observe(read, {
      opened: (stat) => {
        if (!stat.isDirectory() || stat.ino === memory) opened.push(stat.ino);
      },
      read: (stat) => reads.push(stat.ino),
    });
    expect(page.skills).toMatchObject([
      { name: "alpha", place: "skills", source: "local", editable: true },
      { name: "native", place: ".agents/skills", source: "local", editable: false },
    ]);
    const identity = lstatSync(join(folder, "bot.json")).ino;
    expect(reads).toEqual([identity]);
    expect(opened).toEqual([identity]);
  });

  it("#3610: a group read bit does not make the owner's unreadable skill editable", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const path = join(folder, "skills", "alpha", "SKILL.md");
    const read = await reader(root, id);
    chmodSync(path, 0o040);
    onTestFinished(() => chmodSync(path, 0o600));
    expect(await read()).toMatchObject({
      partial: true,
      bots: [{ scan: "partial" }],
      skills: [{ name: "alpha", source: "unreadable", fileVersion: null, editable: false }],
    });
    chmodSync(path, 0o400);
    expect(await read()).toMatchObject({
      partial: false,
      bots: [{ scan: "complete" }],
      skills: [{ name: "alpha", source: "local", fileVersion: expect.any(String), editable: true }],
    });
  });

  it("#3610: an inaccessible skill folder leaves its readable neighbors in the list", async () => {
    const { root, id } = setUp(["alpha", "beta", "gamma"]);
    const read = await reader(root, id);
    let refused = false;
    const page = await observe(read, {
      beforeOpen(path) {
        if (!path.endsWith("/beta")) return;
        refused = true;
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      },
    });
    expect(refused).toBe(true);
    expect(page).toMatchObject({
      partial: true,
      bots: [{ scan: "partial" }],
      skills: ["alpha", "gamma"].map((name) => ({
        name,
        place: "skills",
        source: "local",
        editable: false,
        reported: null,
      })),
    });
    expect((await read()).skills.map((row) => row.name)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("#3610: no verified directory reference means no fallback through a mutable path", async () => {
    const { root, id } = setUp(["alpha"]);
    const read = await reader(root, id);
    const page = await observe(read, { refuseReference: true });
    expect(page).toMatchObject({ partial: true, bots: [{ scan: "unavailable" }], skills: [] });
  });

  it("#3610: a swap just before listing cannot open the outside directory", async () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    const read = await reader(root, id);
    const opened: number[] = [];
    const at = join(folder, "skills");
    let swapped = false;
    const page = await observe(read, {
      beforeList() {
        if (swapped) return;
        swapped = true;
        renameSync(at, at + "-old");
        symlinkSync(outside, at);
      },
      opened: (stat) => opened.push(stat.ino),
    });
    expect(swapped).toBe(true);
    expect(opened).not.toContain(lstatSync(outside).ino);
    expect(page).toMatchObject({ partial: true, skills: [] });
  });

  it("#3610: a skill folder swapped after inspecting its file cannot redirect a file open", async () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    const read = await reader(root, id);
    const at = join(folder, "skills", "alpha");
    const target = join(outside, "elsewhere");
    let swapped = false;
    const opened: number[] = [];
    const page = await observe(read, {
      afterStat(path) {
        if (swapped || !path.endsWith("/SKILL.md")) return;
        swapped = true;
        renameSync(at, at + "-old");
        symlinkSync(target, at);
      },
      opened: (stat) => opened.push(stat.ino),
    });
    expect(swapped).toBe(true);
    expect(opened).not.toContain(lstatSync(join(target, "SKILL.md")).ino);
    expect(page).toMatchObject({ partial: true, skills: [] });
  });

  it("#3610: replacing a bot after its identity read discards all local evidence", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const read = await reader(root, id);
    const replacement = tempDir("other-bot-");
    createBot(replacement, {
      id,
      name: "Pear",
      agent: "codex",
      job: "Helps.",
      at: readBot(root, id).createdAt + 1,
    });
    addSkill(replacement, id, "different");
    const identity = lstatSync(join(folder, "bot.json")).ino;
    let swapped = false;
    const page = await observe(read, {
      read(stat) {
        if (swapped || stat.ino !== identity) return;
        swapped = true;
        renameSync(folder, folder + "-old");
        renameSync(join(replacement, id), folder);
      },
    });
    expect(swapped).toBe(true);
    expect(page).toMatchObject({ partial: true, bots: [{ scan: "unavailable" }], skills: [] });
  });

  it("#3610: replacing bot.json during a scan invalidates the local rows", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const read = await reader(root, id);
    const identity = join(folder, "bot.json");
    const bot = readBot(root, id);
    const page = await observe(read, {
      beforeList() {
        renameSync(identity, identity + ".old");
        writeFileSync(identity, JSON.stringify({ ...bot, createdAt: bot.createdAt + 1 }));
      },
    });
    expect(page).toMatchObject({ partial: true, bots: [{ scan: "unavailable" }], skills: [] });
  });

  it("#3610: a root changed during inspection contributes no file rows", async () => {
    const { root, id, folder } = setUp(["alpha", "beta"]);
    const read = await reader(root, id);
    const at = join(folder, "skills");
    let inspected = 0;
    let swapped = false;
    const page = await observe(read, {
      afterStat(path) {
        if (swapped || !path.endsWith("/SKILL.md")) return;
        if (++inspected < 2) return;
        swapped = true;
        renameSync(at, at + "-old");
        mkdirSync(at);
      },
    });
    expect(swapped).toBe(true);
    expect(page).toMatchObject({ partial: true, skills: [] });
  });

  it("#3610: even a discarded listing spends the global name budget and later roots stay closed", async () => {
    const { root, id, folder } = setUp([]);
    const others = ["Berry", "Cherry"].map(
      (name) => createBot(root, { name, agent: "codex", job: "Helps." }).id,
    );
    for (const bot of [id, ...others])
      for (const place of ["skills", ...PLACES])
        mkdirSync(join(root, bot, place), { recursive: true });
    const read = await reader(root, id, others);
    let names = 0;
    let roots = 0;
    const page = await observe(read, {
      listed(dir) {
        roots++;
        let count = 0;
        // Supply an overfull directory without making thousands of files.
        dir.readSync = () => {
          if (++count > 1001) return null;
          if (++names === 1) renameSync(join(folder, "skills"), join(folder, "old"));
          return { name: ".ignored-" + count } as fs.Dirent;
        };
      },
    });
    expect(names).toBe(4096);
    expect(roots).toBe(5);
    expect(page).toMatchObject({ partial: true, next: null, skills: [] });
    expect(page.bots.map((bot) => bot.scan)).toEqual(["partial", "partial", "partial"]);
  });

  it("#3610: blocks duplicate, case and Unicode clashes and refuses linked or oversized files", async () => {
    const { root, id, folder, outside } = setUp(["alpha", "beta", "gamma"]);
    const place = join(folder, ".agents/skills");
    for (const name of ["alpha", "Beta", "ｇamma"]) agentSkill(join(place, name));
    const skills = join(folder, "skills");
    for (const name of ["hard", "soft", "large"]) mkdirSync(join(skills, name));
    linkSync(join(outside, "alpha"), join(skills, "hard", "SKILL.md"));
    symlinkSync(join(outside, "alpha"), join(skills, "soft", "SKILL.md"));
    writeFileSync(join(skills, "large", "SKILL.md"), Buffer.alloc(BOT_FILE_MAX_BYTES + 1));
    const linked = tempDir("outside-place-");
    agentSkill(join(linked, "skills", "external"));
    symlinkSync(linked, join(folder, ".claude"));
    const read = await reader(root, id);
    const opened: number[] = [];
    const page = await observe(read, { opened: (stat) => opened.push(stat.ino) });
    for (const path of [linked, join(linked, "skills"), join(outside, "alpha")])
      expect(opened).not.toContain(lstatSync(path).ino);
    expect(page.partial).toBe(true);
    expect(
      page.skills
        .filter((s) => s.source === "conflict")
        .map((s) => s.name)
        .sort(),
    ).toEqual(["Beta", "alpha", "alpha", "beta", "gamma", "ｇamma"]);
    expect(new Set(page.skills.map((s) => s.id)).size).toBe(9);
    expect(page.skills.filter((s) => s.source === "unreadable")).toMatchObject([
      { name: "hard", fileVersion: null },
      { name: "large", fileVersion: null },
      { name: "soft", fileVersion: null },
    ]);
    expect(page.skills.every((s) => s.editable === false)).toBe(true);
  });

  it("#3610: the bot and skill limits hold to the last page without matching a cut bot's files", async () => {
    const { root, id } = setUp(["alpha"]);
    const read = await reader(root, id, [], (db) => {
      // 255 earlier bots, then this one and one beyond the bot limit. The first twenty
      // reports leave 116 skill rows for this bot, fewer than its complete report.
      const insert =
        db.prepare(`INSERT INTO bots (id,name,picture_json,agent,permissions,created_at,status)
        VALUES (?,?,'null','codex','full',1,'failed')`);
      const commands = JSON.stringify([
        { kind: "skill", name: "alpha", description: "Reported" },
        ...Array.from({ length: 198 }, (_, i) => ({ kind: "skill", name: "topic" + i })),
      ]);
      const report = db.prepare(
        "UPDATE bots SET commands_json=?,commands_at=1,commands_under=? WHERE id=?",
      );
      const under = JSON.stringify(["codex", "codex"]);
      db.exec("BEGIN");
      for (let i = 0; i < 255; i++) {
        const name = "a-" + i;
        insert.run(name, name);
        if (i < 20) report.run(commands, under, name);
      }
      insert.run("z-last", "Last");
      report.run(commands, under, id);
      db.exec("COMMIT");
    });
    let bots = 0;
    let skills = 0;
    const matches: SkillInventory["skills"] = [];
    let page = await read();
    for (let part = 0; part < 44; part++) {
      expect(page.partial).toBe(true);
      expect(page.offset).toBe(bots + skills);
      bots += page.bots.length;
      skills += page.skills.length;
      matches.push(...page.skills.filter((skill) => skill.botId === id && skill.name === "alpha"));
      if (page.next === null) break;
      page = await read({ after: page.next });
    }
    expect(page.next).toBeNull();
    expect([bots, skills]).toEqual([256, 4096]);
    expect(matches).toMatchObject([
      { place: "skills", reported: null, description: null, editable: false },
      { place: null, reported: true, description: "Reported" },
    ]);
  });

  it("#3610: an overfull skill root marks the scan partial and pages stay bounded", async () => {
    const { root, id, folder } = setUp([]);
    for (let i = 0; i <= PLACE_ENTRIES_MAX; i++) agentSkill(join(folder, "skills", "ink" + i));
    const read = await reader(root, id);
    const page = await read();
    expect(page.partial).toBe(true);
    expect(page.skills.length + page.bots.length).toBe(100);
    expect(page.next).toEqual(expect.any(String));
    expect(page.skills.every((s) => s.editable === false)).toBe(true);
  });
});
