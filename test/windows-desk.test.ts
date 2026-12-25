// The Windows packaged checks' own desktop helper (e2e-packaged/windows.ts), as far as it runs here:
// what it asks PowerShell to do, and how it reads the answers (#5498).
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { windowCloseFile } from "../apps/desktop/src/main/window-close.ts";
import { tempDir } from "./temp-dir.ts";

const shell = vi.hoisted(() => ({
  calls: [] as { args: string[]; env: NodeJS.ProcessEnv }[],
  answer: "",
}));
vi.mock("node:child_process", () => ({
  execFileSync: (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    shell.calls.push({ args: [file, ...args], env: options.env });
    return shell.answer;
  },
}));

const { cancelledSignOut, DESK_SOURCE, exitFromTray, pictureLines, quitsWhenClosed, trayMenuFrom } =
  await import("../e2e-packaged/windows.ts");

beforeEach(() => {
  shell.calls.length = 0;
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
    "chevron Show Hidden Icons",
    "shown S_OK 1700,980,1724,1004",
    "items Open Clawtrate|Exit",
    `png ${png.toString("base64")}`,
    "pressed Exit",
    "",
  ].join("\r\n");
  expect(exitFromTray(4242)).toEqual({
    icon: "S_FALSE 0,0,0,0",
    shownIcon: "S_OK 1700,980,1724,1004",
    chevron: "Show Hidden Icons",
    items: ["Open Clawtrate", "Exit"],
    pressed: true,
    png,
  });
  expect(shell.calls).toHaveLength(1);
  const script = shell.calls[0]!.args.at(-1)!;
  const picture = script.indexOf("'png '");
  expect(script.indexOf("CopyFromScreen")).toBeLessThan(picture);
  expect(script.indexOf("$box.Y + $box.Height / 2), $false)", picture)).toBeGreaterThan(picture);
  // The hidden icons' button by its names first, and never another Clawtrate's icon.
  expect(script.indexOf("'Show Hidden Icons'")).toBeLessThan(script.indexOf("'SystemTrayIcon'"));
  expect(script).toContain("::AnothersIconAt($id, $x, $y)");
  // On the taskbar at once: no hidden icons were shown, and a menu with no Exit had none pressed.
  expect(trayMenuFrom("icon S_OK 1,2,3,4\nitems Open Clawtrate\npng ")).toMatchObject({
    shownIcon: null,
    chevron: null,
    items: ["Open Clawtrate"],
    pressed: false,
  });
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
