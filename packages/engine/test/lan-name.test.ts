// The computer's own name on the local network, as macOS says it. Nothing of this computer is read:
// a stand-in answers in place of `scutil`.
import type * as ChildProcess from "node:child_process";
import { expect, it, vi } from "vitest";
import { macLocalName } from "../src/lan/name.ts";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  execFile,
}));

type Done = (error: Error | null, said: string) => void;
const says = (said: string, error: Error | null = null) =>
  execFile.mockImplementationOnce((_file: string, _args: string[], _options: object, done: Done) =>
    done(error, said),
  );

it("#5351: is the Mac's LocalHostName with .local, and none where macOS gives none or something else", async () => {
  says("Studio-2\n");
  expect(await macLocalName()).toBe("studio-2.local");
  expect(execFile.mock.calls[0]!.slice(0, 2)).toEqual([
    "/usr/sbin/scutil",
    ["--get", "LocalHostName"],
  ]);
  for (const said of ["", "LocalHostName: not set\n", "a.b", "-studio", "x".repeat(64)]) {
    says(said);
    expect(await macLocalName(), said).toBeUndefined();
  }
  says("", Object.assign(new Error("not set"), { code: 1 }));
  expect(await macLocalName()).toBeUndefined();
  says("studio\n", new Error("timed out"));
  await expect(macLocalName()).rejects.toThrow("timed out");
});
