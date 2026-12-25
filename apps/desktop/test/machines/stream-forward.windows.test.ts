// What only Windows itself can show of the way to a machine: its pipes, its processes and where it
// finds a program. Each program is this test's own Node or a harmless one of Windows' own, copied;
// nothing here is `ssh`, and every dial ends at a server in this process.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocketServer } from "ws";

import { tempDir } from "../../../../test/temp-dir.ts";
import { throughStream } from "../../src/host/machine-socket.ts";
import { streamForward } from "../../src/main/machines/stream-forward.ts";
import { endProgram, machineTransport } from "../../src/main/machines/transport.ts";

const here = { env: process.env, home: homedir(), windows: true };
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe.runIf(process.platform === "win32")("on Windows itself", () => {
  it("#2195: a megabyte goes each way over a program's own pipes, on two connections at once", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    onTestFinished(() => void server.close());
    await once(server, "listening");
    server.on("connection", (socket) => socket.on("message", (data) => socket.send(String(data))));
    const { port } = server.address() as AddressInfo;
    const through = `
      const far = require("node:net").connect(${port}, "127.0.0.1");
      process.stdin.pipe(far).pipe(process.stdout);
      far.on("end", () => process.exit(0));`;
    const forward = streamForward({
      ssh: () =>
        spawn(process.execPath, ["-e", through], { stdio: "overlapped", windowsHide: true }),
      end: (child) => endProgram(child, here),
      timeoutMs: 20_000,
      checkWaitMs: 20_000,
    });
    onTestFinished(() => forward.close());
    if (forward.socketPath !== null) throw new Error("No streams.");
    const text = "x".repeat(1024 * 1024);
    const echoed = async () => {
      const dial = forward.dial as () => Duplex;
      const socket = throughStream(dial, `ws://127.0.0.1:${port}/ws`, 20_000, () => {});
      const said = new Promise((resolve) => (socket.onmessage = ({ data }) => resolve(data)));
      socket.onopen = () => socket.send(text);
      return (await said) === text;
    };
    expect(await Promise.all([echoed(), echoed()])).toEqual([true, true]);
  });

  it("#2195: a program is ended with the one it started", async () => {
    const parent = spawn(
      process.execPath,
      [
        "-e",
        `const { pid } = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
         console.log(pid); setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    const [line] = (await once(parent.stdout, "data")) as [Buffer];
    const child = Number(String(line));
    expect(runs(child)).toBe(true);
    endProgram(parent, here);
    await once(parent, "exit");
    await vi.waitFor(() => expect(runs(child)).toBe(false), 10_000);
  });

  it("#2195: an `ssh` in the folder the app was started from isn't run, and one in the PATH is", async () => {
    const folder = tempDir("beside-");
    copyFileSync(
      join(process.env.SystemRoot!, "System32", "hostname.exe"),
      join(folder, "ssh.exe"),
    );
    const before = process.cwd();
    process.chdir(folder);
    onTestFinished(() => process.chdir(before));
    // Without the PC's own, whatever case they came in: its real `ssh` must not be found.
    const others = Object.entries(process.env).filter(
      ([name]) => !["systemroot", "path"].includes(name.toLowerCase()),
    );
    const ran = (path: string) =>
      machineTransport({
        env: { ...Object.fromEntries(others), SystemRoot: tempDir("windows-"), Path: path },
        home: folder,
      }).run("box", "true", { timeoutMs: 20_000 });
    expect((await ran(".")).code).toBeNull();
    expect((await ran(folder)).code).not.toBeNull();
  });
});
