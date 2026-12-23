import { execFile, spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Duplex } from "node:stream";
import { promisify } from "node:util";
import { teamRequirement } from "../update.ts";
import { TEAM_ID_PATTERN } from "../version.ts";

const env = { PATH: "/usr/bin:/bin" };
/** "missing": no app, and one could be installed. "absent": none either, and this account can't. */
type Status =
  | "ready"
  | "locked"
  | "display"
  | "missing"
  | "absent"
  | "old"
  | "copies"
  | "outside"
  | "failed";
type Check = (file: string, requirement: string, signal: AbortSignal) => Promise<void>;

const verify: Check = async (file, requirement, signal) => {
  await promisify(execFile)(
    "/usr/bin/codesign",
    ["--verify", "--strict", "-R", requirement, file],
    {
      env,
      signal,
      timeout: 10_000,
      maxBuffer: 1024,
    },
  );
};

function unavailable(): never {
  throw new Error("Computer use is unavailable on this Mac.");
}

function identity(file: string) {
  const entry = lstatSync(file, { bigint: true });
  if (
    !entry.isFile() ||
    (entry.mode & 0o111n) === 0n ||
    (entry.mode & 0o022n) !== 0n ||
    entry.nlink !== 1n ||
    realpathSync(file) !== file
  )
    return unavailable();
  return [entry.dev, entry.ino, entry.ctimeNs, entry.size].join("/");
}

// The native installer checks for EOF on stdin before publishing. Give it time to
// clean up a cancelled extraction. Only this short-lived child can be terminated.
function command(file: string, signal: AbortSignal, archive?: number): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(file, [archive === undefined ? "--inspect" : "--install"], {
      env,
      stdio: ["pipe", "pipe", "ignore", archive ?? "ignore"],
    });
    let text = "";
    let cancelled = false;
    let force: NodeJS.Timeout | undefined;
    function cancel() {
      if (cancelled) return;
      cancelled = true;
      child.stdin?.destroy();
      child.stdout?.destroy();
      force = setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }
    const timer = setTimeout(cancel, archive === undefined ? 15_000 : 120_000).unref();
    signal.addEventListener("abort", cancel, { once: true });
    child.stdin?.once("error", cancel);
    child.stdout
      ?.on("data", (part: Buffer) => {
        if (part.length + text.length > 8) return cancel();
        text += part.toString("latin1");
      })
      .once("error", cancel);
    child.once("error", cancel);
    if (!child.stdin || !child.stdout) cancel();
    child.once("close", (code) => {
      clearTimeout(timer);
      clearTimeout(force);
      signal.removeEventListener("abort", cancel);
      if (cancelled || signal.aborted || code !== 0) reject(new Error("Mac connection closed."));
      else resolve(text);
    });
  });
}

// Descriptor 3 is a private socket pair. On success the desktop has its own
// copy of the far end and the child exits. Only a failed exit closes the stream.
function offer(file: string, signal: AbortSignal): Duplex {
  signal.throwIfAborted();
  const child = spawn(file, [], { env, stdio: ["pipe", "ignore", "ignore", "pipe"] });
  const stream = child.stdio[3];
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    child.stdin?.destroy();
    if (stream instanceof Duplex) stream.destroy();
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
  };
  child.once("error", cancel);
  child.stdin?.on("error", () => {});
  if (!child.stdin || !(stream instanceof Duplex)) {
    cancel();
    return unavailable();
  }
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 15_000).unref();
  child.once("exit", (code) => {
    clearTimeout(timer);
    child.stdin?.destroy();
    if (code !== 0) stream.destroy();
  });
  stream.once("close", () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    cancel();
  });
  return stream;
}

/** The signed serving engine always selects its own sibling. No path, command
 * or environment setting comes from the tool, the app or a paired device. */
export function macConnection(lib: string, team: string, check: Check = verify) {
  const file = join(lib, "ClawtrateLink");
  const missing = new WeakMap<AbortSignal, { id: number; file: string }>();
  let sequence = 0;
  let invalidThrough = 0;
  let missingInvalidThrough = 0;
  let installing = false;
  let openedThrough = 0;
  let ready: { id: number; file: string; request: AbortSignal } | undefined;

  async function checked(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!isAbsolute(lib) || !TEAM_ID_PATTERN.test(team)) return unavailable();
    const before = identity(file);
    await check(
      file,
      teamRequirement(team) + ' and identifier "dev.clawtrate.engine.computer-link"',
      signal,
    );
    if (signal.aborted || before !== identity(file)) return unavailable();
    return before;
  }

  return {
    async inspect(signal: AbortSignal): Promise<Status> {
      const id = ++sequence;
      missing.delete(signal);
      let result: string | undefined;
      let expected: string | undefined;
      try {
        expected = await checked(signal);
        const reply = await command(file, signal);
        if (expected === identity(file)) result = reply;
      } catch {
        // Signing, filesystem and child errors may contain private paths.
      }
      if (signal.aborted) return "failed";
      // A later check that finds an app or a reason to stop also retires an
      // earlier absence, even while the download or signature check is pending.
      if (result !== "missing\n") missingInvalidThrough = Math.max(missingInvalidThrough, id);
      if (expected && result === "ready\n") {
        // A second viewer can join a connection opened while its check was in
        // flight. That answer cannot reopen it or override a later refusal.
        if (id <= invalidThrough) return "failed";
        if (id > openedThrough && (!ready || ready.request.aborted || id > ready.id))
          ready = { id, file: expected, request: signal };
        return "ready";
      }
      invalidThrough = Math.max(invalidThrough, id);
      if (ready && ready.id <= id) ready = undefined;
      if (expected && result === "missing\n") {
        if (installing || id <= missingInvalidThrough) return "failed";
        missing.set(signal, { id, file: expected });
        return "missing";
      }
      if (result === "display\n") return "display";
      if (result === "locked\n") return "locked";
      if (result === "copies\n") return "copies";
      if (result === "outside\n") return "outside";
      if (result === "absent\n") return "absent";
      if (result === "old\n") return "old";
      return "failed";
    },

    // Called only after the consent check and archive verification. Bind the
    // read-only descriptor to the same live request that observed the absence.
    async install(fd: number, signal: AbortSignal): Promise<void> {
      const expected = missing.get(signal);
      missing.delete(signal);
      try {
        if (
          expected &&
          Number.isSafeInteger(fd) &&
          fd > 2 &&
          expected.file === (await checked(signal)) &&
          !installing &&
          expected.id > missingInvalidThrough
        ) {
          installing = true;
          try {
            if ((await command(file, signal, fd)) === "") return;
          } finally {
            // A concurrent request needs a fresh inspection, never a second
            // attempt queued behind an installation, successful or otherwise.
            missingInvalidThrough = sequence;
            installing = false;
          }
        }
      } catch {
        // Report no child output or paths, even when the file disappeared.
      }
      return unavailable();
    },

    open(signal: AbortSignal) {
      const expected = ready;
      ready = undefined;
      openedThrough = sequence;
      try {
        // The shared session has its own lifetime. The request that made
        // this handoff possible must still be live when the session starts.
        if (expected && !expected.request.aborted && expected.file === identity(file))
          return offer(file, signal);
      } catch {
        // A replacement needs a new inspection.
      }
      return unavailable();
    },
  };
}
