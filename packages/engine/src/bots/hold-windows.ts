// On Windows, open each component relative to its parent without following reparse points.
// Listing and search still use paths. Open the folders before enumeration and keep their
// handles through the last lookup. Discard the result if the helper loses the handles.
import { basename } from "node:path";
import { Worker } from "node:worker_threads";
import type { Folder } from "./files.ts";

// Only the program is passed on the command line. The pipe carries one request per line:
// operation, number, volume, then pairs of file index and base64 UTF-16 name. A check of
// an absent entry has "-" for its index. Replies carry no paths or file contents.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ([IntPtr]::Size -ne 8) { exit 1 }
$type = [AppDomain]::CurrentDomain.DefineDynamicAssembly(
  [Reflection.AssemblyName]'FolderRead', [Reflection.Emit.AssemblyBuilderAccess]::Run
).DefineDynamicModule('FolderRead').DefineType('Nt', 'Public, Class')
$P = [IntPtr]; $U = [UInt32]; $B = [byte[]]
foreach ($call in @(
    @('NtCreateFile', @($P.MakeByRefType(), $U, $P, $B, $P, $U, $U, $U, $U, $P, $U)),
    @('NtQueryInformationFile', @($P, $B, $B, $U, $U)),
    @('NtQueryVolumeInformationFile', @($P, $B, $B, $U, $U)),
    @('NtClose', @($P)))) {
  $method = $type.DefinePInvokeMethod($call[0], 'ntdll.dll', 'Public, Static, PinvokeImpl',
    'Standard', [Int32], [Type[]]$call[1], 'Winapi', 'Unicode')
  $method.SetImplementationFlags('PreserveSig')
}
$Nt = $type.CreateType()
$M = [Runtime.InteropServices.Marshal]
$zero = [IntPtr]::Zero
$io = [byte[]]::new(16)
# OBJECT_ATTRIBUTES, then UNICODE_STRING. OBJ_CASE_INSENSITIVE uses Windows' normal
# lookup, including its per-directory case setting and short names.
$attr = $M::AllocHGlobal(64)
for ($at = 0; $at -lt 64; $at += 8) { $M::WriteInt64($attr, $at, 0) }
$M::WriteInt32($attr, 0, 48)
$M::WriteIntPtr($attr, 16, [IntPtr]::Add($attr, 48))
$M::WriteInt32($attr, 24, 0x40)

function Check([string[]]$words) {
  $parent = $zero
  for ($i = 3; $i -lt $words.Length; $i += 2) {
    $index = $words[$i]
    $name = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($words[$i + 1]))
    if ($i -eq 3) {
      if ($name -notmatch '^[a-z]:\\') { return 0 }
      $name = '\??\' + $name
    } elseif ($name -match '[:\\/\x00]' -or $name -eq '.' -or $name -eq '..' -or !$name) {
      return 0
    }
    $last = $i + 2 -eq $words.Length
    $folder = !$last -or $words[0] -eq 'folder'
    # SYNCHRONIZE and FILE_READ_ATTRIBUTES, with FILE_TRAVERSE on a folder,
    # FILE_READ_DATA on a file to read. FILE_OPEN_REPARSE_POINT on every open.
    $access = 0x100080
    # Share reads and writes, never deletion. A preview checks the open file again after reading.
    $share = 3
    if ($folder) { $access += 32 }
    elseif ($words[0] -eq 'file') { $access += 1 }
    $handle = $zero
    $text = $M::StringToHGlobalUni($name)
    try {
      $M::WriteIntPtr($attr, 8, $parent)
      $M::WriteInt16($attr, 48, [Int16]($name.Length * 2))
      $M::WriteInt16($attr, 50, [Int16]($name.Length * 2))
      $M::WriteIntPtr($attr, 56, $text)
      $status = $Nt::NtCreateFile([ref]$handle, $access, $attr, $io, $zero, 0, $share, 1, 0x200020, $zero, 0)
    } finally { $M::FreeHGlobal($text) }
    if ($status -lt 0) {
      # STATUS_OBJECT_NAME_NOT_FOUND, STATUS_OBJECT_PATH_NOT_FOUND, or an invalid name
      # such as a control character that NTFS cannot store.
      if ($index -eq '-' -and $last -and $status -in -1073741772,-1073741766,-1073741773) { return 1 }
      if ($status -eq -1073741790) { return 2 }
      # STATUS_SHARING_VIOLATION on the file itself means another program blocks the read.
      if ($status -eq -1073741757 -and $last -and $words[0] -eq 'file') { return 3 }
      return 0
    }
    $handles.Add($handle)
    $info = [byte[]]::new(40)
    if ($Nt::NtQueryInformationFile($handle, $io, $info, 40, 4) -lt 0) { return 0 }
    $flags = [BitConverter]::ToUInt32($info, 32)
    if (($flags -band 0x400) -ne 0 -or ($folder -and ($flags -band 16) -eq 0)) { return 0 }
    # FileIdInformation: reject volumes whose indices do not fit Node's 64-bit inode.
    if ($Nt::NtQueryInformationFile($handle, $io, $info, 24, 59) -lt 0) { return 0 }
    $id = [BitConverter]::ToUInt64($info, 8)
    if ($id -eq 0 -or $id -eq [UInt64]::MaxValue -or $id.ToString() -ne $index -or
        [BitConverter]::ToUInt64($info, 16) -ne 0) { return 0 }
    if ($i -eq 3) {
      $volume = [byte[]]::new(512)
      if ($Nt::NtQueryVolumeInformationFile($handle, $io, $volume, 512, 1) -lt 0) { return 0 }
      $serial = [BitConverter]::ToUInt32($volume, 8)
      if ($serial -eq 0 -or $serial.ToString() -ne $words[2]) { return 0 }
      if ($Nt::NtQueryVolumeInformationFile($handle, $io, $volume, 512, 5) -lt 0) { return 0 }
      if (([BitConverter]::ToUInt32($volume, 0) -band 0x01000000) -eq 0) { return 0 }
    }
    $parent = $handle
  }
  return 1
}

function CloseHandles($list) {
  foreach ($h in $list) { if ($Nt::NtClose($h) -lt 0) { exit 1 } }
}
$held = @{}
[Console]::Out.WriteLine("ready")
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $words = $line.Split(' ')
  $key = $words[1]
  if ($words[0] -eq 'end') {
    if (!$held.ContainsKey($key)) { exit 1 }
    CloseHandles $held[$key]
    $held.Remove($key)
    $result = 1
  } else {
    $handles = [Collections.Generic.List[IntPtr]]::new()
    $result = Check $words
    if ($result -eq 1 -and $words[0] -ne 'check') { $held.Add($key, $handles) }
    else { CloseHandles $handles }
  }
  [Console]::Out.WriteLine("$key $result")
}
`;

// The record and byte readers are synchronous. Keep the pipe on a worker so it can
// answer even then. Folder reads wait asynchronously, so other requests can arrive
// before the answer. The one PowerShell process answers in order.
const PIPE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const root = require("node:fs").realpathSync.native("\\\\?\\GLOBALROOT\\SystemRoot");
const path = require("node:path").join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const script = workerData;
const child = spawn(path, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
  env: { SystemRoot: root }, windowsHide: true, stdio: ["pipe", "pipe", "ignore"]
});
const waiting = [];
let dead = false;
function answer(result) {
  const { slot } = waiting.shift();
  Atomics.store(slot, 0, result);
  Atomics.notify(slot, 0);
}
function fail() {
  if (dead) return;
  dead = true;
  child.kill();
  while (waiting.length) answer(-1);
  parentPort.postMessage("failed");
}
process.once("exit", () => { if (!dead) child.kill(); });
parentPort.on("close", fail);
child.on("error", fail);
child.on("exit", fail);
child.stdin.on("error", fail);
child.stdout.on("error", fail);
createInterface({ input: child.stdout }).on("line", line => {
  if (line === "ready") return parentPort.postMessage("ready");
  const match = /^(\d+) ([0123])$/.exec(line);
  if (!match || !waiting.length || Number(match[1]) !== waiting[0].id) return fail();
  answer(Number(match[2]) + 1);
});
parentPort.on("message", request => {
  if (request === "stop") {
    fail();
    parentPort.close();
    return;
  }
  waiting.push(request);
  if (dead) answer(-1);
  else child.stdin.write(request.line + "\n");
});
`;

let pipe: Worker | undefined;
let serial = 0;
let idle: NodeJS.Timeout | undefined;
let held = 0;
let retryAt = 0;
let engines = 0;
/** The last engine began to close: a read still under way starts no helper. */
let closed = false;
let reporting = 0;
const closing = new Set<Promise<void>>();
/** How long one answer may take, once the helper is ready. */
const WAIT_MS = 5_000;
/**
 * How long PowerShell itself may take to start, as in `junctions.ts` and `scan.ts`: on a busy or slow
 * computer, or just after it starts, that can be far longer than an answer.
 */
const START_MS = 30_000;
let starting: Promise<void> | undefined;

// The pipe answers in order. Wait for its last outstanding reply without blocking the engine.
// A held directory alone doesn't occupy the pipe, and a file read needn't wait for its release.
let pending: Promise<unknown> | undefined;
export async function afterFolderRequests<T>(read: () => T): Promise<T> {
  if (process.platform === "win32") await warm();
  while (pending) await pending;
  return read();
}

/**
 * For a look nobody waits for: what `read` gives once the helper has just answered, so a slow one
 * doesn't hold the engine up; undefined without an answer. One that failed is started once more,
 * after its rest.
 */
export async function onceHelperAnswers<T>(read: () => T): Promise<T | undefined> {
  if (process.platform !== "win32") return read();
  const rest = pipe ? 0 : retryAt - Date.now();
  if (rest > 0) await new Promise<void>((go) => setTimeout(go, rest).unref());
  await afterFolderRequests(() => undefined);
  // Not a path, so the helper opens nothing and says no.
  const asked = request("check", "-", { dev: 0n, ino: 0n }, [], []);
  if (!asked) return undefined;
  await waitForReply(asked);
  return asked.worker === pipe ? read() : undefined;
}

function stop(worker: Worker): void {
  if (pipe !== worker) return;
  clearTimeout(idle);
  pipe = undefined;
  held = 0;
  // Only the worker owns the child handle. Let it kill that child and drain its pipes.
  if (worker.threadId === -1) return;
  worker.ref();
  const closed = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  closing.add(closed);
  void closed.then(() => closing.delete(closed));
  worker.postMessage("stop");
}

// If the helper cannot run, refuse the rest of a batch without starting it for every file.
function unavailable(worker: Worker): void {
  if (pipe !== worker) return;
  retryAt = Date.now() + 10_000;
  stop(worker);
}

function start(): Worker | undefined {
  if (closed || Date.now() < retryAt) return undefined;
  let worker: Worker;
  try {
    worker = new Worker(PIPE, {
      eval: true,
      execArgv: [],
      stderr: true,
      workerData: Buffer.from(SCRIPT, "utf16le").toString("base64"),
    });
    // Drain the worker's own stream without piping it to the engine's standard error.
    worker.stderr.resume();
  } catch {
    retryAt = Date.now() + 10_000;
    return undefined;
  }
  worker.on("error", () => unavailable(worker));
  worker.on("exit", () => unavailable(worker));
  worker.on("message", (message) => {
    if (message === "failed") unavailable(worker);
  });
  worker.unref();
  return worker;
}

/** Lets an idle helper stop. One that still starts has its whole `START_MS`, and rests once ready. */
function rest(worker: Worker): void {
  if (worker !== pipe || held !== 0 || starting) return;
  worker.unref();
  clearTimeout(idle);
  if (reporting === 0) idle = setTimeout(() => stop(worker), 10_000).unref();
}

/** Wait for startup off the engine thread, also on the first read after an idle stop. */
async function warm(): Promise<void> {
  if (!pipe) {
    const worker = (pipe = start());
    if (!worker) return;
    worker.ref();
    // Its "ready" can have come while the engine was busy, as it is when it opens a large record: that
    // is read first, and only one that hasn't come by then is too late.
    const late = () => void (starting === ready && unavailable(worker));
    const timer = setTimeout(() => setImmediate(late), START_MS);
    const ready = new Promise<void>((resolve) => {
      worker.once("message", () => resolve());
      worker.once("exit", () => resolve());
    }).then(() => {
      clearTimeout(timer);
      if (starting === ready) starting = undefined;
      rest(worker);
    });
    starting = ready;
  }
  await starting;
}

/** As `warm`, but goes on after `WAIT_MS` while a slow helper still starts. */
async function warmSoon(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    warm().then(() => pending),
    new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS))),
  ]);
  clearTimeout(timer);
}

/**
 * A turn can report files at any time, including after a long wait for an answer. `opening`: its own
 * engine's `openingWait`.
 */
export async function prepareReports(opening?: Promise<void>): Promise<() => void> {
  clearTimeout(idle);
  const first = reporting++ === 0;
  if (opening) await opening;
  // A new turn gets a fresh attempt even if a previous batch failed. Never restart per row.
  if (first && !pipe) retryAt = 0;
  await warmSoon();
  return () => {
    reporting--;
    if (pipe) rest(pipe);
  };
}

/**
 * For an engine that has opened, while its helper still starts: a wait of `WAIT_MS` at most, which
 * its own runs wait out before theirs (`prepareReports`). Without it a run that begins at once has
 * less time for its check than before the engine opened without waiting, and a report without one
 * can take another file for the run's.
 */
export function openingWait(): Promise<void> | undefined {
  return starting && warmSoon();
}

/**
 * Warm the shared helper on startup, which doesn't wait for it: what reads a file or a folder waits
 * itself (`warm`), as a run does for a while (`warmSoon`, `openingWait`). The last engine waits for
 * its child on shutdown: one that still starts is stopped at once, so nothing waits for it, and any
 * other once `rest` has ended.
 */
export function prepareFolderReads(): (rest?: Promise<unknown>) => Promise<void> {
  engines++;
  closed = false;
  void warm();
  return async (rest) => {
    if (--engines !== 0) return;
    closed = true;
    if (pipe && starting) stop(pipe);
    await rest;
    // A cancelled search may still be waiting for a late answer. Closing the last
    // engine releases those handles too, even if the helper never answers.
    // An engine that opened meanwhile keeps the helper.
    if (pipe && engines === 0) stop(pipe);
    await Promise.all(closing);
  };
}

function send(worker: Worker, id: number, line: string): Int32Array {
  clearTimeout(idle);
  const slot = new Int32Array(new SharedArrayBuffer(4));
  worker.postMessage({ id, line, slot });
  return slot;
}

/** What the helper says; undefined when it gave no answer. */
function answered(worker: Worker, slot: Int32Array): boolean | undefined {
  if (worker !== pipe) return undefined;
  const result = Atomics.load(slot, 0);
  if (result <= 0) {
    unavailable(worker);
    return undefined;
  }
  rest(worker);
  if (result === 3) throw Object.assign(new Error("access denied"), { code: "EACCES" });
  if (result === 4) throw Object.assign(new Error("file in use"), { code: "EBUSY" });
  return result === 2;
}

interface Request {
  worker: Worker;
  id: number;
  line: string;
}

function ask({ worker, id, line }: Request): boolean | undefined {
  if (worker !== pipe) return undefined;
  const slot = send(worker, id, line);
  Atomics.wait(slot, 0, 0, WAIT_MS);
  return answered(worker, slot);
}

type Seen = NonNullable<Folder["whole"]>;

/** False for a path that is never one in the folder; undefined while no helper can be asked. */
function request(
  operation: "folder" | "file" | "check",
  path: string,
  top: Seen,
  names: readonly string[],
  entries: readonly (Seen | undefined)[],
): Request | false | undefined {
  if (names.length !== entries.length || !path.isWellFormed()) return false;
  const word = (s: string) => Buffer.from(s, "utf16le").toString("base64");
  const id = ++serial;
  const fields = [operation, id, top.dev, top.ino, word(path)];
  for (const [at, part] of names.entries()) {
    if (!part.isWellFormed() || !part || part === "." || part === ".." || /[\\/\0:]/.test(part)) {
      return false;
    }
    const entry = entries[at];
    if (entry && entry.dev !== top.dev) return false;
    fields.push(entry?.ino ?? "-", word(part));
  }
  // A synchronous report must never wait for PowerShell startup, also after a lost helper.
  if (starting || (!pipe && reporting && operation === "check")) return undefined;
  const worker = (pipe ??= start());
  return worker && { worker, id, line: fields.join(" ") };
}

/**
 * One report or page may name thousands of files below one missing folder. Check that
 * first missing name once per batch, only for consecutive walks that still find it
 * absent directly under the same root. Never reuse facts about an existing entry.
 * These checks block the engine, so a batch asks nothing more once it has waited as long as one
 * answer may take. The check says undefined when it got no answer: the path stays unchecked.
 */
export function verifyPaths(path: string, top: Seen) {
  if (process.platform !== "win32") return undefined;
  let missing: string | undefined;
  let waited = 0;
  return (
    names: readonly string[],
    entries: readonly (Seen | undefined)[],
  ): boolean | undefined => {
    const absent = names.length === 1 && entries[0] === undefined ? names[0] : undefined;
    if (absent !== undefined && absent === missing) return true;
    missing = undefined;
    const check = request("check", path, top, names, entries);
    if (!check) return check;
    if (waited >= WAIT_MS) return undefined;
    const from = performance.now();
    const fits = ask(check);
    waited += performance.now() - from;
    if (!fits) return fits;
    missing = absent;
    return true;
  };
}

function pathRequest(
  folders: readonly Folder[],
  file?: { name: string; entry: Seen },
  operation: "file" | "check" = "file",
): Request | false | undefined {
  const top = folders[0] as Folder;
  if (!top.whole) return undefined;
  const entries: Seen[] = [];
  for (const folder of folders.slice(1)) {
    if (!folder.whole) return undefined;
    entries.push(folder.whole);
  }
  const names = folders.slice(1).map(({ path }) => basename(path));
  if (file) {
    entries.push(file.entry);
    names.push(file.name);
  }
  return request(file ? operation : "folder", top.path, top.whole, names, entries);
}

/** Release in finally. A lost holder invalidates the whole read. */
export function holdPath(
  folders: readonly Folder[],
  file: { name: string; entry: Seen },
): (() => boolean) | undefined {
  const open = pathRequest(folders, file);
  if (!open || !ask(open)) return undefined;
  const { worker, id } = open;
  held++;
  clearTimeout(idle);
  return () => {
    if (worker !== pipe) return false;
    held--;
    return ask({ worker, id, line: "end " + id }) === true;
  };
}

async function waitForReply({ worker, id, line }: Request): Promise<boolean> {
  if (worker !== pipe) return false;
  const slot = send(worker, id, line);
  const reply = Promise.resolve(Atomics.waitAsync(slot, 0, 0, WAIT_MS).value);
  pending = reply;
  try {
    await reply;
    return answered(worker, slot) === true;
  } finally {
    if (pending === reply) pending = undefined;
  }
}

/** While the folder is held, check one candidate as task.files does, without blocking the engine. */
export async function checkFolderFile(
  folders: readonly Folder[],
  name: string,
  entry: Seen,
): Promise<boolean> {
  if (!pipe) return false;
  const check = pathRequest(folders, { name, entry }, "check");
  return check ? waitForReply(check).catch(() => false) : false;
}

/** Neither starting the helper nor waiting for a folder to close blocks other engine work. */
export async function holdFolder(
  folders: readonly Folder[],
): Promise<(() => Promise<boolean>) | undefined> {
  await warm();
  const open = pathRequest(folders);
  if (!open) return undefined;
  const { worker, id } = open;
  // Count the pending request too. A synchronous read can finish while we wait.
  worker.ref();
  held++;
  const done = () => {
    if (worker !== pipe) return;
    held--;
    rest(worker);
  };
  let opened = false;
  try {
    opened = await waitForReply(open);
    if (!opened) return undefined;
    return () => waitForReply({ worker, id, line: "end " + id }).finally(done);
  } finally {
    if (!opened) done();
  }
}
