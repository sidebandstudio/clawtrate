// Runs the uninstall code of the Windows installer without Windows: electron-builder's pinned
// templates and packaging/installer.nsh, line by line, over made-up folders and a made-up registry.
// It knows only the instructions that code uses, and stops at any other. The search for a running
// app, the copy of a file and the start of a program are stood in for. What Windows itself does
// with the compiled installer is for e2e-updates/windows-links-install-modes.spec.ts.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(join(import.meta.dirname, "../package.json"));
const TEMPLATES = join(
  createRequire(require.resolve("electron-builder")).resolve("app-builder-lib/package.json"),
  "../templates/nsis",
);
const template = (name: string) => readFileSync(join(TEMPLATES, name), "utf8").replaceAll("\r", "");

export const UNINSTALLER = "Uninstall Clawtrate.exe";
const PLUGINS = "T:\\plugins";

const DEFINES: Record<string, string> = {
  APP_64: "",
  APP_EXECUTABLE_FILENAME: "Clawtrate.exe",
  APP_FILENAME: "Clawtrate",
  APP_ID: "app",
  APP_INSTALLER_STORE_FILE: "clawtrate-updater\\installer.exe",
  CLAWTRATE_UNINSTALLER: UNINSTALLER,
  CLAWTRATE_UPDATER_DIR: "clawtrate-updater",
  FOLDERID_UserProgramFiles: "{}",
  INSTALL_REGISTRY_KEY: "install",
  KF_FLAG_CREATE: "0",
  NSIS_MAX_STRLEN: "1024",
  PRODUCT_FILENAME: "Clawtrate",
  PRODUCT_NAME: "Clawtrate",
  SHORTCUT_NAME: "Clawtrate",
  allowToChangeInstallationDirectory: "",
  UNINSTALL_FILENAME: UNINSTALLER,
  UNINSTALL_REGISTRY_KEY: "uninstall",
};

/** Macros stood in for: the instruction each becomes, with its parameters. */
const STAND_INS: Record<string, [string[], string]> = {
  check64BitAndSetRegView: [[], ""],
  CLAWTRATE_FIND_PROCESS: [["FILE", "OUT"], "standin::find ${OUT}"],
  CLAWTRATE_KILL_PROCESS: [["FILE", "FORCE"], "standin::kill"],
  copyFile: [["FROM", "TO"], "standin::copy `${FROM}` `${TO}`"],
  GetDParameter: [["OUT"], 'StrCpy ${OUT} ""'],
  GetInQuotes: [["OUT", "TEXT"], "standin::quoted ${OUT} `${TEXT}`"],
  IS_POWERSHELL_AVAILABLE: [[], ""],
  UAC_RunElevated: [[], "standin::elevate"],
};

type Macro = { params: string[]; body: string };
type Line = { op: string; args: string[]; to?: number; end?: number };

/** The computer the code runs on. Paths are compared as Windows does, ignoring case. */
export class Computer {
  /** Each file with what is in it. A folder is there while it holds a file or is in `folders`. */
  readonly files = new Map<string, string>();
  readonly folders = new Set<string>();
  readonly registry = new Map<string, string>();
  /** The folders a Clawtrate runs from. */
  readonly running = new Set<string>();
  /** Files that can't be removed, for so many tries. */
  readonly held = new Set<string>();
  heldTries = Infinity;
  /** How many times no file can be read for its hash. */
  unreadable = 0;
  /** Everything the code did, in order. */
  readonly did: string[] = [];
  readonly nsh: string;

  constructor(nsh = readFileSync(join(import.meta.dirname, "../packaging/installer.nsh"), "utf8")) {
    this.nsh = nsh;
  }

  /** A copy of `version` in `folder`, holding `names`, registered for one account or for every user. */
  install(hive: "HKCU" | "HKLM", folder: string, version: string, names: string[]) {
    this.files.set(`${folder}\\${UNINSTALLER}`, `uninstaller ${version}: ${names.join("|")}`);
    for (const name of names) this.files.set(`${folder}\\${name}`, version);
    const mode = hive === "HKCU" ? "/currentuser" : "/allusers";
    this.registry.set(`${hive} install InstallLocation`, folder);
    this.registry.set(`${hive} uninstall UninstallString`, `"${folder}\\${UNINSTALLER}" ${mode}`);
  }

  has = (path: string) => this.read(path) !== undefined;
  hasFolder = (path: string) =>
    [...this.files.keys()].some((file) => under(file, path)) ||
    [...this.folders].some((one) => same(one, plain(path)) || under(one, path));
  read = (path: string) => [...this.files].find(([file]) => same(file, plain(path)))?.[1];
  drop(path: string): boolean {
    if ([...this.held].some((file) => same(file, plain(path))) && this.heldTries-- > 0)
      return false;
    for (const file of this.files.keys()) if (same(file, plain(path))) this.files.delete(file);
    return true;
  }
  /** What is left in `folder`, without the uninstaller. */
  left = (folder: string) =>
    [...this.files.keys()]
      .filter((file) => file.startsWith(`${folder}\\`))
      .map((file) => file.slice(folder.length + 1))
      .filter((file) => file !== UNINSTALLER)
      .sort();

  /**
   * Runs the uninstaller installed in `folder` as Windows does: from a copy, with that folder as its
   * own. `pick` is the copy chosen on the wizard's page. Returns the exit code.
   */
  uninstall(folder: string, args: string, pick?: "one" | "all"): number {
    const copy = "T:\\~nsu.tmp\\Un_A.exe";
    this.files.set(copy, this.read(`${folder}\\${UNINSTALLER}`)!);
    return this.start(copy, args, folder, pick);
  }

  /** The part of the installer that removes older copies, for one account or for every user. */
  setup(mode: "CurrentUser" | "all", folder: string, args: string): number {
    const section = template("installSection.nsh");
    const removal = section.slice(
      section.indexOf("!insertmacro uninstallOldVersion SHELL_CONTEXT"),
      section.indexOf("SetOutPath $INSTDIR"),
    );
    const run = new Run(this, false, "S:\\setup.exe", args, folder);
    run.vars.installmode = mode;
    run.vars.appexe = `${folder}\\Clawtrate.exe`;
    const context = `SetShellVarContext ${mode === "all" ? "all" : "current"}`;
    return run.finish(() => run.body(`${context}\n!insertmacro CHECK_APP_RUNNING\n${removal}`));
  }

  /** The installer's own steps around a new copy in `folder`: its links and entries. */
  register(folder: string, mode: "CurrentUser" | "all" = "all") {
    const run = new Run(this, false, "S:\\setup.exe", "/S", folder);
    Object.assign(run.vars, { installmode: mode, appexe: `${folder}\\Clawtrate.exe` });
    const context = `SetShellVarContext ${mode === "all" ? "all" : "current"}`;
    run.body(`${context}\n!insertmacro customInit\n!insertmacro customInstall`);
  }

  /** Starts an uninstaller's file, with `folder` as the one it is for. */
  start(file: string, args: string, folder: string, pick?: "one" | "all"): number {
    const run = new Run(this, true, file, args, folder);
    return run.finish(() => {
      run.call("un.onInit");
      if (pick) run.body(`!insertmacro setInstallModePer${pick === "one" ? "User" : "AllUsers"}`);
      run.uninstall();
    });
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A path as Windows reads it: one backslash between names, and none at the end. */
const plain = (path: string) => path.replace(/\\+/g, "\\").replace(/\\$/, "");

/** Whether `path` is inside `folder`. */
const under = (path: string, folder: string) =>
  path.toLowerCase().startsWith(`${plain(folder)}\\`.toLowerCase());

/** A program's code, read once for each uninstaller or installer. */
type Code = {
  macros: Map<string, Macro>;
  functions: Map<string, string>;
  compiled: Map<string, Line[]>;
  section: string;
};
const codes = new Map<string, Code>();

class Exit extends Error {}

/** One program: its variables, its stack and the code it is made of. */
class Run {
  readonly vars: Record<string, string> = {};
  private readonly code: Code;
  private readonly defines: Record<string, string>;
  private readonly stack: string[] = [];
  private errors = false;
  private silent = false;
  private level = 0;
  private hive = "HKCU";

  private readonly pc: Computer;
  private readonly parameters: string;
  /** Whether the step before was a condition that didn't hold. */
  private falling = false;

  constructor(pc: Computer, uninstaller: boolean, file: string, args: string, folder: string) {
    this.pc = pc;
    this.parameters = args;
    this.defines = { ...DEFINES, ...(uninstaller && { BUILD_UNINSTALLER: "" }) };
    this.silent = !uninstaller && /(^| )\/S( |$)/.test(args);
    Object.assign(this.vars, {
      appdata: "C:\\Data",
      desktop: "C:\\Desktop",
      exepath: file,
      instdir: folder,
      localappdata: "C:\\Local",
      pluginsdir: PLUGINS,
      programfiles: "C:\\Program Files (x86)",
      programfiles64: "C:\\Program Files",
      smprograms: "C:\\Menu",
      sysdir: "C:\\Windows",
      temp: "T:",
    });
    const list = uninstaller ? (pc.read(file) ?? "") : "";
    const key = [uninstaller, list.replace(/^[^:]*/, ""), pc.nsh].join();
    this.code = codes.get(key) ?? read(pc.nsh, uninstaller, list);
    codes.set(key, this.code);
  }

  uninstall() {
    this.body(this.code.section);
  }

  finish(work: () => void): number {
    try {
      work();
    } catch (error) {
      if (!(error instanceof Exit)) throw error;
    }
    return this.level;
  }

  /** The lines left after the compiler's own steps: conditions, macros and names. */
  private expand(text: string, names: Record<string, string>): string[] {
    const lines: string[] = [];
    const states: boolean[] = [];
    for (const raw of text.replace(/\\\n\s*/g, " ").split("\n")) {
      const line = raw.trim();
      if (!line || /^[;#]/.test(line)) continue;
      const [word = "", name = ""] = line.split(/\s+/);
      const test = /^!if(n?)(macro)?(n?)def$/.exec(word);
      if (test) {
        const known = test[2] ? this.code.macros.has(name) : name in this.defines;
        states.push(known !== Boolean(test[1] || test[3]));
      } else if (word === "!else") states.push(!states.pop());
      else if (word === "!endif") states.pop();
      else if (states.includes(false)) continue;
      else if (/^!insertmacro$/i.test(word)) {
        const [, called, ...args] = words(put(line, names));
        const macro = this.code.macros.get(called!);
        if (!macro) throw new Error(`No macro ${called}.`);
        const given = Object.fromEntries(macro.params.map((param, at) => [param, args[at] ?? ""]));
        lines.push(...this.expand(macro.body, { ...this.defines, ...given }));
      } else if (!/^(?:Var|SectionIn|!include|!define)$/.test(word)) lines.push(put(line, names));
    }
    return lines;
  }

  private compile(text: string): Line[] {
    const lines = this.expand(text, this.defines).map((line): Line => {
      const [op = "", ...args] = words(line);
      return { op: op.toLowerCase(), args };
    });
    // Each block's steps point to the next one and to its end.
    const open: number[][] = [];
    for (const [at, { op }] of lines.entries()) {
      if (/^\$\{(?:if|ifnot|for|do)\}$/.test(op)) open.push([at]);
      else if (/^\$\{(?:elseif|else|endif|next|loop)\}$/.test(op)) {
        const block = open.at(-1)!;
        lines[block.at(-1)!]!.to = at;
        block.push(at);
        if (/^\$\{(?:endif|next|loop)\}$/.test(op)) {
          open.pop();
          for (const step of block) lines[step]!.end = at;
          lines[at]!.to = block[0]!;
        }
      }
    }
    for (const [at, line] of lines.entries())
      if (/^\$\{exit(?:for|do)\}$/.test(line.op))
        line.to = lines.findIndex(
          ({ op, to }, end) => end > at && /^\$\{(?:next|loop)\}$/.test(op) && to! < at,
        );
    return lines;
  }

  call(name: string) {
    const text = this.code.functions.get(name);
    if (text === undefined) throw new Error(`No function ${name}.`);
    this.body(text);
  }

  body(text: string) {
    let lines = this.code.compiled.get(text);
    if (!lines) this.code.compiled.set(text, (lines = this.compile(text)));
    let steps = 0;
    for (let at = 0; at < lines.length;) {
      if (++steps > 20_000) throw new Error("The code never ends.");
      const next = this.step(lines, at);
      if (next === null) return;
      at = next;
    }
  }

  private set(name: string, value: string | number) {
    this.vars[name.slice(1).toLowerCase()] = String(value);
  }
  private text = (word = "") =>
    word.replace(/\$\\([rnt])|\$\$|\$(\w+)/g, (all, escape?: string, name?: string) =>
      escape ? "\n" : name ? (this.vars[name.toLowerCase()] ?? "") : all === "$$" ? "$" : all,
    );

  private holds(words: string[]): boolean {
    const [first = "", second = "", third = ""] = words;
    if (first.startsWith("${")) {
      const flag = (name: string) => ` ${this.parameters} `.includes(` ${name} `);
      const path = this.text(second);
      const answers: Record<string, () => boolean> = {
        "${errors}": () => {
          const errors = this.errors;
          this.errors = false;
          return errors;
        },
        "${fileexists}": () =>
          this.pc.has(path) || this.pc.hasFolder(path.replace(/\\\*\.\*$/, "")),
        "${isdeleteappdata}": () => flag("--delete-app-data"),
        "${isforallusers}": () => flag("/allusers"),
        "${isforcurrentuser}": () => flag("/currentuser"),
        "${iskeepshortcuts}": () => flag("--keep-shortcuts"),
        "${isupdated}": () => flag("--updated"),
        "${runningx64}": () => true,
        "${silent}": () => this.silent,
        // Elevated from the start: the hand-over to an elevated copy isn't stood in for.
        "${uac_isadmin}": () => true,
        "${uac_isinnerinstance}": () => false,
      };
      const answer = answers[first.toLowerCase()];
      if (!answer) throw new Error(`No condition ${first}.`);
      return answer();
    }
    const [a, b] = [this.text(first), this.text(third)];
    if (second === "==") return same(a, b);
    if (second === "!=") return !same(a, b);
    if (second === "=") return Number(a) === Number(b);
    if (second === "<>") return Number(a) !== Number(b);
    if (second === ">") return Number(a) > Number(b);
    throw new Error(`No comparison ${second}.`);
  }

  /** One instruction. Returns the next one's place, or null at the end of the function. */
  private step(lines: Line[], at: number): number | null {
    const { op, args, to = 0, end = 0 } = lines[at]!;
    const { pc } = this;
    const value = (index: number) => this.text(args[index]);
    const jump = (where = "") => {
      if (where === "" || where === "0") return at + 1;
      if (/^[+-]\d+$/.test(where)) return at + Number(where);
      const label = lines.findIndex((line) => line.op === `${where.toLowerCase()}:`);
      if (label < 0) throw new Error(`No label ${where}.`);
      return label;
    };
    const attributes = (path: string) => (pc.has(path) ? 0x20 : pc.hasFolder(path) ? 0x10 : -1);

    if (/^\w+:$/.test(op)) return at + 1;
    switch (op) {
      case "${if}":
      case "${ifnot}":
      case "${elseif}": {
        // Reached from the step before it, an "else if" is the end of a block that ran.
        if (op === "${elseif}" && !this.falling) return end;
        this.falling = false;
        let result = this.holds(args) !== (op === "${ifnot}");
        let last = at;
        for (;;) {
          const more = /^\$\{(and|or)if(not)?\}$/.exec(lines[last + 1]!.op);
          if (!more) break;
          last++;
          if (more[1] === "and" ? result : !result)
            result = this.holds(lines[last]!.args) !== Boolean(more[2]);
        }
        if (result) return last + 1;
        this.falling = true;
        return to;
      }
      case "${else}":
        if (!this.falling) return end;
        this.falling = false;
        return at + 1;
      case "${endif}":
        this.falling = false;
        return at + 1;
      case "${for}":
        this.set(args[0]!, value(1));
        return at + 1;
      case "${next}": {
        const [name, , last] = lines[to]!.args;
        this.set(name!, Number(this.text(name)) + 1);
        return Number(this.text(name)) > Number(this.text(last)) ? at + 1 : to + 1;
      }
      case "${do}":
        return at + 1;
      case "${loop}":
        return to + 1;
      case "${exitdo}":
      case "${exitfor}":
        return to + 1;
      case "${getparameters}":
        this.set(args[0]!, this.parameters);
        break;
      case "${getoptions}":
        this.errors = !` ${value(0)} `.includes(` ${value(1)} `);
        break;
      case "${getprocessinfo}":
        for (const name of args.slice(1)) this.set(name, "");
        break;
      case "${stdutils.hashfile}": {
        const bytes = pc.unreadable-- > 0 ? undefined : pc.read(value(2));
        // As long as a real one, and the same for the same bytes.
        this.set(
          args[0]!,
          bytes === undefined ? "error" : `${bytes}${".".repeat(128)}`.slice(0, 128),
        );
        break;
      }
      case "standin::find": {
        const found = [...pc.running].some((folder) => same(folder, plain(this.vars.instdir!)));
        pc.did.push(`look for a running Clawtrate in ${this.vars.instdir}`);
        this.set(args[0]!, found ? 0 : 1);
        break;
      }
      case "standin::kill":
        pc.did.push(`close Clawtrate in ${this.vars.instdir}`);
        for (const one of pc.running)
          if (same(one, plain(this.vars.instdir!))) pc.running.delete(one);
        break;
      case "standin::copy": {
        // CopyFiles leaves an older file at the target when there is nothing to copy.
        const bytes = pc.read(value(0));
        this.errors = bytes === undefined;
        if (bytes !== undefined) pc.files.set(plain(value(1)), bytes);
        break;
      }
      case "standin::quoted":
        this.set(args[0]!, /"([^"]*)"/.exec(value(1))?.[1] ?? "");
        break;
      case "execwait": {
        const [, file = "", rest = ""] = /^"([^"]*)" (.*)$/.exec(value(0))!;
        const [, given = "", folder = ""] = /^(.*) _\?=(.*)$/.exec(rest)!;
        const known = pc.read(file)?.startsWith("uninstaller ");
        this.errors = !known;
        if (!known) break;
        pc.did.push(`start ${file} ${given} for ${folder}`);
        this.set(args[1]!, pc.start(file, given, folder));
        break;
      }
      case "system::call": {
        const call = args[0]!;
        const look = /GetFileAttributesW\(w r(\d)\) i\.r(\d)/.exec(call);
        if (look) {
          const found = attributes(this.vars[look[1]!]!);
          this.set(`$${look[2]}`, found);
          if (args.includes("?e") || call.endsWith("?e")) this.stack.push(found < 0 ? "2" : "0");
        } else if (call.includes("SHGetKnownFolderPath")) this.set("$1", 1);
        else if (!call.includes("SHChangeNotify")) throw new Error(`No call ${call}.`);
        break;
      }
      case "call":
        this.call(args[0]!);
        break;
      case "push":
        this.stack.push(value(0));
        break;
      case "pop":
        this.errors = this.stack.length === 0;
        this.set(args[0]!, this.stack.pop() ?? "");
        break;
      case "exch": {
        const top = this.stack.pop() ?? "";
        this.stack.push(value(0));
        this.set(args[0]!, top);
        break;
      }
      case "strcpy": {
        const text = value(1);
        const from = Number(value(3) || 0);
        const rest = text.slice(from);
        const count = value(2);
        this.set(args[0]!, count === "" ? rest : rest.slice(0, Number(count)));
        break;
      }
      case "strlen":
        this.set(args[0]!, value(1).length);
        break;
      case "intop": {
        const [a, b] = [Number(value(1)), Number(value(3))];
        this.set(args[0]!, args[2] === "&" ? a & b : args[2] === "-" ? a - b : a + b);
        break;
      }
      case "strcmp":
        return jump(same(value(0), value(1)) ? args[2] : args[3]);
      case "iferrors": {
        const errors = this.errors;
        this.errors = false;
        return jump(errors ? args[0] : args[1]);
      }
      case "goto":
        return jump(args[0]);
      case "return":
        return null;
      case "clearerrors":
        this.errors = false;
        break;
      case "seterrors":
        this.errors = true;
        break;
      case "setsilent":
        this.silent = true;
        break;
      case "setshellvarcontext":
        this.hive = args[0] === "all" ? "HKLM" : "HKCU";
        break;
      case "readregstr": {
        const found = pc.registry.get(`${this.root(args[1]!)} ${value(2)} ${value(3)}`);
        this.errors ||= found === undefined;
        this.set(args[0]!, found ?? "");
        break;
      }
      case "writeregstr":
        pc.registry.set(`${this.root(args[0]!)} ${value(1)} ${value(2)}`, value(3));
        break;
      case "deleteregkey": {
        const key = `${this.root(args[0]!)} ${value(1)}`;
        pc.did.push(`remove key ${key}`);
        for (const name of pc.registry.keys())
          if (name.startsWith(`${key} `)) pc.registry.delete(name);
        break;
      }
      case "delete":
        if (pc.has(value(0))) {
          pc.did.push(`delete ${plain(value(0))}`);
          if (!pc.drop(value(0))) this.errors = true;
        }
        break;
      case "rename": {
        const bytes = pc.read(value(0));
        if (bytes === undefined || !pc.drop(value(0))) this.errors = true;
        else {
          pc.did.push(`move ${plain(value(0))}`);
          pc.files.set(plain(value(1)), bytes);
        }
        break;
      }
      case "createdirectory":
        pc.folders.add(plain(value(0)));
        break;
      case "rmdir": {
        const path = value(args.length - 1);
        if (args.length > 1) throw new Error(`Removes ${path} with everything in it.`);
        const holds = [...pc.files.keys(), ...pc.folders].some((one) => under(one, path));
        if (holds) this.errors = true;
        else pc.folders.delete(plain(path));
        break;
      }
      case "messagebox": {
        const silent = args.indexOf("/SD");
        const buttons = args.slice(silent > 0 ? silent + 2 : 2);
        // A person presses OK or Cancel, never Retry. A silent run with no answer waits for one.
        const answer = this.silent ? (silent > 0 ? args[silent + 1] : undefined) : "IDOK";
        if (!this.silent || silent < 0) pc.did.push(`message: ${value(1)}`);
        return answer && buttons[0] === answer ? jump(buttons[1]) : at + 1;
      }
      case "seterrorlevel":
        this.level = Number(args[0]);
        break;
      case "abort":
        this.level = 2;
        throw new Exit();
      case "quit":
        throw new Exit();
      case "detailprint":
      case "setoutpath":
      case "sleep":
      case "${logset}":
      case "winshell::uninstappusermodelid":
      case "winshell::uninstshortcut":
        break;
      default:
        throw new Error(`No instruction ${op} ${args.join(" ")}.`);
    }
    return at + 1;
  }

  private root(name: string): string {
    const named = this.text(name);
    if (named === "SHELL_CONTEXT") return this.hive;
    return /^(?:HKCU|HKEY_CURRENT_USER)$/.test(named) ? "HKCU" : "HKLM";
  }
}

/** The macros, functions and uninstall section of one program. `list` names an uninstaller's files. */
function read(nsh: string, uninstaller: boolean, list: string): Code {
  const macros = new Map<string, Macro>();
  const functions = new Map<string, string>();
  const main = template(uninstaller ? "uninstaller.nsh" : "include/installUtil.nsh");
  for (const text of [
    template("common.nsh"),
    template("multiUser.nsh"),
    template("assistedInstaller.nsh"),
    template("include/allowOnlyOneInstallerInstance.nsh"),
    main,
    nsh,
  ]) {
    for (const [, name, params, body] of text.matchAll(
      /^[ \t]*!macro (\S+)([^\n]*)\n([\s\S]*?)^[ \t]*!macroend/gm,
    ))
      macros.set(name!, { params: params!.split(/\s+/).filter(Boolean), body: body! });
    for (const [, name, body] of text.matchAll(
      /^[ \t]*Function (\S+)\n([\s\S]*?)^[ \t]*FunctionEnd/gm,
    ))
      functions.set(name!, body!);
  }
  for (const [name, [params, body]] of Object.entries(STAND_INS))
    macros.set(name, { params, body });
  // The names an uninstaller was compiled with, as packaging/installed-files.ts lists them.
  const names = /^uninstaller [^:]*: (.*)$/.exec(list)?.[1]?.split("|") ?? [];
  const folders = names.filter((name) => name.includes("\\")).map((name) => name.split("\\")[0]!);
  const each = (items: string[]) => ({
    params: ["DO"],
    body: items.map((item) => `!insertmacro \${DO} "${item}"`).join("\n"),
  });
  macros.set("CLAWTRATE_FILES", each(names));
  macros.set("CLAWTRATE_FOLDERS", each([...new Set(folders)]));
  const section = /^Section "un\.[^\n]*\n([\s\S]*?)^SectionEnd/m.exec(main)?.[1] ?? "";
  return { macros, functions, compiled: new Map(), section };
}

/** Puts the values of `names` where a line has them as ${name}. */
function put(line: string, names: Record<string, string>): string {
  const known = new Map(Object.entries(names).map(([name, value]) => [name.toLowerCase(), value]));
  return line.replace(
    /\$\{([\w.]+)\}/g,
    (all, name: string) => known.get(name.toLowerCase()) ?? all,
  );
}

/** A line's words. Quotes hold one together, and what follows a comment sign is left out. */
function words(line: string): string[] {
  const found: string[] = [];
  for (const [all, a, b, c] of line.matchAll(/"((?:\$\\"|[^"])*)"|'([^']*)'|`([^`]*)`|[^\s]+/g)) {
    if (/^[;#]/.test(all)) break;
    found.push(a ?? b ?? c ?? all);
  }
  return found;
}
