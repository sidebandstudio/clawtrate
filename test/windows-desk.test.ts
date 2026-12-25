// The Windows packaged checks' own desktop helper (e2e-packaged/windows.ts), as far as it runs here:
// what it asks PowerShell to do, and how it reads the answers (#5498).
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { windowCloseFile } from "../apps/desktop/src/main/window-close.ts";
import { tempDir } from "./temp-dir.ts";

const shell = vi.hoisted(() => ({
  calls: [] as { args: string[]; env: NodeJS.ProcessEnv }[],
  answer: "",
  failed: "",
}));
vi.mock("node:child_process", () => ({
  execFileSync: (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    shell.calls.push({ args: [file, ...args], env: options.env });
    if (shell.failed)
      throw Object.assign(new Error("the whole script"), { status: 1, stdout: shell.failed });
    return shell.answer;
  },
}));

const { cancelledSignOut, DESK_SOURCE, exitFromTray, pictureLines, quitsWhenClosed, trayMenuFrom } =
  await import("../e2e-packaged/windows.ts");

beforeEach(() => {
  shell.calls.length = 0;
  shell.failed = "";
});

it("#5498: a check that ends its app starts it with Keep running off, as the app reads its own setting", () => {
  const data = join(tempDir("desk-"), "data");
  expect(windowCloseFile(join(data, "window-close.json")).keepsRunning()).toBe(true);
  quitsWhenClosed(data);
  expect(windowCloseFile(join(data, "window-close.json")).keepsRunning()).toBe(false);
});

it("#5498: a cancelled sign-out is asked about, then told to every window as one that goes on", () => {
  shell.answer = "1 0\r\n";
  expect(cancelledSignOut(4242)).toEqual({ asked: 1, held: 0 });
  const [call] = shell.calls;
  expect(call!.args[0]).toBe("powershell.exe");
  expect(call!.args.at(-1)).toContain("[ClawtrateCheck.Desk]::CancelledSignOut(4242)");
  expect(call!.env.CLAWTRATE_DESK_SOURCE).toBe(DESK_SOURCE);
  // WM_QUERYENDSESSION for a sign-out, then WM_ENDSESSION with FALSE, never with TRUE.
  const asked = DESK_SOURCE.indexOf(
    "SendMessageTimeout(hwnd, 0x11, IntPtr.Zero, new IntPtr(0x80000000L)",
  );
  expect(asked).toBeGreaterThan(0);
  expect(DESK_SOURCE.indexOf("SendMessageTimeout(hwnd, 0x16, IntPtr.Zero,")).toBeGreaterThan(asked);
  expect(DESK_SOURCE).not.toContain("0x16, new IntPtr(1)");
});

it("#5498: Exit is pressed by the script that opened the icon's menu, after its picture, and its lines say what was there", () => {
  const png = Buffer.from("\x89PNG\r\n\x1a\nmenu");
  shell.answer = [
    "icon S_FALSE 0,0,0,0",
    "chevron Show Hidden Icons at 1612,992",
    "shown S_OK 1700,980,1724,1004",
    "right-press at 1712,992",
    "opened Clawtrate 4242 #32768",
    "items Open Clawtrate|Exit",
    `png ${png.toString("base64")}`,
    "pressed Exit",
    "",
  ].join("\r\n");
  expect(exitFromTray(4242)).toEqual({
    said: [
      "icon S_FALSE 0,0,0,0",
      "chevron Show Hidden Icons at 1612,992",
      "shown S_OK 1700,980,1724,1004",
      "right-press at 1712,992",
      "opened Clawtrate 4242 #32768",
      "items Open Clawtrate|Exit",
      "pressed Exit",
    ],
    items: ["Open Clawtrate", "Exit"],
    pressed: true,
    png,
  });
  expect(shell.calls).toHaveLength(1);
  const script = shell.calls[0]!.args.at(-1)!;
  const picture = script.indexOf("Picture ($desk::RectOf($menu))");
  expect(picture).toBeGreaterThan(0);
  // Exit is pressed only where the app's own menu is under it.
  expect(script).toMatch(/function ExitShows \{[^}]+if \(\$root -ne \$menu\) \{ throw/);
  const own = script.indexOf("  ExitShows\n", picture);
  expect(own).toBeGreaterThan(picture);
  expect(script.indexOf("$desk::Press($x, $y, $false)", picture)).toBeGreaterThan(own);
  // The hidden icons' button by its names first, and never another Clawtrate's icon.
  expect(script.indexOf("'Show Hidden Icons'")).toBeLessThan(script.indexOf("'SystemTrayIcon'"));
  expect(script).toContain("::AnothersIconAt($id, $x, $y)");
  // A menu with no Exit had none pressed.
  expect(trayMenuFrom("icon S_OK 1,2,3,4\nitems Open Clawtrate\npng ")).toMatchObject({
    items: ["Open Clawtrate"],
    pressed: false,
  });
});

it("#5498: an icon and a menu item are known by their letters, whatever Windows puts in front of the name", () => {
  shell.answer = "";
  exitFromTray(4242);
  const script = shell.calls[0]!.args.at(-1)!;
  const [, around] = /function Plain\(\$name\) \{ \$name -replace '([^']+)', '' \}/.exec(script)!;
  const plain = (name: string) => name.replace(new RegExp(around!, "gu"), "");
  // As Windows Server 2025 named it, in the log of the first run there: the character may be any.
  for (const name of [" Clawtrate", "\u00a0Clawtrate", "\u200bClawtrate", "Clawtrate"])
    expect(plain(name), JSON.stringify(name)).toBe("Clawtrate");
  expect(plain("\u200eOpen Clawtrate")).toBe("Open Clawtrate");
  // The one place the name is compared, which the place Windows gives and the search by name both use.
  expect(script.split("-like 'Clawtrate*'")).toHaveLength(2);
  expect(script).not.toContain("-notlike 'Clawtrate*'");
  expect(script.split("(IsClawtrate $part)")).toHaveLength(3);
});

it("#5498: other apps' names and the corner of the screen are in GitHub's log alone", () => {
  shell.answer = "";
  exitFromTray(4242);
  const script = shell.calls[0]!.args.at(-1)!;
  expect(script).toContain("$github = $env:GITHUB_ACTIONS -ceq 'true'");
  // The corner's picture, another app's process and kind, and any name that isn't Clawtrate's.
  expect(script).toContain("if ($github) { try { $r = $desk::RectOf($bar); Picture ");
  expect(script).toContain("if ($github -or $owner -eq $id -or $owner -eq $shell -or");
  expect(script).toContain("$github -or (Plain $_) -eq 'Clawtrate'");
  // The menu's own picture is taken only once nothing lies over Exit.
  const shows = script.indexOf("  ExitShows\n");
  expect(shows).toBeGreaterThan(0);
  expect(shows).toBeLessThan(script.indexOf("Picture ($desk::RectOf($menu))"));
});

it("#5498: a script that fails says every line it had come to, and logs its picture apart", () => {
  shell.failed = "icon S_FALSE 0,0,0,0\r\npng AAAA\r\nfailed the hidden icons did not open\r\n";
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(() => exitFromTray(4242)).toThrow(
      "the icon's menu could not be used:\nicon S_FALSE 0,0,0,0\nfailed the hidden icons did not open\nPowerShell ended with 1",
    );
    // The picture of where the icon is goes to the log, apart from the lines.
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("AAAA"));
  } finally {
    log.mockRestore();
  }
});

it("#5498: the menu's picture comes out of the job's log whole, in short lines between two markers", () => {
  const png = Buffer.from(Array.from({ length: 700 }, (_, at) => at % 256));
  const lines = pictureLines("#5498 tray menu", png);
  expect(lines[0]).toBe("----- BEGIN #5498 tray menu (PNG, base64) -----");
  expect(lines.at(-1)).toBe("----- END #5498 tray menu -----");
  const body = lines.slice(1, -1);
  expect(body.length).toBeGreaterThan(5);
  for (const line of body) expect(line.length).toBeLessThanOrEqual(76);
  expect(Buffer.from(body.join(""), "base64")).toEqual(png);
});
