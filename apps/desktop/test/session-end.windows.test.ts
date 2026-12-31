// The end of a Windows session, with a quit's question open, in real Electron: Windows asks the
// window whether the session may end (WM_QUERYENDSESSION), Electron tells the app before it answers,
// and the app's own dialog goes without a press. The message is sent to this file's own window
// alone, so no session ends. The dialog is the one `showWindowsQuit` in src/main/index.ts shows.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { powershellAsync } from "../../../e2e-packaged/windows-beta/app.ts";

const DESKTOP = resolve(import.meta.dirname, "..");

const MAIN = `
import { app, BrowserWindow, dialog } from "electron";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onSessionEnd } from "./session-end.mjs";
const dir = import.meta.dirname;
const tell = (name, value) => {
  writeFileSync(join(dir, name + ".part"), JSON.stringify(value));
  renameSync(join(dir, name + ".part"), join(dir, name));
};
const failed = (error) => {
  tell("answer.json", { failed: String((error && error.stack) || error) });
  app.exit(1);
};
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
app.setPath("userData", join(dir, "profile"));
app.disableHardwareAcceleration();
const question = new AbortController();
const heard = [];
onSessionEnd(app, () => {
  heard.push("ending");
  question.abort();
});
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 500, height: 400 });
  await win.loadURL("data:text/html,<title>Session check</title>");
  const answered = dialog.showMessageBox(win, {
    message: "Otto is still working. Quit and stop it?",
    buttons: ["Quit and stop", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    signal: question.signal,
  });
  // The dialog is up: it keeps its window from being used.
  for (let i = 0; i < 200 && win.isEnabled(); i++) await new Promise((done) => setTimeout(done, 50));
  tell("window.json", String(win.getNativeWindowHandle().readBigUInt64LE()));
  const { response } = await answered;
  tell("answer.json", { heard, response, open: !win.isDestroyed() });
}).catch(failed);
`;

/** Sends one window Windows' own question before a sign-out, and prints its answer: 1 for yes. */
const asks = (window: string) => `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SessionCheck {
  [DllImport("user32.dll", SetLastError = true)]
  static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr first, IntPtr second,
    uint flags, uint ms, out IntPtr result);
  public static string Ask(long window) {
    IntPtr result;
    // WM_QUERYENDSESSION with ENDSESSION_LOGOFF; 2 gives up on a window that hangs.
    if (SendMessageTimeout(new IntPtr(window), 0x0011, IntPtr.Zero, new IntPtr(0x80000000L), 2, 5000,
        out result) == IntPtr.Zero) return "no answer, error " + Marshal.GetLastWin32Error();
    return result.ToString();
  }
}
'@
[SessionCheck]::Ask(${BigInt(window)})`;

describe.runIf(process.platform === "win32")("the end of a Windows session", () => {
  it(
    "#8609: Windows asking a window whether the session may end reaches the app, takes its question away as Cancel and is answered yes",
    { timeout: 300_000 },
    async () => {
      // Requiring the package fetches the program where it isn't there yet, and says so first.
      const electron = execFileSync(process.execPath, ["-p", "require('electron')"], {
        cwd: DESKTOP,
        encoding: "utf8",
      })
        .trim()
        .split(/\r?\n/)
        .at(-1)!;
      const dir = mkdtempSync(join(tmpdir(), "clawtrate-session-end-"));
      onTestFinished(() =>
        rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }),
      );
      const source = readFileSync(join(DESKTOP, "src/main/session-end.ts"), "utf8");
      writeFileSync(join(dir, "session-end.mjs"), stripTypeScriptTypes(source));
      writeFileSync(join(dir, "main.mjs"), MAIN);
      const child = spawn(electron, [join(dir, "main.mjs")], { cwd: dir, stdio: "ignore" });
      const ended = new Promise((done) => child.once("close", done));
      onTestFinished(async () => {
        child.kill();
        await ended;
      });
      const read = async (name: string) => {
        await vi.waitFor(
          () => expect([existsSync(join(dir, name)), child.exitCode]).toEqual([true, null]),
          { timeout: 60_000, interval: 100 },
        );
        return JSON.parse(readFileSync(join(dir, name), "utf8")) as unknown;
      };
      expect(await powershellAsync(asks(String(await read("window.json"))))).toBe("1");
      expect(await read("answer.json")).toEqual({
        heard: ["ending"],
        response: 1,
        open: true,
      });
    },
  );
});
