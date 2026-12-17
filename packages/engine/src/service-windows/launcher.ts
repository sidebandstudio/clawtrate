// The engine's launcher on Windows (#2109): a program of a few hundred bytes of x64 code, written
// here instruction by instruction, with no runtime of its own. Task Scheduler starts it as the
// person; it has no window, and the program it starts has none. Before anything else it reads its
// own token, and starts nothing when the token is elevated, or when that can't be read. It starts
// exactly the program its arguments name, with exactly the command line they give, in an
// environment made only of the names they keep from its own and the values they give, so nothing
// else of the person's environment reaches that program. It holds the program, and all the
// program starts, in a job that ends with the launcher, waits for it, and ends with its exit code.
//
// Its arguments are words of a letter, then UTF-8 text in base64url: p the program, c its command
// line, then the environment's entries in the order they go in: k a name kept from the launcher's
// own environment, when it is set there, and e a NAME=VALUE given. It ends with 120 for arguments
// it can't read, 121 when the program can't start, 122 when the program can't be held in the job,
// which then ends the program, and 123 when its token is elevated or can't be read.
import { Assembler, Cc, R, program, type Imports, type Space } from "./image.ts";

/** The launcher's exit codes of its own. */
export const LAUNCHER_EXIT = {
  unreadable: 120,
  unstarted: 121,
  unheld: 122,
  elevated: 123,
} as const;

const IMPORTS: Imports = [
  {
    dll: "kernel32.dll",
    functions: [
      "SetErrorMode",
      "GetCurrentProcess",
      "CloseHandle",
      "GetCommandLineW",
      "MultiByteToWideChar",
      "GetEnvironmentVariableW",
      "CreateJobObjectW",
      "SetInformationJobObject",
      "CreateProcessW",
      "AssignProcessToJobObject",
      "ResumeThread",
      "TerminateProcess",
      "WaitForSingleObject",
      "GetExitCodeProcess",
      "ExitProcess",
    ],
  },
  { dll: "advapi32.dll", functions: ["OpenProcessToken", "GetTokenInformation"] },
];

/** The environment block's room, in UTF-16 units: far more than a command line can fill. */
const BLOCK = 1 << 20;
/** The room of each decoded word, in bytes, and of the program and command line, in units. */
const WORD = 1 << 16;
const TEXT = 1 << 15;

const SPACE: Space = [
  { name: "token", size: 8 },
  { name: "elevation", size: 4 },
  { name: "got", size: 4 },
  { name: "code", size: 4 },
  // STARTUPINFOW, PROCESS_INFORMATION and JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64.
  { name: "startup", size: 104 },
  { name: "info", size: 24 },
  { name: "limits", size: 144 },
  { name: "bytes", size: WORD },
  { name: "program", size: 2 * TEXT },
  { name: "line", size: 2 * TEXT },
  { name: "block", size: 2 * BLOCK },
];

const at = (name: string, disp = 0) => ({ at: name, disp });
const SPACE_CHAR = 0x20;
const TAB = 0x09;

/** Starts nothing unless the launcher's own token reads as not elevated. */
function tokenCheck(a: Assembler): void {
  const fail = (cc: Cc) => a.j(cc, "elevated");
  // Elevated until its token says otherwise: a failed read starts nothing.
  a.put(at("elevation"), 1, 4);
  a.put(at("got"), 0, 4);
  a.callAt("GetCurrentProcess");
  a.mov(R.rcx, R.rax);
  a.set(R.rdx, 8); // TOKEN_QUERY
  a.lea(R.r8, at("token"));
  a.callAt("OpenProcessToken");
  a.test(R.rax, R.rax);
  fail(Cc.e);
  a.load(R.rcx, at("token"));
  a.set(R.rdx, 20); // TokenElevation
  a.lea(R.r8, at("elevation"));
  a.set(R.r9, 4);
  a.lea(R.rax, at("got"));
  a.store({ base: R.rsp, disp: 0x20 }, R.rax);
  a.callAt("GetTokenInformation");
  a.mov(R.rbx, R.rax, false);
  a.load(R.rcx, at("token"));
  a.callAt("CloseHandle");
  a.test(R.rbx, R.rbx);
  fail(Cc.e);
  a.cmp(at("got"), 4);
  fail(Cc.ne);
  a.cmp(at("elevation"), 0);
  fail(Cc.ne);
}

/** The launcher's code; with no `checksToken`, the stand-in's, which leaves out its token check. */
function code(checksToken: boolean): Assembler {
  const a = new Assembler();
  const fail = (cc: Cc, why: keyof typeof LAUNCHER_EXIT) => a.j(cc, why);

  a.sub(R.rsp, 0x68);
  // No dialog for a failure, here or in what it starts, which inherits this.
  a.set(R.rcx, 0x8003);
  a.callAt("SetErrorMode");

  if (checksToken) tokenCheck(a);

  // Its own name first, in quotes to the next quote mark, or to the first space or tab.
  a.callAt("GetCommandLineW");
  a.mov(R.rsi, R.rax);
  a.loadWord(R.rax, { base: R.rsi });
  a.cmp(R.rax, 0x22);
  a.j(Cc.ne, "bare");
  a.label("quoted");
  a.add(R.rsi, 2);
  a.loadWord(R.rax, { base: R.rsi });
  a.test(R.rax, R.rax);
  a.j(Cc.e, "words");
  a.cmp(R.rax, 0x22);
  a.j(Cc.ne, "quoted");
  a.add(R.rsi, 2);
  a.jmp("words");
  a.label("bare");
  a.loadWord(R.rax, { base: R.rsi });
  a.test(R.rax, R.rax);
  a.j(Cc.e, "words");
  a.cmp(R.rax, SPACE_CHAR);
  a.j(Cc.e, "words");
  a.cmp(R.rax, TAB);
  a.j(Cc.e, "words");
  a.add(R.rsi, 2);
  a.jmp("bare");

  // Then each word. r12 is where the block's next entry goes; r13 has bit 0 once the program is
  // read and bit 1 once its command line is.
  a.label("words");
  a.lea(R.r12, at("block"));
  a.alu("xor", R.r13, R.r13);
  a.label("word");
  a.loadWord(R.rax, { base: R.rsi });
  a.test(R.rax, R.rax);
  a.j(Cc.e, "read");
  a.cmp(R.rax, SPACE_CHAR);
  a.j(Cc.e, "between");
  a.cmp(R.rax, TAB);
  a.j(Cc.e, "between");
  a.mov(R.r14, R.rax, false);
  a.add(R.rsi, 2);
  a.call("decode");
  a.cmp(R.r14, 0x70); // p
  a.j(Cc.e, "take program");
  a.cmp(R.r14, 0x63); // c
  a.j(Cc.e, "take line");
  a.cmp(R.r14, 0x6b); // k
  a.j(Cc.e, "kept");
  a.cmp(R.r14, 0x65); // e
  a.j(Cc.e, "given");
  a.jmp("unreadable");
  a.label("between");
  a.add(R.rsi, 2);
  a.jmp("word");

  for (const [bit, into] of [
    [1, "program"],
    [2, "line"],
  ] as const) {
    a.label(`take ${into}`);
    a.testImm(R.r13, bit);
    fail(Cc.ne, "unreadable");
    a.or(R.r13, bit);
    a.lea(R.rdi, at(into));
    a.set(R.rbx, TEXT - 1);
    a.call("widen");
    a.put({ base: R.rdi, index: R.rax, scale: 2 }, 0, 2);
    a.jmp("word");
  }

  /** ebx = the block's room left past r12, in units, less `keep`; none left is unreadable. */
  const room = (from: R, keep: number) => {
    a.lea(R.rax, at("block.end"));
    a.alu("sub", R.rax, from, true);
    a.shift("shr", R.rax, 1, true);
    a.sub(R.rax, keep);
    fail(Cc.le, "unreadable");
    a.mov(R.rbx, R.rax, false);
  };

  // A name kept: written into the block, ended for a moment where its = goes, and looked up in
  // the launcher's own environment, whose value goes after it. Not set there, or set to nothing,
  // and nothing of it stays.
  a.label("kept");
  a.mov(R.rbp, R.r12);
  a.mov(R.rdi, R.r12);
  room(R.r12, 3);
  a.call("widen");
  a.lea(R.r12, { base: R.rbp, index: R.rax, scale: 2 });
  a.put({ base: R.r12 }, 0, 2);
  a.mov(R.rcx, R.rbp);
  a.lea(R.rdx, { base: R.r12, disp: 2 });
  room(R.rdx, 2);
  a.mov(R.r8, R.rbx);
  a.callAt("GetEnvironmentVariableW");
  a.mov(R.rax, R.rax, false);
  a.test(R.rax, R.rax);
  a.j(Cc.e, "unset");
  // A value too long for the room left gives the room it needs, never less than that room.
  a.alu("cmp", R.rax, R.rbx);
  fail(Cc.ae, "unreadable");
  a.put({ base: R.r12 }, 0x3d, 2);
  a.lea(R.r12, { base: R.r12, index: R.rax, scale: 2, disp: 2 });
  a.put({ base: R.r12 }, 0, 2);
  a.add(R.r12, 2);
  a.jmp("word");
  a.label("unset");
  a.mov(R.r12, R.rbp);
  a.jmp("word");

  // A NAME=VALUE given, written into the block, with an = after at least one character.
  a.label("given");
  a.mov(R.rbp, R.r12);
  a.mov(R.rdi, R.r12);
  room(R.r12, 2);
  a.call("widen");
  a.set(R.rcx, 1);
  a.label("equals");
  a.alu("cmp", R.rcx, R.rax);
  fail(Cc.ae, "unreadable");
  a.cmp({ base: R.rbp, index: R.rcx, scale: 2 }, 0x3d, 2);
  a.j(Cc.e, "named");
  a.inc(R.rcx);
  a.jmp("equals");
  a.label("named");
  a.lea(R.r12, { base: R.rbp, index: R.rax, scale: 2 });
  a.put({ base: R.r12 }, 0, 2);
  a.add(R.r12, 2);
  a.jmp("word");

  // Read: both the program and its command line, then the block's last zero, or two for an
  // empty block.
  a.label("read");
  a.cmp(R.r13, 3);
  fail(Cc.ne, "unreadable");
  a.lea(R.rax, at("block"));
  a.alu("cmp", R.r12, R.rax, true);
  a.j(Cc.ne, "ended");
  a.put({ base: R.r12 }, 0, 2);
  a.add(R.r12, 2);
  a.label("ended");
  a.put({ base: R.r12 }, 0, 2);

  // A job whose processes all end when its last handle, the launcher's, closes, and that a
  // process that fails unhandled ends with no dialog.
  a.alu("xor", R.rcx, R.rcx);
  a.alu("xor", R.rdx, R.rdx);
  a.callAt("CreateJobObjectW");
  a.test(R.rax, R.rax, true);
  fail(Cc.e, "unheld");
  a.mov(R.rbx, R.rax);
  a.put(at("limits", 16), 0x2000 | 0x400, 4);
  a.mov(R.rcx, R.rbx);
  a.set(R.rdx, 9); // JobObjectExtendedLimitInformation
  a.lea(R.r8, at("limits"));
  a.set(R.r9, 144);
  a.callAt("SetInformationJobObject");
  a.test(R.rax, R.rax);
  fail(Cc.e, "unheld");

  // The program, suspended until it is in the job, with no window, inheriting no handle, in the
  // environment made above, with no busy cursor.
  a.put(at("startup"), 104, 4);
  a.put(at("startup", 60), 0x80, 4);
  a.lea(R.rcx, at("program"));
  a.lea(R.rdx, at("line"));
  a.alu("xor", R.r8, R.r8);
  a.alu("xor", R.r9, R.r9);
  a.put({ base: R.rsp, disp: 0x20 }, 0, 8);
  a.put({ base: R.rsp, disp: 0x28 }, 0x4 | 0x400 | 0x08000000, 8);
  a.lea(R.rax, at("block"));
  a.store({ base: R.rsp, disp: 0x30 }, R.rax);
  a.put({ base: R.rsp, disp: 0x38 }, 0, 8);
  a.lea(R.rax, at("startup"));
  a.store({ base: R.rsp, disp: 0x40 }, R.rax);
  a.lea(R.rax, at("info"));
  a.store({ base: R.rsp, disp: 0x48 }, R.rax);
  a.callAt("CreateProcessW");
  a.test(R.rax, R.rax);
  fail(Cc.e, "unstarted");
  a.mov(R.rcx, R.rbx);
  a.load(R.rdx, at("info"));
  a.callAt("AssignProcessToJobObject");
  a.test(R.rax, R.rax);
  a.j(Cc.e, "loose");
  a.load(R.rcx, at("info", 8));
  a.callAt("ResumeThread");
  a.cmp(R.rax, -1);
  a.j(Cc.e, "loose");
  a.load(R.rcx, at("info"));
  a.set(R.rdx, -1); // INFINITE
  a.callAt("WaitForSingleObject");
  a.load(R.rcx, at("info"));
  a.lea(R.rdx, at("code"));
  a.callAt("GetExitCodeProcess");
  a.test(R.rax, R.rax);
  fail(Cc.e, "unstarted");
  a.load(R.rcx, at("code"), false);
  a.jmp("exit");

  // Started but not held: ended before it runs a single instruction of its own.
  a.label("loose");
  a.load(R.rcx, at("info"));
  a.set(R.rdx, LAUNCHER_EXIT.unheld);
  a.callAt("TerminateProcess");
  for (const why of ["unheld", "unstarted", "unreadable", "elevated"] as const) {
    a.label(why);
    a.set(R.rcx, LAUNCHER_EXIT[why]);
    a.jmp("exit");
  }
  // From anywhere, a call of the launcher's own included: the stack aligned again for the call.
  a.label("exit");
  a.and(R.rsp, -16, true);
  a.sub(R.rsp, 0x20);
  a.callAt("ExitProcess");
  a.int3();

  // decode: the base64url text at rsi, to the next space, tab or end, as bytes at `bytes`, their
  // count in r15, rsi left at its end. Text that is not base64url as written is unreadable, as
  // is text that gives no byte. It uses rax, rcx, rbx, rdi, r8 and r9, and calls nothing.
  a.label("decode");
  a.lea(R.rdi, at("bytes"));
  a.alu("xor", R.rbx, R.rbx);
  a.alu("xor", R.r8, R.r8);
  a.alu("xor", R.r9, R.r9);
  a.alu("xor", R.r15, R.r15);
  a.label("digit");
  a.loadWord(R.rax, { base: R.rsi });
  a.test(R.rax, R.rax);
  a.j(Cc.e, "decoded");
  a.cmp(R.rax, SPACE_CHAR);
  a.j(Cc.e, "decoded");
  a.cmp(R.rax, TAB);
  a.j(Cc.e, "decoded");
  a.lea(R.rcx, { base: R.rax, disp: -0x41 }, false);
  a.cmp(R.rcx, 25);
  a.j(Cc.be, "six");
  a.lea(R.rcx, { base: R.rax, disp: -0x61 }, false);
  a.cmp(R.rcx, 25);
  a.j(Cc.a, "number");
  a.add(R.rcx, 26, false);
  a.jmp("six");
  a.label("number");
  a.lea(R.rcx, { base: R.rax, disp: -0x30 }, false);
  a.cmp(R.rcx, 9);
  a.j(Cc.a, "sign");
  a.add(R.rcx, 52, false);
  a.jmp("six");
  a.label("sign");
  a.set(R.rcx, 62);
  a.cmp(R.rax, 0x2d); // -
  a.j(Cc.e, "six");
  a.set(R.rcx, 63);
  a.cmp(R.rax, 0x5f); // _
  a.j(Cc.e, "six");
  a.jmp("unreadable");
  a.label("six");
  a.shift("shl", R.rbx, 6);
  a.alu("or", R.rbx, R.rcx);
  a.add(R.r8, 6, false);
  a.add(R.rsi, 2);
  a.inc(R.r9);
  a.cmp(R.r8, 8);
  a.j(Cc.b, "digit");
  a.sub(R.r8, 8, false);
  a.mov(R.rcx, R.r8, false);
  a.mov(R.rax, R.rbx, false);
  a.shiftCl("shr", R.rax);
  a.cmp(R.r15, WORD, 8);
  fail(Cc.ae, "unreadable");
  a.storeNarrow({ base: R.rdi, index: R.r15 }, R.rax, 1);
  a.inc(R.r15, true);
  // Only the bits not yet written stay.
  a.set(R.rax, 1);
  a.shiftCl("shl", R.rax);
  a.dec(R.rax);
  a.alu("and", R.rbx, R.rax);
  a.jmp("digit");
  a.label("decoded");
  a.mov(R.rax, R.r9, false);
  a.and(R.rax, 3);
  a.cmp(R.rax, 1);
  fail(Cc.e, "unreadable");
  a.test(R.rbx, R.rbx);
  fail(Cc.ne, "unreadable");
  a.test(R.r15, R.r15, true);
  fail(Cc.e, "unreadable");
  a.ret();

  // widen: the bytes `decode` gave, as UTF-8, written as UTF-16 at rdi, at most ebx units; their
  // count in rax. Text that is not UTF-8, or too long, is unreadable.
  a.label("widen");
  a.sub(R.rsp, 0x38);
  a.set(R.rcx, 65001); // CP_UTF8
  a.set(R.rdx, 8); // MB_ERR_INVALID_CHARS
  a.lea(R.r8, at("bytes"));
  a.mov(R.r9, R.r15, false);
  a.store({ base: R.rsp, disp: 0x20 }, R.rdi);
  a.mov(R.rax, R.rbx, false);
  a.store({ base: R.rsp, disp: 0x28 }, R.rax);
  a.callAt("MultiByteToWideChar");
  a.mov(R.rax, R.rax, false);
  a.test(R.rax, R.rax);
  fail(Cc.e, "unreadable");
  a.add(R.rsp, 0x38);
  a.ret();
  return a;
}

/** The launcher's bytes, saying in its version resource that it is `marker`'s, and `version`. */
export function launcherImage(marker: string, version: string): Buffer {
  return image(code(true), marker, version);
}

/**
 * A stand-in for the launcher, for tests on a computer where every process is elevated, as on a
 * GitHub-hosted runner, where the launcher starts nothing: the same program without its token
 * check. `install` never writes it.
 */
export function launcherStandIn(marker: string, version: string): Buffer {
  return image(code(false), marker, version);
}

function image(code: Assembler, marker: string, version: string): Buffer {
  return program(code, IMPORTS, SPACE, {
    strings: [
      ["Comments", marker],
      ["FileDescription", "clawtrate-engine service launcher"],
      ["ProductName", "Clawtrate"],
      ["ProductVersion", version],
    ],
    fixed: [1, 0, 0, 0],
  });
}
