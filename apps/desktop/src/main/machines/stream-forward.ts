// The forward on Windows, where `ssh` can't end one at a Unix socket the app may keep closed:
// nothing is held and nothing listens. Each dial is an `ssh -W` of its own, and the engine's
// connection is its private standard input and output.

import type { ChildProcess } from "node:child_process";
import { Duplex } from "node:stream";

import { ANSWER_LIMIT_BYTES, type Answer, type Forward } from "@clawtrate/machines";
import { tailscaleCheck } from "./tailscale-check.ts";

/** How long `ssh` has to end by itself once its input ended, before it is ended. */
const END_GRACE_MS = 2000;

/**
 * `child`'s input and output as one stream. Node closes a program's input once it exited, which ends
 * a `Duplex.from` of both with what it wrote last still unread; this one ends with its output.
 */
function streamOf({ stdin, stdout }: ChildProcess): Duplex {
  const stream = new Duplex({
    read: () => void stdout!.resume(),
    // One written after the program is gone goes nowhere, and its end is said by its output.
    write: (chunk, _encoding, done) => void stdin!.write(chunk, () => done()),
    // Node closed it once the program is gone, and never says the end of one closed already.
    final: (done) => (stdin!.destroyed ? done() : void stdin!.end(() => done())),
    destroy(error, done) {
      stdin!.destroy();
      stdout!.destroy();
      done(error);
    },
  });
  stdin!.on("error", () => {});
  stdout!
    .on("data", (chunk: Buffer) => void (stream.push(chunk) || stdout!.pause()))
    .on("end", () => void stream.push(null))
    .on("error", (error) => void stream.destroy(error));
  return stream;
}

/**
 * Ends `stream` `END_GRACE_MS` after its program's own clean end: another that one started may hold
 * its output for longer, or go on writing to it. All the program wrote is in its output by then, so
 * what was there is read first, however busy this process was, and a slow reader gets all of it.
 */
function endAfterGrace(stream: Duplex, stdout: NonNullable<ChildProcess["stdout"]>) {
  let last: NodeJS.Immediate | undefined;
  const timer = setTimeout(() => {
    // Node runs a timer that is due before it reads what came, and an immediate after.
    last = setImmediate(() => {
      if (stdout.isPaused()) return void timer.refresh();
      stdout.destroy();
      stream.push(null);
    });
  }, END_GRACE_MS);
  // What a reader left there is only read from now on.
  stdout.on("resume", () => {
    clearImmediate(last);
    timer.refresh();
  });
  stdout.once("close", () => {
    clearImmediate(last);
    clearTimeout(timer);
  });
}

/**
 * `ssh`: starts one, or gives null when it can't be. `end`: ends one, with every program it started.
 * Until the engine answers in a dial it has a call's limits: `timeoutMs`, and from the first page
 * Tailscale's check names, `checkWaitMs`.
 */
export function streamForward(options: {
  ssh: () => ChildProcess | null;
  end: (child: ChildProcess) => void;
  timeoutMs: number;
  checkWaitMs: number;
  onCheck?: ((link: string) => void) | undefined;
}): Forward {
  const { ssh, end, timeoutMs, checkWaitMs, onCheck } = options;
  const ended = Promise.withResolvers<Answer>();
  /** Each `ssh` that runs, and its end. */
  const running = new Map<ChildProcess, Promise<void>>();
  let closed = false;

  const dial = (): Duplex => {
    const child = closed ? null : ssh();
    if (child === null) {
      const none = new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() });
      none.on("error", () => {});
      // Once whoever dialled listens to it.
      setImmediate(() => none.destroy(new Error("The connection could not be opened.")));
      return none;
    }
    const { stdout, stderr } = child;
    const stream = streamOf(child).on("error", () => {});

    let said = "";
    let asked: string | null = null;
    let timer = setTimeout(() => stop(), timeoutMs);
    /** The engine answered, or nothing is waited for any more: `ssh`'s words say nothing from here. */
    const settled = () => {
      clearTimeout(timer);
      stderr!.off("data", heard);
      said = "";
    };
    const heard = (chunk: Buffer) => {
      said = `${said}${chunk.toString("latin1")}`.slice(0, ANSWER_LIMIT_BYTES);
      const link = tailscaleCheck(said);
      if (link === null || link === asked) return;
      if (asked === null) {
        clearTimeout(timer);
        timer = setTimeout(() => stop(), checkWaitMs);
      }
      asked = link;
      onCheck?.(link);
    };
    if (onCheck) stderr!.on("data", heard);
    // Read to its end in any case: a full pipe would hold `ssh`.
    stderr!.on("error", () => {}).resume();
    stdout!.once("data", settled);

    const stop = () => {
      settled();
      stream.destroy();
      if (running.has(child)) end(child);
    };
    // The app is done with it: `ssh` ends at the end of its input, except while it signs in.
    let grace: ReturnType<typeof setTimeout> | undefined;
    const released = () => {
      settled();
      if (running.has(child)) grace ??= setTimeout(stop, END_GRACE_MS);
    };
    stream.once("finish", released).once("close", released);

    running.set(
      child,
      new Promise((resolve) => {
        const gone = (code: number | null) => {
          running.delete(child);
          settled();
          clearTimeout(grace);
          // A program `ssh` started may still hold it.
          stderr!.destroy();
          // After its own clean end, what it wrote last may still have to be read.
          if (code !== 0) stream.destroy();
          else if (!stdout!.closed) endAfterGrace(stream, stdout!);
          resolve();
        };
        child.once("exit", gone);
        // One that never started doesn't exit.
        child.once("error", () => child.pid === undefined && gone(null));
      }),
    );
    return stream;
  };

  return {
    state: "forwarded",
    socketPath: null,
    dial,
    ended: ended.promise,
    async close() {
      closed = true;
      for (const child of running.keys()) end(child);
      await Promise.all(running.values());
      ended.resolve({ code: null, stdout: "", stderr: "", timedOut: false, cut: false });
    },
  };
}
