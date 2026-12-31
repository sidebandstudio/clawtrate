// Enter held down in another app while a chat link brings Clawtrate's window forward (#5022).
//
// A chat link puts its words in the message field and sends nothing. A key held since before the
// window came forward must not send them either. Chromium marks a held key's keydowns as repeats,
// which the message field ignores (#103), and this checks that on Windows that holds for the first
// keydown that reaches the window too. A synthetic page or DevTools key event can't show it, because
// that flag is what it would choose itself. So this check uses Windows' own input.
//
// A helper PowerShell of the test's own shows a window, clicks it with SendInput so it comes forward
// as a person's click brings an app forward, and presses Enter there with SendInput, without letting
// it go. Its window sees the press, and a second keydown as the key repeats, with Windows' "already
// down" bit set. Still holding the key, it starts the app's second launch with a chat link, as a
// browser does when it opens one, and waits for Windows to bring the app's window forward. Once the
// link's words are in the message field, it sends Enter's repeats: more keydowns of a key that is
// down, which Windows marks as repeats as it marks a keyboard's own. Then it lets go.
//
// What it shows: what Chromium in the packaged app makes of a key that is down in Windows' own key
// state, and repeating, as the window comes forward, and whether the link's words are sent. What it
// can't show: a keyboard's own repeat timing, which comes from its driver; how Chromium would treat a
// keyboard's key differently from SendInput's, which Windows marks as injected and Chromium's repeat
// check doesn't read; Alt+Enter, which Windows sends as another message; a link that starts the app or
// finds its window minimized; and a Mac, where the check is skipped.
//
// The app is a copy of the run's on a data folder of the test's own, so the run's app and its state
// are left as they were. The check prints which outcome it saw.
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { CHAT_LINK_SCHEME } from "../packages/core/src/chat-link.ts";
import { debuggingPort, ownWindow } from "./desktop-driver.ts";
import { CHECKOUT, launchArgs, launchPlace, packagedExecutable } from "./global-setup.ts";
import { exitOf } from "./overlay-diagnostics.ts";
import { quitWithin, withCleanup } from "./quit.ts";
import { runsEnded } from "./runs-ended.ts";
import { askToClose, forceEnd, mainWindowTitle, openQuestion } from "./windows.ts";

test.skip(
  process.platform !== "win32",
  "#5022 is how Chromium on Windows reports a key held as the window comes forward",
);
test.describe.configure({ mode: "serial", retries: 0 });

const APP = process.env.CLAWTRATE_PACKAGED_APP!;
const SANDBOX = process.env.CLAWTRATE_PACKAGED_SANDBOX!;

const POWERSHELL = win32.join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
/** A single-quoted PowerShell string. */
const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
/** One argument of a Windows command line, quoted when it holds a space. None of the test's holds a quote mark. */
function argument(value: string): string {
  if (value.includes('"')) throw new Error("an argument with a quote mark");
  return /[ \t]/.test(value) ? `"${value.replace(/(\\+)$/, "$1$1")}"` : value;
}

/** Enter's repeats once the window is forward: at 30 a second, Windows' fastest keyboard repeat. */
const REPEATS = 6;
const REPEAT_MS = 33;

const NATIVE = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace ClawtrateCheck {
  // The helper's own window: it keeps the lParam of each WM_KEYDOWN for Enter that reaches it.
  public class Holder : Form {
    public List<long> EnterDowns = new List<long>();
    protected override void WndProc(ref Message m) {
      if (m.Msg == 0x0100 && m.WParam.ToInt64() == 0x0D) EnterDowns.Add(m.LParam.ToInt64());
      base.WndProc(ref m);
    }
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public int dwFlags; public int time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public int dwFlags; public int time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public int type; public InputUnion u; }

  public static class Input {
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);

    static uint Send(INPUT[] inputs) { return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))); }

    // One key event, as a keyboard's: its virtual key and its scan code. Returns how many Windows took.
    public static uint Key(ushort key, bool up) {
      INPUT[] one = new INPUT[1];
      one[0].type = 1;
      one[0].u.ki.wVk = key;
      one[0].u.ki.wScan = (ushort)MapVirtualKey(key, 0);
      one[0].u.ki.dwFlags = up ? 2 : 0;
      return Send(one);
    }

    // The left button pressed and let go where the pointer is. Returns how many events Windows took.
    public static uint Click() {
      INPUT[] two = new INPUT[2];
      two[0].type = 0;
      two[0].u.mi.dwFlags = 0x0002;
      two[1].type = 0;
      two[1].u.mi.dwFlags = 0x0004;
      return Send(two);
    }

    // The process whose window has the foreground, or 0 when none has.
    public static int FrontProcess() {
      int pid = 0;
      IntPtr window = GetForegroundWindow();
      if (window == IntPtr.Zero) return 0;
      GetWindowThreadProcessId(window, out pid);
      return pid;
    }

    public static bool EnterDown() { return (GetAsyncKeyState(0x0D) & 0x8000) != 0; }
  }
}
`;

/**
 * The helper. It reports each step as one JSON line, and refuses with a reason where its setup
 * didn't hold. "repeat" sends Enter's repeats and lets go; "press" then presses Enter once, new.
 * Anything else, or the end of its input, ends it. Enter is let go whatever happens.
 */
function helperScript(appPid: number, exe: string, line: string): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
${NATIVE}
'@
function Say($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush() }
function Pump($ms) {
  $until = [DateTime]::UtcNow.AddMilliseconds($ms)
  do { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 5 } while ([DateTime]::UtcNow -lt $until)
}
$io = [ClawtrateCheck.Input]
$app = ${appPid}
$held = $false
$form = New-Object ClawtrateCheck.Holder
$form.Text = 'Clawtrate held key check'
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(60, 60)
$form.Size = New-Object System.Drawing.Size(360, 240)
$form.TopMost = $true
try {
  $form.Show()
  Pump 300
  # A click in its window brings it forward, as a person's click brings an app forward.
  $at = $form.PointToScreen((New-Object System.Drawing.Point(120, 80)))
  if (-not $io::SetCursorPos($at.X, $at.Y)) { Say @{ refused = 'Windows did not move the pointer' }; return }
  if ($io::Click() -ne 2) { Say @{ refused = 'Windows refused the click' }; return }
  $by = [DateTime]::UtcNow.AddSeconds(5)
  while ($io::FrontProcess() -ne $PID -and [DateTime]::UtcNow -lt $by) { Pump 20 }
  if ($io::FrontProcess() -ne $PID) { Say @{ refused = "the helper's window did not come forward; process $($io::FrontProcess()) has it" }; return }
  $form.TopMost = $false
  # Enter goes down here, and repeats once.
  if ($io::Key(0x0D, $false) -ne 1) { Say @{ refused = 'Windows refused the key press' }; return }
  $held = $true
  Pump 150
  if ($io::Key(0x0D, $false) -ne 1) { Say @{ refused = 'Windows refused the key repeat' }; return }
  Pump 150
  Say @{ held = @{ down = $io::EnterDown(); front = ($io::FrontProcess() -eq $PID); keydowns = @($form.EnterDowns) } }
  # The link opens from the process the key went down in, as a browser opens one.
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = ${quoted(exe)}
  $start.Arguments = ${quoted(line)}
  $start.UseShellExecute = $false
  $launched = [System.Diagnostics.Process]::Start($start)
  $since = [DateTime]::UtcNow
  $by = $since.AddSeconds(20)
  while ($io::FrontProcess() -ne $app -and [DateTime]::UtcNow -lt $by) { Pump 20 }
  $front = $io::FrontProcess()
  if ($front -ne $app) { Say @{ refused = "the app's window did not come forward; process $front has it" }; return }
  Say @{ forward = @{ ms = [int]([DateTime]::UtcNow - $since).TotalMilliseconds; down = $io::EnterDown(); launch = $launched.Id } }
  if ([Console]::In.ReadLine() -ne 'repeat') { return }
  $fronts = @()
  for ($i = 0; $i -lt ${REPEATS}; $i++) {
    if ($io::Key(0x0D, $false) -ne 1) { Say @{ refused = 'Windows refused a key repeat' }; return }
    $fronts += $io::FrontProcess()
    Pump ${REPEAT_MS}
  }
  $null = $io::Key(0x0D, $true)
  $held = $false
  Pump 50
  Say @{ repeated = @{ count = ${REPEATS}; front = @($fronts | Where-Object { $_ -ne $app }).Count -eq 0; down = $io::EnterDown() } }
  if ([Console]::In.ReadLine() -ne 'press') { return }
  $front = $io::FrontProcess()
  if ($io::Key(0x0D, $false) -ne 1) { Say @{ refused = 'Windows refused the new press' }; return }
  $held = $true
  Pump 60
  $null = $io::Key(0x0D, $true)
  $held = $false
  Say @{ pressed = @{ front = ($front -eq $app) } }
  $null = [Console]::In.ReadLine()
} finally {
  if ($held) { $null = $io::Key(0x0D, $true) }
  $form.Close()
}
`;
}

type Refused = { refused: string };
type Held = { held: { down: boolean; front: boolean; keydowns: number[] } };
type Forward = { forward: { ms: number; down: boolean; launch: number } };
type Repeated = { repeated: { count: number; front: boolean; down: boolean } };
type Pressed = { pressed: { front: boolean } };

/** One keydown of Enter as the page saw it. */
type Keydown = {
  repeat: boolean;
  trusted: boolean;
  /** The test id of the element that had the keyboard. */
  at: string | null;
  /** What the message field held as it came. */
  field: string | null;
  focused: boolean;
  /** Whether the page's handlers cancelled it. */
  cancelled?: boolean;
};

/** Windows' "already down" bit of a WM_KEYDOWN's lParam. */
const ALREADY_DOWN = 2 ** 30;

test("#5022: Enter held in another app as a chat link brings the window forward on Windows sends nothing", async () => {
  test.setTimeout(180_000);
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "held-key-")),
  );
  const data = join(dir, "data");
  mkdirSync(data, { recursive: true });
  const place = launchPlace(dir);
  const exe = packagedExecutable(APP);
  const copy = spawn(exe, launchArgs(data, SANDBOX, CHECKOUT), {
    cwd: place.cwd,
    env: place.env,
    stdio: "ignore",
  });
  const exited = new Promise((resolve) => {
    copy.once("exit", resolve);
    copy.once("error", resolve);
  });
  let view: Browser | undefined;
  let helper: ChildProcessWithoutNullStreams | undefined;
  await withCleanup(
    async () => {
      view = await chromium.connectOverCDP(`http://127.0.0.1:${await debuggingPort(data, copy)}`);
      const page = await ownWindow(view, () => exitOf(copy));
      await expect(page.getByTestId("bot-list")).toBeVisible({ timeout: 30_000 });
      const { botId, gatewayId, words, state } = await makeBot(page);
      const link = `${CHAT_LINK_SCHEME}://chat?bot=${botId}&gateway=${gatewayId}&text=${encodeURIComponent(words)}`;
      await recordKeydowns(page);
      const keydowns = () =>
        page.evaluate(() => (window as unknown as { heldKeyCheck: Keydown[] }).heldKeyCheck);
      const transcript = page.getByTestId("transcript");
      const field = page.getByTestId("composer-input");
      const sent = async () => (await transcript.getByText(words, { exact: true }).count()) > 0;

      // The second launch, as Windows starts it for a link, on the copy's data folder.
      const line = [`--user-data-dir=${data}`, `--clawtrate-setup-sandbox=${SANDBOX}`, "--", link]
        .map(argument)
        .join(" ");
      const script = join(dir, "held-key.ps1");
      // A byte order mark, or Windows PowerShell reads the file in the system's code page.
      writeFileSync(script, `\ufeff${helperScript(copy.pid!, exe, line)}`, "utf8");
      helper = spawn(
        POWERSHELL,
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
        // Not hidden: Windows would hide the helper's window, the first it shows, with it.
        { cwd: place.cwd, env: place.env },
      );
      const said = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
      // What the helper writes beside its steps, for a failure of the setup.
      const beside: string[] = [];
      helper.stderr.on("data", (chunk: Buffer) => beside.push(chunk.toString()));
      const closed = new Promise((resolve) => helper!.once("close", resolve));
      // A helper that stopped is told by its steps' end, not by the write that finds it gone.
      helper.stdin.on("error", (error) => beside.push(String(error)));
      const next = async <T>(ms: number, stage: string): Promise<T> => {
        const by = Date.now() + ms;
        for (;;) {
          const got = await Promise.race([
            said.next(),
            sleep(Math.max(0, by - Date.now())).then(() => null),
          ]);
          if (got === null)
            throw new Error(`setup: the helper said nothing during ${stage}: ${beside.join("\n")}`);
          if (got.done) {
            await Promise.race([closed, sleep(5_000)]);
            throw new Error(
              `setup: the helper stopped during ${stage} with ${helper!.exitCode}: ${beside.join("\n")}`,
            );
          }
          // Its steps are the lines that hold an object. PowerShell can write others of its own.
          if (!got.value.startsWith("{")) {
            beside.push(got.value);
            continue;
          }
          const value = JSON.parse(got.value) as T | Refused;
          if (typeof value === "object" && value !== null && "refused" in value)
            throw new Error(`setup: ${value.refused}`);
          return value as T;
        }
      };

      // Compiling the helper can take tens of seconds on a runner's first compile.
      const { held } = await next<Held>(90_000, "the press in its own window");
      expect(held.front, "setup: the helper's window had the keyboard as Enter went down").toBe(
        true,
      );
      expect(held.down, "setup: Windows has Enter down").toBe(true);
      expect(
        held.keydowns.map((lParam) => (lParam & ALREADY_DOWN) !== 0),
        "setup: the helper's window got Enter's press, then a repeat Windows marked as already down",
      ).toEqual([false, true]);
      const { forward } = await next<Forward>(30_000, "the link");
      expect(forward.down, "setup: Enter was still down as the window came forward").toBe(true);
      // The link's words in the field, the field with the keyboard, the window with the system's.
      await expect(field).toHaveValue(words, { timeout: 15_000 });
      await expect
        .poll(() =>
          page.evaluate(() => ({
            at: (document.activeElement as HTMLElement | null)?.dataset.testid ?? null,
            focused: document.hasFocus(),
          })),
        )
        .toEqual({ at: "composer-input", focused: true });
      expect(await keydowns(), "setup: no Enter reached the page before its repeats").toEqual([]);

      helper.stdin.write("repeat\n");
      const { repeated } = await next<Repeated>(15_000, "the repeats");
      expect(repeated.front, "setup: the app's window had the keyboard for every repeat").toBe(
        true,
      );
      expect(repeated.down, "setup: Enter was let go").toBe(false);
      // A send leaves the field at once and is in the transcript within a few seconds.
      const until = Date.now() + 5_000;
      while (!(await sent()) && Date.now() < until) await sleep(250);
      const wasSent = await sent();
      const got = await keydowns();
      const evidence = { held, forward, repeated, keydowns: got, sent: wasSent, beside };
      await test.info().attach("held-key.json", {
        body: JSON.stringify(evidence, null, 2),
        contentType: "application/json",
      });
      console.log(`#5022 evidence: ${JSON.stringify(evidence)}`);
      expect(got.length, "setup: the page got Enter's repeats").toBeGreaterThan(0);
      expect(
        got.every(({ trusted, focused }) => trusted && focused),
        "setup: every keydown came from the system, to the window with the keyboard",
      ).toBe(true);
      const first = got[0]!;
      expect(
        first.field,
        "setup: the link's words were in the field as the first keydown came",
      ).toBe(words);
      expect(first.at, "setup: the field had the keyboard as the first keydown came").toBe(
        "composer-input",
      );
      console.log(
        wasSent
          ? `#5022 outcome: SENT. The first keydown of the held Enter came with repeat=${first.repeat}, and the link's words were sent.`
          : `#5022 outcome: NOT SENT. The first keydown of the held Enter came with repeat=${first.repeat}, and the words stayed in the field.`,
      );
      expect(
        wasSent,
        "#5022: a key held since before the window came forward sent the link's words",
      ).toBe(false);
      await expect(field).toHaveValue(words);

      // The control: a new press sends them at once. It shows the check sees a send.
      helper.stdin.write("press\n");
      const { pressed } = await next<Pressed>(15_000, "the new press");
      expect(pressed.front, "setup: the app's window had the keyboard for the new press").toBe(
        true,
      );
      await expect(transcript.getByText(words, { exact: true })).toHaveCount(1, {
        timeout: 15_000,
      });
      expect((await keydowns()).at(-1)?.repeat, "the new press came as one").toBe(false);
      // The chat shows the words before the engine has them. The reply says that their run began.
      await expect(
        transcript.getByText("Hello from the scripted bot.", { exact: true }),
      ).toHaveCount(1, { timeout: 30_000 });
      await runsEnded(state);
    },
    async () => {
      // The helper lets Enter go as it ends.
      const helperGone = helper && new Promise((resolve) => helper!.once("exit", resolve));
      helper?.stdin.end();
      if (helper && helper.exitCode === null) {
        // Longer than its own longest wait, or it is ended with Enter still down.
        await Promise.race([helperGone, sleep(25_000)]);
        if (helper.exitCode === null) forceEnd(helper.pid!);
      }
      await view?.close().catch(() => {});
      if (copy.exitCode !== null) return;
      // Windows refuses the close message until the window is shown.
      const shown = await expect
        .poll(() => mainWindowTitle(copy.pid!), { timeout: 20_000 })
        .toBe("Clawtrate")
        .then(
          () => true,
          () => false,
        );
      let refused: string | null = "its window never showed";
      const quit =
        shown &&
        (await quitWithin(
          () => (refused = askToClose(copy.pid!)),
          () => exited,
          async () => {},
          15_000,
        ));
      const why = quit || refused !== null ? "" : `: ${openQuestion(copy.pid!)}`;
      if (!quit) forceEnd(copy.pid!);
      expect(refused, "asking the copy to close").toBeNull();
      expect(quit, `the copy quit within 15 seconds${why}`).toBe(true);
    },
  );
});

/**
 * A bot of the test's own, made over the window's bridge, the words its link carries, and a read of
 * the state the window has from the main process.
 */
async function makeBot(page: Page) {
  const call = <T>(name: "hello" | "send", command?: object) =>
    page.evaluate(
      ([name, command]) =>
        (
          window as unknown as {
            clawtrateHost: Record<string, (command?: object) => Promise<unknown>>;
          }
        ).clawtrateHost[name]!(command),
      [name, command] as const,
    ) as Promise<T>;
  const state = async () => (await call<{ state: ClawtrateState }>("hello")).state;
  await expect
    .poll(
      async () => {
        const { connection } = await state();
        return connection.status === "connected" && connection.gatewayId !== null;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const nonce = randomBytes(4).toString("hex");
  const name = `Hollis ${nonce}`;
  const { gatewayId, target } = (await state()).connection;
  const { botId } = await call<{ botId: string }>("send", {
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "gpt-5",
    effort: null,
    job: "Keeps the held key check company.",
    stamp: { gatewayId, target },
  });
  await expect(
    page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) }),
  ).toBeVisible({ timeout: 20_000 });
  return { botId, gatewayId: gatewayId!, words: `Held key check ${nonce}`, state };
}

/**
 * Keeps every keydown of Enter the page gets, as it comes, before the app's own handlers, and
 * whether they cancelled it, read after them all.
 */
function recordKeydowns(page: Page) {
  return page.evaluate(() => {
    const seen: { cancelled?: boolean }[] = [];
    (window as unknown as { heldKeyCheck: unknown[] }).heldKeyCheck = seen;
    addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter") return;
        const active = document.activeElement as HTMLElement | null;
        seen.push({
          repeat: event.repeat,
          trusted: event.isTrusted,
          at: active?.dataset.testid ?? active?.tagName ?? null,
          field:
            document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value ??
            null,
          focused: document.hasFocus(),
        } as Keydown);
      },
      true,
    );
    addEventListener("keydown", (event) => {
      if (event.key === "Enter" && seen.length > 0) seen.at(-1)!.cancelled = event.defaultPrevented;
    });
  });
}
