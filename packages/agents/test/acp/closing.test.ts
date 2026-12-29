// What a session that closes leaves behind of its program (#3024): the made-up OpenCode in a real
// child process, with a command that has a program of its own. opencode.windows.test.ts has the
// same on Windows.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { CANCEL_WAIT_MS, CLOSED_EXIT_MS } from "../../src/acp/session.ts";
import { SYSTEM_CLOCK } from "../../src/codex/rpc.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import type { Clock } from "../../src/clock.ts";
import { endTree } from "../../src/name.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { Heard, numbersIn, running } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-opencode.mjs", import.meta.url));
const NOTHING = "data:text/javascript,setInterval(() => {}, 60_000)";
/** Says how it ended, which only a program that ends by itself can. */
const TELLS = `data:text/javascript,${encodeURIComponent(
  'import { writeFileSync } from "node:fs"; process.on("exit", (code) => writeFileSync(process.env.ENDED, String(code)));',
)}`;

/**
 * A bot in the middle of a command, or idle. A `deaf` one hears nothing: no cancel, no stop, no
 * closed input. With "cancel" it doesn't hear that alone.
 */
async function bot(
  deaf: boolean | "cancel",
  clock?: Clock,
  text = "runs a command",
  more: Record<string, string> = {},
) {
  const root = tempDir("closing-");
  const commands = () => numbersIn(join(root, "commands"));
  let pid = 0;
  onTestFinished(() => {
    for (const each of [pid, ...commands()]) if (running(each)) process.kill(each, "SIGKILL");
  });
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    ...(clock && { clock }),
    start: (launch) =>
      spawnCodex({
        ...launch,
        command: process.execPath,
        args: ["--import", deaf === true ? NOTHING : TELLS, FAKE, ...launch.args],
      }),
  });
  const session = await adapter.openSession({
    cwd: root,
    instructions: "",
    env: {
      FAKE_COMMANDS: join(root, "commands"),
      FAKE_PID: join(root, "pid"),
      ENDED: join(root, "ended"),
      ...(deaf && { FAKE_DEAF: String(deaf) }),
      ...more,
    },
    model: "local/small",
  });
  onTestFinished(() => session.close());
  pid = numbersIn(join(root, "pid"))[0]!;
  const heard = new Heard(session);
  await session.startTurn({ turnId: "t1", text, files: [] });
  if (text === "runs a command") await vi.waitFor(() => expect(commands()).toHaveLength(2), 10_000);
  const ended = () =>
    existsSync(join(root, "ended")) ? readFileSync(join(root, "ended"), "utf8") : undefined;
  return { session, heard, pid, commands, ended };
}

const gone = (pids: number[]) => vi.waitFor(() => expect(pids.filter(running)).toEqual([]), 5_000);

describe("#3024: closing a session of OpenCode", () => {
  it("#3024: ends nothing else when the program never started", () => {
    const kill = vi.fn(() => true);
    // Settled at once: no list of the system's programs is read for it.
    endTree({ pid: undefined, exitCode: null, signalCode: null, kill });
    expect(kill.mock.calls).toEqual([["SIGKILL"]]);
  });

  it("#3024: gives it the time to end its command, and lets it leave by itself", async () => {
    const { session, pid, commands, ended } = await bot(false);
    await session.close();
    await gone([pid, ...commands()]);
    expect(ended()).toBe("0");
  });

  it("#3024: lets an idle one leave by itself", async () => {
    const { session, heard, pid, ended } = await bot(false, undefined, "hi");
    await heard.ended("t1");
    await session.close();
    await gone([pid]);
    expect(ended()).toBe("0");
  });

  it("#3024: leaves one that needs 1.5 seconds to put its things away to finish", async () => {
    const { session, heard, pid, ended } = await bot(false, undefined, "hi", {
      FAKE_PUTS_AWAY: "1500",
    });
    await heard.ended("t1");
    await session.close();
    await gone([pid]);
    expect(ended()).toBe("0");
  });

  it("#3024: ends those that hear nothing within the limit, each with its command, several at once", async () => {
    const bots = await Promise.all([bot(true), bot(true), bot(true)]);
    const began = performance.now();
    await Promise.all(bots.map(({ session }) => session.close()));
    expect(performance.now() - began).toBeLessThan(CLOSED_EXIT_MS);
    await gone(bots.flatMap(({ pid, commands }) => [pid, ...commands()]));
  }, 20_000);

  it("#3024: on Windows, a close doesn't wait for a slow taskkill, which still ends the command", async () => {
    const { session, pid, commands } = await bot(true);
    // Windows' own tool, made up: it takes 4 seconds, then ends the program and its command.
    const root = tempDir("taskkill-");
    mkdirSync(join(root, "System32"));
    const text = `#!/bin/sh\nsleep 4\nkill -9 "$2" ${commands().join(" ")}\n`;
    writeFileSync(join(root, "System32", "taskkill.exe"), text, { mode: 0o700 });
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    vi.stubEnv("SystemRoot", root);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    onTestFinished(() => {
      Object.defineProperty(process, "platform", platform);
      vi.unstubAllEnvs();
    });
    const began = performance.now();
    await session.close();
    expect(performance.now() - began).toBeLessThan(CLOSED_EXIT_MS + 1_000);
    expect(running(pid)).toBe(true);
    await gone([pid, ...commands()]);
  }, 20_000);

  it("#3024: ends one that never answered a Stop while its command can still be found", async () => {
    // Only the wait for its answer passes at once.
    const clock: Clock = {
      sleep: (ms) => (ms === CANCEL_WAIT_MS ? Promise.resolve() : SYSTEM_CLOCK.sleep(ms)),
    };
    const { session, heard, pid, commands } = await bot("cancel", clock);
    await session.interruptTurn();
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    await session.close();
    await gone([pid, ...commands()]);
  }, 20_000);
});
