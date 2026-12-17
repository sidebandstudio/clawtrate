// The control socket when setting its mode fails, and the Windows channel when a file is put at
// its control file's path while it starts, which only stand-ins for `chmodSync` and `openSync`
// can make happen: in a file of its own, so no other test runs with them.
import { existsSync, readFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { dirname, join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { CONTROL_SOCKET } from "../src/control.ts";
import { CONTROL_FILE, CONTROL_FILE_NEW } from "../src/control-windows.ts";
import { startEngine } from "../src/start.ts";
import { SECRET } from "./socket.ts";

const failing = vi.hoisted(() => ({ on: false }));
/** Another program's file, put at the control file's path once the new one is made. */
const placing = vi.hoisted(() => ({ text: undefined as string | undefined }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  return {
    ...fs,
    chmodSync: (
      path: Parameters<typeof fs.chmodSync>[0],
      mode: Parameters<typeof fs.chmodSync>[1],
    ) => {
      if (failing.on && String(path).endsWith(CONTROL_SOCKET)) {
        throw Object.assign(new Error("not permitted"), { code: "EPERM" });
      }
      fs.chmodSync(path, mode);
    },
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const fd = fs.openSync(...args);
      const [path] = args;
      if (placing.text !== undefined && String(path).endsWith(CONTROL_FILE_NEW)) {
        fs.writeFileSync(join(dirname(String(path)), CONTROL_FILE), placing.text);
      }
      return fd;
    },
  };
});

// Windows has no control socket, and its channel's file sets no mode.
describe.skipIf(process.platform === "win32")("the control socket", () => {
  it("is closed and removed when its mode cannot be set", async () => {
    const home = join(tempDir("control-mode-"), "home");
    failing.on = true;
    const start = startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      control: { platform: process.platform },
    });
    await expect(start).rejects.toThrow("not permitted");
    failing.on = false;
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
    // The home is free again: the next engine starts and opens its socket.
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      control: { platform: process.platform },
    });
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(true);
    await engine.close();
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
  });
});

describe("the Windows control channel", () => {
  it("replaces no file put at its control file's path while it starts, and writes nothing there", async () => {
    const home = join(tempDir("control-mode-"), "home");
    const other = '{"theme":"dark"}\n';
    placing.text = other;
    const start = startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      control: { platform: "win32" },
    });
    await expect(start).rejects.toThrow(
      `${join(home, CONTROL_FILE)} is not the engine's control file; it is left as it is.`,
    );
    placing.text = undefined;
    expect(readFileSync(join(home, CONTROL_FILE), "utf8")).toBe(other);
    expect(existsSync(join(home, CONTROL_FILE_NEW))).toBe(false);
  });
});
