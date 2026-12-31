import type * as NodeFs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { removeStandIn } from "./tailscale-windows.ts";

// A program something still holds, as Windows answers for it.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    unlinkSync: (path: string) => {
      if (path.endsWith("tailscale.exe")) throw Object.assign(new Error(path), { code: "EBUSY" });
      fs.unlinkSync(path);
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("#6263: a failed cleanup reports only surviving PIDs recorded before removal", () => {
  const calls = [{ pid: 42, args: ["private"] }, { pid: 43 }, { pid: 43 }];
  const failure = Object.assign(new Error("locked"), { code: "EPERM" });
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const probe = vi.spyOn(process, "kill").mockImplementation((pid) => {
    if (pid === 42) throw Object.assign(new Error(), { code: "ESRCH" });
    return true;
  });
  const remove = () => {
    expect(probe).not.toHaveBeenCalled();
    calls.length = 0;
    throw failure;
  };
  let thrown;
  try {
    removeStandIn(remove, () => calls);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBe(failure);
  expect(probe.mock.calls).toEqual([
    [42, 0],
    [43, 0],
  ]);
  expect(report.mock.calls).toEqual([["Tailscale stand-in PIDs still running: 43."]]);
});

it("#6263: no surviving stand-in differs from an unreadable log or a refused PID check", () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const probe = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error(), { code: "ESRCH" });
  });
  const fail = () => {
    throw new Error("locked");
  };
  const calls = () => [{ pid: 42 }];
  expect(() => removeStandIn(fail, calls)).toThrow("locked");
  probe.mockImplementation(() => {
    throw Object.assign(new Error(), { code: "EPERM" });
  });
  expect(() => removeStandIn(fail, calls)).toThrow("locked");
  expect(() => removeStandIn(fail, fail)).toThrow("locked");
  expect(report.mock.calls).toEqual([
    ["Tailscale stand-in PIDs still running: none."],
    ["Tailscale stand-in PIDs still running: unable to tell."],
    ["Tailscale stand-in PIDs still running: unable to tell."],
  ]);
});

it("#6263: successful cleanup never probes or reports a stand-in", () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const probe = vi.spyOn(process, "kill").mockReturnValue(true);
  removeStandIn(
    () => {},
    () => [{ pid: 42 }],
  );
  expect(probe).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

it("#6263: a failed cleanup lists what is left in the folder, each with its own error and no full path", () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const root = tempDir("tailscale-");
  const program = join(root, "Program Files", "Tailscale");
  mkdirSync(program, { recursive: true });
  writeFileSync(join(program, "tailscale.exe"), "");
  writeFileSync(join(root, "tailscale-state.json"), "{}");
  const failure = new Error("locked");
  const fail = () => {
    throw failure;
  };
  expect(() => removeStandIn(fail, () => [], root)).toThrow(failure);
  expect(report.mock.calls).toEqual([
    ["Tailscale stand-in PIDs still running: none."],
    [
      "Left in the stand-in's folder: Program Files/Tailscale/tailscale.exe (EBUSY), " +
        "Program Files/Tailscale (ENOTEMPTY), Program Files (ENOTEMPTY), " +
        "tailscale-state.json (removed now), the folder itself (ENOTEMPTY).",
    ],
  ]);
});
