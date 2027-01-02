import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ComputerPreview } from "../computer.ts";

export type Probe = "?" | "a" | "r" | "s" | "i" | "f" | "k" | "u" | `p${string}` | `w${string}`;
export type MacConsole = string | { paired: string };

// Only one question can be outstanding on a pipe. Stop on EOF, a late reply or an idle viewer.
export function macPipe(
  binary: MacConsole,
  role: "full" | "mini" | "check" | "session" | "input",
  userStopped?: () => void,
  displayChanged?: () => void,
) {
  function begin() {
    const paired = typeof binary !== "string";
    const child = spawn(paired ? binary.paired : binary, paired ? ["--paired", role] : [role], {
      stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: "/usr/bin:/bin" },
    });
    const lines = createInterface({ input: child.stdout });
    let pending: ((result: string) => void) | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const stop = (answer = "failed") => {
      if (active?.stop !== stop) return;
      active = undefined;
      clearTimeout(timer);
      lines.close();
      child.stdin.destroy();
      child.kill();
      pending?.(answer);
    };
    // Session loss must end input, including a helper crash or a missed reply.
    // An intentional close clears active first, so an old helper cannot stop a new turn.
    const lost = () => {
      if (active?.stop !== stop) return;
      stop();
      if (role === "session") userStopped?.();
    };
    if (userStopped && role !== "check") {
      child.once("exit", (code) => {
        // preview.m reserves 2 for the system menu. Ignore an old stream we already closed.
        if (role === "session") {
          if (code !== 3 || !displayChanged) return lost();
          if (active?.stop !== stop) return;
          stop();
          displayChanged();
          return;
        }
        if (code !== 2 || active?.stop !== stop) return;
        stop();
        userStopped();
      });
    }
    child.once("error", lost);
    child.once("close", lost);
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      // A write can hit the closed pipe before Node delivers the stream's exit status.
      // Keep the exit listener active until close or the existing timeout in that case.
      if (error.code !== "EPIPE" || !userStopped || role === "check") lost();
    });
    lines.on("line", (line) => {
      if (!pending || active?.stop !== stop) return;
      const done = pending;
      pending = undefined;
      clearTimeout(timer);
      if (role !== "session") timer = setTimeout(stop, 1400);
      done(line);
    });
    return {
      stop,
      read(command: Probe): Promise<string> {
        if (pending) return Promise.resolve("failed");
        return new Promise((resolve) => {
          pending = resolve;
          clearTimeout(timer);
          // Only ? checks access alone. The installed app's i also checks for a
          // prompt, even between pieces of text. Silence there must stop input
          // without suggesting that the bot try the action again.
          const checking = role === "check" && command === "?";
          timer = setTimeout(checking ? () => stop("check-timeout") : lost, 4500);
          child.stdin.write(command);
        });
      },
    };
  }
  let active: ReturnType<typeof begin> | undefined;
  return {
    read(command: Probe) {
      return (active ??= begin()).read(command);
    },
    close() {
      active?.stop();
    },
  };
}

function previewSize(binary: MacConsole, role: "mini" | "full", userStopped?: () => void) {
  const pipe = macPipe(binary, role, userStopped);
  let pending: Promise<ComputerPreview> | undefined;
  return {
    read(): Promise<ComputerPreview> {
      // Share the in-flight read across viewers. Keep no picture after it resolves.
      if (pending) return pending;
      const read = pipe.read("?").then((line): ComputerPreview => {
        if (pending !== read) return { status: "failed" };
        pending = undefined;
        if (line.length < 3 * 1024 * 1024 && line.startsWith("/9j/"))
          return { status: "frame", jpeg: line };
        pipe.close();
        if (line === "locked" || line === "display" || line === "recording")
          return { status: line };
        return { status: "failed" };
      });
      return (pending = read);
    },
    close() {
      pending = undefined;
      pipe.close();
    },
  };
}

export function screenPreview(binary: MacConsole, userStopped?: () => void) {
  const large = previewSize(binary, "full", userStopped);
  const small = previewSize(binary, "mini", userStopped);
  return {
    read: (full: boolean) => (full ? large : small).read(),
    close() {
      large.close();
      small.close();
    },
  };
}
