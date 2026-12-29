import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkEditedNotes, notesHome, ORIGINAL } from "./memory-home.ts";

/** PowerShell keeps the file open without sharing deletion until its input closes. */
async function whileHeld(path: string, share: "Read" | "None", remove: () => Promise<void>) {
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
  try {
    await Promise.race([
      once(child.stdout, "data"),
      closed.then(() => {
        throw new Error(`The holder closed early: ${error}`);
      }),
    ]);
    if (share === "None") expect(() => readFileSync(path)).toThrow();
    else expect(readFileSync(path).length).toBeGreaterThan(0);
    await remove();
    expect(child.exitCode).toBeNull();
  } finally {
    await release();
  }
}

describe.runIf(process.platform === "win32")("deleting chat notes on Windows", () => {
  it("#6130: deleting a chat removes its free notes immediately", async () => {
    const { notes, deleteTask } = await notesHome();
    await deleteTask();
    expect(existsSync(notes)).toBe(false);
  });

  it.each(["Read", "None"] as const)(
    "#6130: the next start removes unchanged notes held with FileShare.%s",
    async (share) => {
      const { notes, deleteTask, restart } = await notesHome();
      await whileHeld(notes, share, deleteTask);
      expect(readFileSync(notes, "utf8")).toBe(ORIGINAL);
      await restart();
      expect(existsSync(notes)).toBe(false);
    },
    30_000,
  );

  it("#6130: a same-size edit to unreadable notes survives with the modification time restored", async () => {
    await checkEditedNotes((notes, remove) => whileHeld(notes, "None", remove));
  }, 30_000);

  it("#6130: a replacement for held notes survives the next start", async () => {
    const { notes, deleteTask, restart } = await notesHome();
    await whileHeld(notes, "Read", deleteTask);
    expect(readFileSync(notes, "utf8")).toBe(ORIGINAL);
    await restart(() => {
      const other = `${notes}.new`;
      writeFileSync(other, "- Replaced.");
      renameSync(other, notes);
    });
    expect(readFileSync(notes, "utf8")).toBe("- Replaced.");
  }, 30_000);

  it("#6130: a personal file saved beside chat notes survives two restarts", async () => {
    const { botId, peer, folder, deleteTask, restart } = await notesHome();
    const name = "memory/tasks/plans.md";
    const text = "- Plant peas.";
    expect(await peer.call("bot.file.write", { botId, name, text, hash: null })).toMatchObject({
      ok: true,
    });
    await deleteTask();
    await restart();
    expect(readFileSync(join(folder, name), "utf8")).toBe(text);
    await restart();
    expect(readFileSync(join(folder, name), "utf8")).toBe(text);
  });

  it("#6130: retrying a held archive keeps new notes at the deleted chat's path", async () => {
    const { notes, folder, deleteTask, restart } = await notesHome(true);
    const archive = join(folder, "archive", "memory.md");
    await whileHeld(archive, "Read", deleteTask);
    expect(existsSync(notes)).toBe(false);
    expect(readFileSync(archive, "utf8")).toContain("Old notes.");
    await restart(() => writeFileSync(notes, "New file."));
    expect(readFileSync(notes, "utf8")).toBe("New file.");
    const after = readFileSync(archive, "utf8");
    expect(after).not.toContain("Old notes.");
    expect(after).toContain("Keep this.");
  }, 30_000);
});
