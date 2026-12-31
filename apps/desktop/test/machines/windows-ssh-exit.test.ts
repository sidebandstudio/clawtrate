import { reach } from "@clawtrate/machines";
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { machineTransport } from "../../src/main/machines/transport.ts";
import { fakes } from "./fake-programs.ts";

// A process on macOS or Linux loses the high bits before Node sees the exit code.
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcess>()),
  spawn,
}));

function exits(code: number, stdout = "", stderr = "") {
  spawn.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      child.emit("close", code);
    });
    return child;
  });
}

it("#8591: a refused SSH connection on Windows leaves the computer unreachable", async () => {
  const fake = fakes(["ssh"], true);
  const transport = machineTransport({ env: fake.env(), home: fake.home, platform: "win32" });
  const onCheck = vi.fn();
  exits(0, "user guest\r\nhostname box\r\nport 22\r\n");
  const page = "https://login.tailscale.com/a/0example1";
  const banner = `# Tailscale SSH requires an additional check.\r\n# To authenticate, visit: ${page}\r\n`;
  exits(4294967295, "", banner + "ssh: connect to host box port 22: Connection refused\r\n");
  expect(await reach(transport, "box", { onCheck })).toEqual({ state: "unreachable" });
  expect(onCheck.mock.calls).toEqual([[page]]);

  // Keep other codes intact, even one whose low byte is 255.
  for (const code of [1, 511]) {
    exits(code);
    expect((await transport.run("box", "false", { timeoutMs: 1000 })).code).toBe(code);
  }
});
