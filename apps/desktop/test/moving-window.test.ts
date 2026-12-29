// The small window while Clawtrate moves to Applications (#5730), in a stand-in for Electron's.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MOVING_LINE, movingOptions, movingPage, showMoving } from "../src/main/moving-window.ts";

describe("the small window while Clawtrate moves", () => {
  it("#5730: it says one line, with no script, nothing from outside and nothing that moves", () => {
    const page = movingPage(Buffer.from("a picture"));
    expect(MOVING_LINE).toBe("Moving Clawtrate to Applications…");
    const body = page.slice(page.indexOf("<body>"));
    expect(body.replaceAll(/<[^>]*>/gu, "").trim()).toBe(MOVING_LINE);
    expect(page).toContain("default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    expect(page).not.toMatch(/<script|<button|<link|https?:|url\(|animation|transition/iu);
    // The picture says nothing that the line doesn't.
    expect(page).toContain('<img alt="" src="data:image/png;base64,YSBwaWN0dXJl">');
  });

  it("#5730: it has no title bar, no way to the app, and the system's light or dark", () => {
    const { webPreferences, ...light } = movingOptions(false);
    expect(webPreferences).toEqual({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      javascript: false,
      devTools: false,
    });
    // VoiceOver reads the title as the window comes up.
    expect(light).toMatchObject({ frame: false, show: false, center: true, title: MOVING_LINE });
    const page = movingPage(Buffer.alloc(0));
    const dark = movingOptions(true);
    expect(dark.backgroundColor).not.toBe(light.backgroundColor);
    expect(page).toContain(`background: ${light.backgroundColor}`);
    expect(page.slice(page.indexOf("prefers-color-scheme: dark"))).toContain(
      `background: ${dark.backgroundColor}`,
    );
  });

  it("#5730: Command-W leaves it open while it moves, and a quit closes it", async () => {
    const icon = join(tempDir("moving-window-"), "icon.png");
    writeFileSync(icon, "a picture");
    const heard = new Map<string, (event?: unknown) => void>();
    const hear = (name: string, listener: () => void) => heard.set(name, listener);
    const win = {
      on: hear,
      once: hear,
      show: vi.fn(),
      showInactive: vi.fn(),
      destroy: vi.fn(),
      // Taken away while it loads.
      loadURL: vi.fn((_url: string) => Promise.reject(new Error("ERR_ABORTED"))),
    };
    let ending = false;
    const away = showMoving(win as unknown as BrowserWindow, icon, () => ending);
    const [type, page] = win.loadURL.mock.calls[0]![0].split(",");
    expect(type).toBe("data:text/html;charset=utf-8;base64");
    expect(Buffer.from(page!, "base64").toString()).toBe(movingPage(Buffer.from("a picture")));
    expect(win.show).not.toHaveBeenCalled();
    heard.get("ready-to-show")!();
    // It comes after a press in Clawtrate, so it is always in front.
    expect(win.show).toHaveBeenCalledOnce();
    expect(win.showInactive).not.toHaveBeenCalled();
    const close = () => {
      const event = { preventDefault: vi.fn() };
      heard.get("close")!(event);
      return event.preventDefault.mock.calls.length === 0;
    };
    expect(close()).toBe(false);
    ending = true;
    expect(close()).toBe(true);
    expect(win.destroy).not.toHaveBeenCalled();
    away();
    expect(win.destroy).toHaveBeenCalledOnce();
  });
});
