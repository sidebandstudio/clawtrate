// The Windows packaged checks' own desktop helper (e2e-packaged/windows.ts), as far as it runs here:
// what it asks PowerShell to do, and how it reads the answers (#5498).
import { beforeEach, expect, it, vi } from "vitest";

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

const { askToClose, DESK_SOURCE, pictureLines, trayMenuFrom } =
  await import("../e2e-packaged/windows.ts");

beforeEach(() => {
  shell.calls.length = 0;
});

it("#5498: the checks ask the app to quit as Windows does at sign-out, not by closing its window", () => {
  shell.answer = "1 0\r\n";
  expect(askToClose(4242)).toBeNull();
  const [call] = shell.calls;
  expect(call!.args[0]).toBe("powershell.exe");
  const script = call!.args.at(-1)!;
  expect(script).toContain("[ClawtrateCheck.Desk]::AskEndSession(4242)");
  expect(script).not.toMatch(/taskkill/i);
  // WM_QUERYENDSESSION for a sign-out, to every top-level window, answered by the app's own.
  expect(call!.env.CLAWTRATE_DESK_SOURCE).toBe(DESK_SOURCE);
  expect(DESK_SOURCE).toContain(
    "SendMessageTimeout(hwnd, 0x11, IntPtr.Zero, new IntPtr(0x80000000L)",
  );
  expect(DESK_SOURCE).toContain('ClassOf(hwnd) != "Chrome_WidgetWin_1"');
  // No window of the app's yet: it says so, and a caller asks again or forces it.
  shell.answer = "0 0\r\n";
  expect(askToClose(4242)).toBe("no window of the app's answered");
});

it("#5498: what the icon's menu showed is read from the script's lines: the icon's place, the items, Exit and the picture", () => {
  const png = Buffer.from("\x89PNG\r\n\x1a\nmenu");
  const read = trayMenuFrom(
    [
      "icon 0,0,0,0",
      "shown 1700,980,1724,1004",
      "items Open Clawtrate|Exit",
      "exit 1760,1050",
      `png ${png.toString("base64")}`,
      "",
    ].join("\r\n"),
  );
  expect(read).toEqual({
    icon: "0,0,0,0",
    shownIcon: "1700,980,1724,1004",
    items: ["Open Clawtrate", "Exit"],
    exit: { x: 1760, y: 1050 },
    png,
  });
  // On the taskbar at once: no hidden icons were shown, and a menu with no Exit has none.
  expect(trayMenuFrom("icon 1,2,3,4\nitems Open Clawtrate\npng ")).toMatchObject({
    shownIcon: null,
    items: ["Open Clawtrate"],
    exit: null,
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
