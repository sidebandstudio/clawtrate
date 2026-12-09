// The control socket when setting its mode fails, which only a stand-in for `chmodSync` can make
// happen: in a file of its own, so no other test runs with it.
import { existsSync } from "node:fs";
import type * as Fs from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { CONTROL_SOCKET } from "../src/control.ts";
import { startEngine } from "../src/start.ts";
import { SECRET } from "./socket.ts";

const failing = vi.hoisted(() => ({ on: false }));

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
  };
});

describe("the control socket", () => {
  // Windows has no socket file whose mode is set: the engine listens on a named pipe there.
  it.skipIf(process.platform === "win32")(
    "is closed and removed when its mode cannot be set",
    async () => {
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
    },
  );
});
