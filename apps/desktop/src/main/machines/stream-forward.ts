// A Windows forward has no listening end. Each client owns one ssh and its two streams.
import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import { ANSWER_LIMIT_BYTES, type Answer, type Forward } from "@clawtrate/machines";
import { tailscaleCheck } from "./tailscale-check.ts";

/** Allow ssh to finish after EOF. Before sign-in it may ignore EOF altogether. */
const END_GRACE_MS = 2000;

export function streamForward(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  onCheck?: (link: string) => void,
): Forward<Duplex> {
  const closing = new AbortController();
  const ended = Promise.withResolvers<Answer>();
  let active = 0;
  const finish = (code: number | null) => {
    closing.abort();
    ended.resolve({ code, stdout: "", stderr: "", timedOut: false, cut: false });
  };

  function dial(): Duplex {
    if (closing.signal.aborted) throw new Error("The forward ended.");
    const child = spawn("ssh", args, { env, shell: false, windowsHide: true, stdio: "overlapped" });
    // @ts-expect-error Node accepts a pair of Node streams. Its declaration lists only a Web pair.
    const socket = Duplex.from({ readable: child.stdout, writable: child.stdin });
    // Each ssh signs in for itself. Only look for a check until the engine starts answering.
    let stderr = "";
    let asked: string | null = null;
    const heard = (chunk: Buffer) => {
      if (stderr.length + chunk.length > ANSWER_LIMIT_BYTES) return drain();
      stderr += chunk.toString("latin1");
      const link = tailscaleCheck(stderr);
      if (link === null || link === asked) return;
      asked = link;
      onCheck?.(link);
    };
    const drain = () => {
      child.stdout.off("readable", drain);
      child.stderr.off("data", heard);
      stderr = "";
      asked = null;
    };
    if (onCheck) {
      child.stderr.on("data", heard);
      child.stdout.once("readable", drain);
    }
    child.stderr.resume();
    active++;
    let exited = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let local = false;
    const stop = () => {
      drain();
      socket.destroy();
      child.kill();
    };
    closing.signal.addEventListener("abort", stop, { once: true });
    const exit = (code: number | null) => {
      if (exited) return;
      exited = true;
      active--;
      closing.signal.removeEventListener("abort", stop);
      clearTimeout(timer);
      drain();
      child.stderr.destroy();
      // A process exit can precede the last read. Leave stdout to the WebSocket on a clean exit.
      if (code !== 0) socket.destroy();
      if (active === 0) {
        if (closing.signal.aborted) finish(null);
        else if (!local) finish(code ?? 255);
      }
    };
    child.once("exit", exit);
    child.once("error", () => {
      if (child.pid === undefined) exit(null);
    });
    child.stderr.on("error", () => socket.destroy(new Error("SSH stream failed.")));
    socket.on("error", () => {});
    const released = () => {
      if (exited || timer) return;
      drain();
      // An app finishing one socket can still dial again, for example to replace a revoked session.
      local = !child.stdout.readableEnded && !socket.errored;
      timer = setTimeout(stop, END_GRACE_MS);
    };
    socket.once("finish", released);
    socket.once("close", released);
    return socket;
  }

  return {
    state: "forwarded",
    socketPath: null,
    dial,
    ended: ended.promise,
    async close() {
      closing.abort();
      if (active === 0) finish(null);
      await ended.promise;
    },
  };
}
