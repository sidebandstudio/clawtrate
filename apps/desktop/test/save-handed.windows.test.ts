// Saving a file a bot sent back, on a real Windows disk: the main process's own writing, over a
// file that is there, one another program has open, and names Windows takes to be one. The other
// program is Windows PowerShell. Every name and text is invented.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { link, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { writeExactly, writeNew, writePieces } from "../src/main/save.ts";

/** The disk's own calls, as the main process gives them. */
const disk = { readFile, writeFile, rename, rm, stat, open, link };
const unmarked = async () => {};
const TEXT = "the plan the bot sent back";

/** The file as the engine serves it, a piece at a time. */
async function* pieces() {
  yield Buffer.from(TEXT.slice(0, 9));
  yield Buffer.from(TEXT.slice(9));
}
const save = (target: string) => writePieces(disk, target, TEXT.length, pieces(), unmarked);

/** Hold the file against renames, optionally refusing reads and writes too. */
async function heldOpen(path: string, sharing: "ReadWrite" | "None" = "ReadWrite") {
  const program = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const script =
    "$ErrorActionPreference='Stop'\n" +
    `$f=[IO.File]::Open($env:CLAWTRATE_HELD,'Open','ReadWrite','${sharing}')\n` +
    "[Console]::Out.WriteLine('held')\n" +
    "[void][Console]::In.ReadToEnd()\n" +
    "$f.Close()";
  const child = spawn(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, CLAWTRATE_HELD: path },
    windowsHide: true,
  });
  let said = "";
  child.stderr.on("data", (data: Buffer) => (said += String(data)));
  const ended = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", (error) => {
      said += error.message;
      resolve();
    });
  });
  const release = async () => {
    child.stdin.end();
    await ended;
  };
  onTestFinished(release);
  await Promise.race([
    new Promise((resolve) => child.stdout.once("data", resolve)),
    ended.then(() => {
      throw new Error(`The other program ended first: ${said}`);
    }),
  ]);
  return { release };
}

describe.runIf(process.platform === "win32")("saving a file a bot sent back on Windows", () => {
  it("#2111: it is saved whole over an older one, and at a path longer than 260 characters", async () => {
    const folder = tempDir("save-handed-");
    const deep = join(
      folder,
      ...Array.from({ length: 5 }, () => "long folder name ".repeat(3) + "end"),
    );
    mkdirSync(deep, { recursive: true });
    expect(join(deep, "Été plan.txt").length).toBeGreaterThan(260);
    for (const at of [folder, deep]) {
      const target = join(at, "Été plan.txt");
      writeFileSync(target, "an older plan, longer than the one the bot sent back");
      expect(await save(target)).toEqual({ status: "saved", name: "Été plan.txt" });
      expect(readFileSync(target, "utf8")).toBe(TEXT);
      expect(readdirSync(at).filter((name) => name.endsWith(".part"))).toEqual([]);
    }
  }, 60_000);

  it("#2111: a file open in another program stays as it was, with nothing left beside it, and saves once closed", async () => {
    const folder = tempDir("save-handed-");
    const target = join(folder, "plan.txt");
    writeFileSync(target, "an older plan");
    const { release } = await heldOpen(target);
    expect(await save(target)).toEqual({
      status: "failed",
      message: "Another program may have this file open. Close it there and try again.",
      target: "unchanged",
    });
    expect(readFileSync(target, "utf8")).toBe("an older plan");
    expect(readdirSync(folder)).toEqual(["plan.txt"]);
    await release();
    expect(await save(target)).toEqual({ status: "saved", name: "plan.txt" });
    expect(readFileSync(target, "utf8")).toBe(TEXT);
  }, 60_000);

  it.each(["streamed file", "bot export"])(
    "#6117: a %s saves when the other program releases its exclusive hold after the first rename",
    async (kind) => {
      const folder = tempDir("save-held-");
      const name = kind === "bot export" ? "plan.clawtrate-bot.json" : "plan.txt";
      const target = join(folder, name);
      writeFileSync(target, "earlier");
      const { release } = await heldOpen(target, "None");
      let refused = 0;
      const fs = {
        ...disk,
        async rename(from: string, to: string) {
          try {
            await rename(from, to);
          } catch (error) {
            if (++refused === 1) await release();
            throw error;
          }
        },
      };
      const result =
        kind === "bot export"
          ? await writeExactly(fs, target, Buffer.from(TEXT), unmarked)
          : await writePieces(fs, target, TEXT.length, pieces(), unmarked);
      expect(refused).toBeGreaterThan(0);
      expect(result).toEqual({ status: "saved", name });
      expect(readFileSync(target, "utf8")).toBe(TEXT);
      expect(readdirSync(folder)).toEqual([name]);
    },
    60_000,
  );

  it("#6117: an exclusive hold leaves the previous file intact and explains how to save it", async () => {
    const folder = tempDir("save-held-");
    const target = join(folder, "plan.txt");
    writeFileSync(target, "earlier");
    const { release } = await heldOpen(target, "None");
    expect(await save(target)).toEqual({
      status: "failed",
      message: "Another program may have this file open. Close it there and try again.",
      target: "unknown",
    });
    await release();
    expect(readFileSync(target, "utf8")).toBe("earlier");
    expect(readdirSync(folder)).toEqual(["plan.txt"]);
  }, 60_000);

  it("#2111: files saved together never go over one whose name differs only by case", async () => {
    const folder = tempDir("save-handed-");
    writeFileSync(join(folder, "PLAN.txt"), "an older plan");
    const name = await writeNew(disk, folder, "plan.txt", TEXT.length, pieces(), unmarked);
    expect(name.toLowerCase()).not.toBe("plan.txt");
    expect(readdirSync(folder).sort()).toEqual(["PLAN.txt", name].sort());
    expect(readFileSync(join(folder, "PLAN.txt"), "utf8")).toBe("an older plan");
    expect(readFileSync(join(folder, name), "utf8")).toBe(TEXT);
  }, 60_000);
});
