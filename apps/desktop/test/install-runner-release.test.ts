import { EventEmitter } from "node:events";
import type * as AttemptLock from "../src/setup/attempt-lock.ts";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";

// Linux's own `flock` that holds the lock shared from before a command starts, with a release
// the test lets finish when it chooses.
const held = vi.hoisted(() => ({ release: null as null | (() => void), asked: false }));
vi.mock("../src/setup/attempt-lock.ts", async (original) => ({
  ...(await original<typeof AttemptLock>()),
  holdShared: async () => ({
    release: () => {
      held.asked = true;
      return new Promise<void>((done) => (held.release = done));
    },
  }),
}));

const { InstallRunner } = await import("../src/setup/install-runner.ts");

describe("the runner's own hold of the attempt's lock (#1043)", () => {
  it("F-502: on Linux a step's result comes only once the app's own flock has let go", async () => {
    const dir = tempDir("install-runner-release-");
    // A keeper that starts and then simply stays: only the app's own hold is in question.
    const keeper = () => {
      const child = new EventEmitter();
      setTimeout(() => child.emit("spawn"), 1);
      return child;
    };
    const runner = new InstallRunner({
      platform: "linux",
      startKeeper: keeper as unknown as ConstructorParameters<
        typeof InstallRunner
      >[0] extends infer O
        ? O extends { startKeeper?: infer K }
          ? K
          : never
        : never,
    });
    let settled = false;
    const step = runner
      .run(
        {
          program: "/usr/bin/true",
          args: [],
          env: { PATH: "/usr/bin:/bin" },
          cwd: dir,
          timeoutMs: 10_000,
          maxBytes: 1024,
        },
        () => {},
        `${dir}/attempt.lock`,
      )
      .then((result) => {
        settled = true;
        return result;
      });
    for (let waited = 0; !held.asked && waited < 5_000; waited += 10)
      await new Promise((done) => setTimeout(done, 10));
    expect(held.asked).toBe(true);
    await new Promise((done) => setTimeout(done, 200));
    // Without the wait: the result has come while the app's flock still holds the lock.
    expect(settled).toBe(false);
    held.release!();
    expect(await step).toMatchObject({ exitCode: 0, lingering: false });
  }, 20_000);
});
