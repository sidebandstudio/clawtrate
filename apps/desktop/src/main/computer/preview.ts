import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ComputerPreview } from "@clawtrate/engine";

// One pending read at most. A hidden tab or a lost renderer stops renewing the stream.
export function screenPreview(binary: string) {
  function begin(full: boolean) {
    const child = spawn(binary, [full ? "full" : "mini"], { stdio: ["pipe", "pipe", "ignore"] });
    const lines = createInterface({ input: child.stdout });
    let pending: ((frame: ComputerPreview) => void) | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      if (active?.stop !== stop) return;
      active = undefined;
      clearTimeout(timer);
      lines.close();
      child.stdin.destroy();
      child.kill();
      pending?.({ status: "failed" });
    };
    child.once("error", stop);
    child.once("close", stop);
    child.stdin.on("error", stop);
    lines.on("line", (line) => {
      if (!pending || active?.stop !== stop) return;
      const done = pending;
      pending = undefined;
      clearTimeout(timer);
      if (line === "locked" || line === "display" || line === "recording" || line === "failed") {
        done({ status: line });
        stop();
      } else if (line.length < 3 * 1024 * 1024 && line.startsWith("/9j/")) {
        done({ status: "frame", jpeg: line });
        timer = setTimeout(stop, 1400);
      } else {
        done({ status: "failed" });
        stop();
      }
    });
    return {
      full,
      stop,
      read(): Promise<ComputerPreview> {
        if (pending) return Promise.resolve({ status: "failed" });
        return new Promise((resolve) => {
          pending = resolve;
          clearTimeout(timer);
          timer = setTimeout(stop, 4500);
          child.stdin.write("?");
        });
      },
    };
  }
  let active: ReturnType<typeof begin> | undefined;
  return {
    read(full: boolean) {
      if (active && active.full !== full) active.stop();
      return (active ??= begin(full)).read();
    },
    close() {
      active?.stop();
    },
  };
}
