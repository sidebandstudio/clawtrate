// What the app opens in the system's browser, and what it says when the system can't.
import { expect, it, vi } from "vitest";
import { openExternally, openPage } from "../src/main/open-page.ts";

const LINK = "https://auth.example.invalid/oauth/authorize?state=synthetic";

it("#8994: an https page the app asks for is opened, and one the system couldn't open is said without its address", async () => {
  const open = vi.fn(async (_url: string) => {});
  const said = ["log", "warn", "error"].map((kind) =>
    vi.spyOn(console, kind as "log").mockImplementation(() => {}),
  );
  expect(await openPage(true, LINK, open)).toBe(true);
  expect(open.mock.calls).toEqual([[LINK]]);
  open.mockRejectedValueOnce(new Error(`Failed to open ${LINK}`));
  expect(await openPage(true, LINK, open)).toBe(false);
  for (const each of said) expect(each).not.toHaveBeenCalled();
});

it("#8994: anything but an https page, or asked by anything but the app's own page, is never opened", async () => {
  const open = vi.fn(async (_url: string) => {});
  for (const raw of ["http://example.invalid/", "file:///etc/hosts", "clawtrate://x", "x", null, 1])
    expect(await openPage(true, raw, open)).toBe(false);
  expect(await openPage(false, LINK, open)).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

it("#8994: a link the system couldn't open leaves no failure behind, which would hold its address", async () => {
  const stray = vi.fn();
  process.on("unhandledRejection", stray);
  // Not a mock of Vitest's: that one handles what it returned.
  const asked: string[] = [];
  const open = (url: string) => {
    asked.push(url);
    return Promise.reject(new Error(`Failed to open ${url}`));
  };
  openExternally(LINK, open);
  openExternally("http://example.invalid/", open);
  for (const raw of ["file:///etc/hosts", "javascript:alert(1)", "x"]) openExternally(raw, open);
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", stray);
  expect(asked).toEqual([LINK, "http://example.invalid/"]);
  expect(stray).not.toHaveBeenCalled();
});
