// The launch check closes a copy of the Windows app only once no run is going, and a copy that
// stays open says which question it asked (e2e-packaged/runs-ended.ts and windows.ts).
import { execFileSync } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../packages/core/src/index.ts";
import { runsEnded } from "../e2e-packaged/runs-ended.ts";
import { openQuestion } from "../e2e-packaged/windows.ts";

vi.mock(import("node:child_process"), async (actual) => ({
  ...(await actual()),
  execFileSync: vi.fn(),
}));

const tasks = (...each: Partial<Task>[]) => ({ tasksByBot: { wren: each as Task[] } });

describe("the wait before a copy is closed", () => {
  it("#8723: goes on once the run that a reply came from has ended", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(tasks({ status: "running" }, { status: "idle" }))
      .mockResolvedValueOnce(tasks({ status: "waiting", liveApproval: true }))
      .mockResolvedValueOnce(tasks({ status: "queued" }))
      .mockResolvedValue(tasks({ status: "done" }, { status: "idle" }));
    await runsEnded(read);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("#8723: goes on at once with no run going, also with a question left for the person", async () => {
    const read = vi.fn().mockResolvedValue(tasks({ status: "waiting" }, { status: "failed" }));
    await runsEnded(read);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("#8723: fails with what is still going when a run doesn't end in time", async () => {
    await expect(
      runsEnded(async () => tasks({ status: "running" }, { status: "done" }), 250),
    ).rejects.toThrow(
      "no run is going before the app is asked to close: still going: running after 0.25 s",
    );
  });

  it("#8723: fails when the app never says what is going", async () => {
    await expect(runsEnded(() => new Promise(() => {}), 50)).rejects.toThrow(
      "the app never said after 0.05 s",
    );
  });

  it("#8723: passes on why the app's state couldn't be read", async () => {
    await expect(runsEnded(() => Promise.reject(new Error("page closed")))).rejects.toThrow(
      "page closed",
    );
  });
});

describe("a copy that stays open", () => {
  const prints = (out: string) => vi.mocked(execFileSync).mockReturnValue(out);
  beforeEach(() => void vi.mocked(execFileSync).mockReset());

  it("#8723: says the question that was up, with its buttons", () => {
    prints("found:Wren is still working. Quit and stop it? [Quit and stop] [Cancel]\r\n");
    expect(openQuestion(4242)).toBe(
      "a question was up: Wren is still working. Quit and stop it? [Quit and stop] [Cancel]",
    );
    const [file, args] = vi.mocked(execFileSync).mock.calls[0]!;
    expect(file).toBe("powershell.exe");
    expect(args!.at(-1)).toContain("ProcessIdProperty, 4242)");
  });

  it("#8723: says when no question was up, and never takes a failed read for that", () => {
    prints("absent\r\n");
    expect(openQuestion(4242)).toBe("no question was up");
    prints("");
    expect(openQuestion(4242)).toBe(
      "whether a question was up couldn't be read: unexpected output",
    );
    vi.mocked(execFileSync).mockImplementation(() => {
      throw Object.assign(new Error("C:\\Users\\someone"), { code: "ETIMEDOUT" });
    });
    expect(openQuestion(4242)).toBe("whether a question was up couldn't be read: timed out");
  });

  it("#8723: counts a question with no words, and says each of two", () => {
    prints("found:\r\nfound:Quit and lose 1 unsent attachment? [Quit anyway] [Cancel]\r\n");
    expect(openQuestion(4242)).toBe(
      "a question was up: one with no words; Quit and lose 1 unsent attachment? [Quit anyway] [Cancel]",
    );
  });
});
