// Windows can rename or remove the file it checks, without looking up its name again.
// Node's rename replaces the destination and unlink cannot take a file descriptor.
import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";

export interface WindowsFile {
  readonly path: string;
  readonly folder: string;
  readonly file: string;
}

// Bind only the handle operations we need, in memory. No compiler or temporary script.
// BY_HANDLE_FILE_INFORMATION contains the creation time in 100 ns ticks since 1601,
// the volume serial at 28 and the two halves of the file index at 44 and 48.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Files'), 'Run')
$api = $assembly.DefineDynamicModule('Files').DefineType('Files', 'Public')
function Declare($name, $result, [type[]]$parameters) {
  $method = $api.DefinePInvokeMethod($name,'kernel32.dll','Public,Static,PinvokeImpl','Standard',$result,$parameters,'Winapi','Unicode')
  $method.SetImplementationFlags('PreserveSig')
}
Declare CreateFileW ([IntPtr]) @([string],[int],[int],[IntPtr],[int],[int],[IntPtr])
Declare GetFileInformationByHandle ([bool]) @([IntPtr],[byte[]])
Declare SetFileInformationByHandle ([bool]) @([IntPtr],[int],[byte[]],[int])
$kernel = $api.CreateType()
function Identity($raw, $directory) {
  $info = [byte[]]::new(52)
  if (-not $kernel::GetFileInformationByHandle($raw,$info)) { throw 'No file information' }
  $flags = [BitConverter]::ToUInt32($info,0)
  if (($flags -band 0x400) -or [bool]($flags -band 0x10) -ne $directory) { throw 'Wrong kind' }
  if (-not $directory -and [BitConverter]::ToUInt32($info,40) -ne 1) { throw 'Extra name' }
  $volume = [BitConverter]::ToUInt32($info,28)
  $index = ([uint64][BitConverter]::ToUInt32($info,44) -shl 32) -bor [BitConverter]::ToUInt32($info,48)
  $birth = ([BitConverter]::ToInt64($info,4) - 116444736000000000L) * 100L
  if ($birth -eq 0) { throw 'Missing creation time' }
  return ('{0}:{1}:{2}' -f $volume,$index,$birth)
}
function OpenChecked($path, $id, $directory) {
  # Open the reparse point itself. Deny renames and deletes until the operation ends.
  $access = if ($directory) { 0x81 } elseif ($expected) { 0x10081 } else { 0x10080 }
  $share = if ($expected -and -not $directory) { 1 } else { 3 }
  $raw = $kernel::CreateFileW($path,$access,$share,[IntPtr]::Zero,3,0x02200000,[IntPtr]::Zero)
  $file = [Microsoft.Win32.SafeHandles.SafeFileHandle]::new($raw,$true)
  $handles.Add($file)
  if ($file.IsInvalid) { throw 'Unavailable' }
  if ($id -cne (Identity $raw $directory)) { throw 'File changed' }
  return $file
}
# Return 1 for success, 2 for an unavailable handle and 3 for refusal.
function Change($fields) {
  $to = $fields[6]
  $expected = $fields[7]
  $size = $fields[8]
  $handles = [Collections.Generic.List[IDisposable]]::new()
  try {
    $null = OpenChecked $fields[0] $fields[1] $true
    if ($to) { $null = OpenChecked $fields[4] $fields[5] $true }
    $file = OpenChecked $fields[2] $fields[3] $false
    $handle = $file.DangerousGetHandle()
    if ($expected) {
      $stream = [IO.FileStream]::new($file,[IO.FileAccess]::Read)
      $handles.Add($stream)
      if ($stream.Length -ne [long]$size) { throw 'Wrong length' }
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
      finally { $sha.Dispose() }
      if ($hash -ne $expected) { throw 'Changed bytes' }
    }
    if (-not $to) {
      # FileDispositionInfo. Only this handle's file is marked for deletion.
      if (-not $kernel::SetFileInformationByHandle($handle,4,[byte[]]@(1),1)) { throw 'Cannot discard' }
    } else {
      # FileRenameInfo. Leave ReplaceIfExists and RootDirectory zero.
      $name = [Text.Encoding]::Unicode.GetBytes($to)
      $lengthAt = 2 * [IntPtr]::Size
      $info = [byte[]]::new($lengthAt + 4 + $name.Length + 2)
      [BitConverter]::GetBytes($name.Length).CopyTo($info,$lengthAt)
      $name.CopyTo($info,$lengthAt + 4)
      if (-not $kernel::SetFileInformationByHandle($handle,3,$info,$info.Length)) { throw 'Cannot move' }
      if ($expected) {
        # A recently deleted destination can lend its creation time to the new
        # file. Read it through the same handle before releasing the name.
        $before = $fields[3].Split(':')
        $after = (Identity $handle $false).Split(':')
        if ($after[0] -cne $before[0] -or $after[1] -cne $before[1]) { throw 'File changed' }
        return ('1:' + $after[2])
      }
    }
    return 1
  } catch {
    if ($_.Exception.Message -eq 'Unavailable') { return 2 }
    return 3
  } finally {
    foreach ($handle in $handles) { $handle.Dispose() }
  }
}
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))
  [Console]::Out.WriteLine((Change ($text.Split([char]0))))
  [Console]::Out.Flush()
}
`;

// An upload can wait for a cold PowerShell without blocking the engine. Synchronous
// callers still have to leave room in the desktop's five-second stop.
const READY_MS = 20_000;
const SYNC_START_MS = 3_500;
const CHANGE_MS = 1_500;
const GUARD_MS = 500;
const PIPE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { shell, args, env, status } = workerData;
let child;
let ready = false;
let startupUntil;
let pending;
let deadline;
let stopped = false;
function stop() {
  if (stopped) return;
  stopped = true;
  clearTimeout(deadline);
  parentPort.close();
  try {
    if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  } finally {
    Atomics.store(status, 0, -1);
    Atomics.notify(status, 0);
  }
}
function send() {
  if (performance.now() >= pending.until || Atomics.load(status, 0) !== 0) return stop();
  try {
    child.stdin.write(pending.line + "\n");
  } catch {
    stop();
  }
}
function answer(line) {
  if (stopped) return;
  if (!ready) {
    if (line !== "READY" || performance.now() >= startupUntil || Atomics.load(status, 0) === -1) return stop();
    ready = true;
    parentPort.postMessage("READY");
    if (pending) send();
    else clearTimeout(deadline);
    return;
  }
  if (!pending || performance.now() >= pending.until) return stop();
  if (pending.birth && line !== "2" && line !== "3") {
    const match = /^1:(-?[1-9]\d{0,18})$/.exec(line);
    if (!match) return stop();
    const birth = BigInt(match[1]);
    if (BigInt.asIntN(64, birth) !== birth) return stop();
    Atomics.store(pending.birth, 0, birth);
    line = "1";
  } else if (!/^[123]$/.test(line)) return stop();
  clearTimeout(deadline);
  pending = undefined;
  if (Atomics.compareExchange(status, 0, 0, Number(line)) !== 0) return stop();
  Atomics.notify(status, 0);
}
parentPort.on("close", stop);
parentPort.on("message", request => {
  if (stopped) return;
  if (!request) {
    if (!ready || pending) return stop();
    deadline = setTimeout(stop, 200);
    child.stdin.end();
    return;
  }
  const until = ready || !child ? request.until : Math.min(request.until, startupUntil);
  const left = until - performance.now();
  if (pending || left <= 0 || Atomics.load(status, 0) !== 0) return stop();
  clearTimeout(deadline);
  deadline = setTimeout(stop, left);
  if (!child) {
    // Claim the child before spawn. A missed stop message must not leave it
    // running after the worker that owns its handle has gone away.
    if (Atomics.compareExchange(status, 1, 0, 1) !== 0) return stop();
    const cancelled = Atomics.waitAsync(status, 1, 1);
    if (!cancelled.async) return stop();
    cancelled.value.then(stop);
    startupUntil = until;
    try {
      child = spawn(shell, args, { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      child.on("error", stop);
      child.on("exit", stop);
      child.stdin.on("error", stop);
      createInterface({ input: child.stdout }).on("error", stop).on("line", answer).on("close", stop);
    } catch {
      return stop();
    }
  }
  if (request.line === undefined) return;
  pending = request;
  if (ready) send();
});
`;

function start() {
  const root = realpathSync.native("\\\\?\\GLOBALROOT\\SystemRoot");
  const shell = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // A single synchronous caller. Zero means waiting, -1 permanently retires this worker.
  // The second word records whether the worker can have a live child.
  const status = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(PIPE, {
    eval: true,
    execArgv: [],
    // The worker has its own pipes. Don't attach listeners to the engine's streams.
    stdout: true,
    stderr: true,
    workerData: {
      shell,
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      status,
      env: {
        SystemRoot: root,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        TMPDIR: process.env.TMPDIR,
      },
    },
  });
  worker.once("message", (line) => {
    if (helper?.worker !== worker || helper.ready) return;
    if (line === "READY" && Atomics.load(status, 0) !== -1) markReady(helper);
    else fail();
  });
  const failed = () => {
    if (helper?.worker === worker) fail();
  };
  worker.once("error", failed);
  worker.once("exit", failed);
  worker.unref();
  return { worker, status, ready: false, waiting: new Set<() => void>() };
}

let helper: ReturnType<typeof start> | undefined;
let timer: NodeJS.Timeout | undefined;
let retry: NodeJS.Timeout | undefined;
let engines = 0;
const closing = new Set<Promise<void>>();

function markReady(current: ReturnType<typeof start>): void {
  clearTimeout(timer);
  timer = setTimeout(stop, 30_000).unref();
  current.ready = true;
  for (const wake of current.waiting) wake();
}

function fail(): void {
  // A sweep or a stop queued behind this call must not wait again for each file.
  retry = setTimeout(() => (retry = undefined), 5_000).unref();
  stop();
}

function stop(): void {
  clearTimeout(timer);
  if (!helper) return;
  const { worker, status, waiting } = helper;
  helper = undefined;
  Atomics.store(status, 0, -1);
  for (const wake of waiting) wake();
  if (worker.threadId === -1) return;
  worker.ref();
  const closed = new Promise<void>((done) => {
    const limit = setTimeout(() => {
      // Once it owns a child, only the worker can stop it by handle. Wake
      // that worker independently of the message port. Otherwise prevent it
      // from ever spawning and terminate it. In both cases wait for exit.
      if (Atomics.exchange(status, 1, -1) === 1) Atomics.notify(status, 1);
      else void worker.terminate();
    }, GUARD_MS);
    worker.once("exit", () => {
      clearTimeout(limit);
      done();
    });
    worker.postMessage(null);
  });
  closing.add(closed);
  void closed.then(() => closing.delete(closed));
}

/** Engines in one process share the helper, including while they discard unfinished uploads. */
export function retainWindowsFiles(): () => Promise<void> {
  engines++;
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    if (--engines) return;
    clearTimeout(retry);
    retry = undefined;
    stop();
    await Promise.all(closing);
  };
}

/** Wait for the bindings alone. A connection can leave without cancelling another's wait. */
export function prepareWindowsFiles(signal: AbortSignal): Promise<void> | undefined {
  if (process.platform !== "win32" || signal.aborted) return;
  if (retry) throw changeError(-1);
  if (!helper) {
    try {
      const until = performance.now() + READY_MS;
      helper = start();
      helper.worker.postMessage({ until });
      timer = setTimeout(fail, READY_MS + GUARD_MS);
    } catch {
      fail();
      throw changeError(-1);
    }
  }
  const current = helper;
  if (current.ready) return;
  return new Promise<void>((resolve, reject) => {
    const wake = () => {
      signal.removeEventListener("abort", wake);
      current.waiting.delete(wake);
      if (signal.aborted) {
        if (helper === current && !current.ready && !current.waiting.size) stop();
      } else if (helper !== current) {
        reject(changeError(-1));
        return;
      }
      resolve();
    };
    current.waiting.add(wake);
    signal.addEventListener("abort", wake, { once: true });
  });
}

/** An earlier waiter may have lost the helper during its own change. Never start
 * a new file (or another launch) on the strength of a stale readiness signal. */
export function checkWindowsFiles(): void {
  if (!helper?.ready || Atomics.load(helper.status, 0) === -1) throw changeError(-1);
}

function request(line: string, birth?: BigInt64Array): number {
  if (retry) return -1;
  clearTimeout(timer);
  const until = performance.now() + (helper?.ready ? CHANGE_MS : SYNC_START_MS);
  try {
    const current = (helper ??= start());
    const { worker, status } = current;
    if (Atomics.exchange(status, 0, 0) !== -1) {
      worker.postMessage({ line, until, birth });
      Atomics.wait(status, 0, 0, until + GUARD_MS - performance.now());
      const result = Atomics.compareExchange(status, 0, 0, -1);
      if (result > 0) {
        // A synchronous call can finish before the engine processes the READY message.
        markReady(current);
        return result;
      }
    }
  } catch {
    // The system path or the worker itself was unavailable.
  }
  fail();
  return -1;
}

function changeError(result: number): Error {
  return Object.assign(new Error("Could not change the attachment."), {
    code: result < 0 ? "EIO" : result === 2 ? "EBUSY" : "EPERM",
  });
}

/** Discard or move the file. Publishing excludes writers and returns the file
 * identity read through the held handle after the move. */
export function changeWindowsFile(
  source: WindowsFile,
  target?: { path: string; folder: string },
  expected?: { hash: string; size: number },
): string | void {
  // Windows paths cannot contain NUL. Send a single line even for non-ASCII paths.
  const from = resolve(source.path);
  const to = target && resolve(target.path);
  const fields = [
    dirname(from),
    source.folder,
    from,
    source.file,
    to && dirname(to),
    target?.folder,
    to,
    expected?.hash,
    expected?.size,
  ];
  const line = Buffer.from(fields.join("\0")).toString("base64");
  const birth = target && expected ? new BigInt64Array(new SharedArrayBuffer(8)) : undefined;
  const result = request(line, birth);
  if (result !== 1) throw changeError(result);
  if (birth) {
    const time = Atomics.load(birth, 0);
    if (!time) throw changeError(-1);
    return source.file.slice(0, source.file.lastIndexOf(":") + 1) + time;
  }
}
