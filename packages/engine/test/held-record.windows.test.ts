// #8820: the record as a backup or a virus scanner holds it on Windows: open in another program that
// lets nobody else open it, or nobody write to it. No other system has a file held like that, so
// `held-start.test.ts` has the same with a stand-in.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { EngineHeldError, startEngine } from "../src/start.ts";
import { SECRET } from "./socket.ts";

/** Another program's hold on `path`, shared as `share` says, until what it gives is called. */
async function heldBy(path: string, share: "Read" | "None"): Promise<() => Promise<void>> {
  const program = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const script =
    "$ErrorActionPreference='Stop'\n" +
    "$f=[IO.File]::Open($env:CLAWTRATE_HELD,'Open','Read',$env:CLAWTRATE_SHARE)\n" +
    "[Console]::Out.WriteLine('held')\n" +
    "[void][Console]::In.ReadToEnd()\n" +
    "$f.Close()";
  const child = spawn(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, CLAWTRATE_HELD: path, CLAWTRATE_SHARE: share },
    windowsHide: true,
  });
  let error = "";
  child.stderr.on("data", (data: Buffer) => (error += String(data)));
  const closed = once(child, "close");
  const release = async () => {
    if (!child.stdin.writableEnded) child.stdin.end();
    const [code] = await closed;
    expect(code, error).toBe(0);
  };
  onTestFinished(release);
  await Promise.race([
    once(child.stdout, "data"),
    closed.then(() => {
      throw new Error(`The holder closed early: ${error}`);
    }),
  ]);
  return release;
}

describe.runIf(process.platform === "win32")("a start while another program has the record", () => {
  it.each(["None", "Read"] as const)(
    "#8820: names the record held with FileShare.%s, leaves it as it is, and opens it once it is let go",
    async (share) => {
      const home = join(tempDir("held-record-"), "h");
      const record = join(home, "record.sqlite");
      const start = () => startEngine({ home, ownerSecret: SECRET, agents: new Map(), env: {} });
      const first = await start();
      const { engineId } = first;
      await first.close();
      const before = readFileSync(record);
      const release = await heldBy(record, share);
      for (let press = 1; press <= 2; press += 1) {
        const said = await start().catch((error: unknown) => error);
        expect(said).toBeInstanceOf(EngineHeldError);
        expect(said).toMatchObject({
          why: "blocked",
          detail: `Another program is using ${record}.`,
          record: true,
        });
      }
      await release();
      expect(readFileSync(record).equals(before)).toBe(true);
      expect(existsSync(`${record}-wal`)).toBe(false);
      const again = await start();
      expect(again.engineId).toBe(engineId);
      await again.close();
    },
    60_000,
  );
});
