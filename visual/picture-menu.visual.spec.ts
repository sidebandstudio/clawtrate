// A picture's menu in the conversation and in its view (#1385; work-pane.md, "Pictures" and "The
// card's menu", F-305, F-306): opened by right-click, Shift+F10, the Menu key or the More button;
// Open, Copy image, Save image… and Open in default app, each only where it can act, from the
// bytes the picture was drawn from. `pictures=desktop` gives the fixture the desktop host's save
// and its "open in the default app", which record what they were handed and open nothing.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const MINE = "Your picture: calendar.png";
const BOTS = "A picture the bot handed over";
const ALL = ["Open", "Copy image", "Save image…", "Open in default app"];

const open = (page: Page, scene: string, theme: "light" | "dark" = "dark", desktop = true) =>
  openFixture(
    page,
    `scene=${scene}&${OTTO_DISK}&panel=closed${desktop ? "&pictures=desktop" : ""}`,
    theme,
  );
const picture = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const menu = (page: Page, name: string) => page.getByRole("menu", { name });
const items = (page: Page, name: string) => menu(page, name).getByRole("menuitem");
const item = (page: Page, name: string, label: string) =>
  menu(page, name).getByRole("menuitem", { name: label, exact: true });
const viewer = (page: Page, name: string) => page.getByRole("dialog", { name });
/** What an item couldn't do, on screen. */
const failure = (page: Page) => page.getByTestId("picture-failed");
const NOT_DRAWN = "Couldn't open calendar.png. The picture couldn't be drawn.";
/** From here on the page can draw no picture into a PNG. */
const breakDrawing = (page: Page) =>
  page.evaluate(() => {
    HTMLCanvasElement.prototype.getContext = (() =>
      null) as typeof HTMLCanvasElement.prototype.getContext;
  });

async function drawn(page: Page, name: string) {
  await expect
    .poll(() =>
      page
        .getByRole("img", { name })
        .first()
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);
}

/** The picture's own bytes, as base64, from the address it was drawn from. */
const drawnBytes = (page: Page, name: string) =>
  page
    .getByRole("img", { name })
    .first()
    .evaluate((img: HTMLImageElement) => img.src.replace(/^data:[^,]*,/, ""));

type Fixture = {
  clawtrateFixture: {
    savedFiles: Array<{ name: string; data: string }>;
    openedPictures: Array<{ name: string; data: string }>;
    sent: Array<{ type: string }>;
  };
};
const host = (page: Page) =>
  page.evaluate(() => {
    const { savedFiles, openedPictures, sent } = (window as unknown as Fixture).clawtrateFixture;
    return {
      saved: savedFiles,
      opened: openedPictures,
      reads: sent.filter((command) => command.type.endsWith("Picture")).length,
    };
  });

/** A digest of an image's pixels, from `source`: the clipboard's image, or a picture's base64. */
const pixelsOf = (page: Page, source: "clipboard" | string) =>
  page.evaluate(async (source) => {
    const blob =
      source === "clipboard"
        ? await (await navigator.clipboard.read())[0]!.getType("image/png")
        : new Blob([Uint8Array.from(atob(source), (char) => char.charCodeAt(0))]);
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let sum = 0;
    for (let at = 0; at < data.length; at++) sum = (sum * 31 + data[at]!) % 1_000_000_007;
    return { width: bitmap.width, height: bitmap.height, sum };
  }, source);

test.describe("a picture's menu", () => {
  test.use({ ...contextFor(WIDE), permissions: ["clipboard-read", "clipboard-write"] });

  test("#1385: right-click, Shift+F10, the Menu key and More open the menu on the picture, its items in order", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    const mine = picture(page, MINE);
    await mine.click({ button: "right" });
    await expect(items(page, MINE)).toHaveText(ALL);
    // The app's own menu, at the pointer.
    await expect(menu(page, MINE)).toHaveClass(/\bmenu\b/);
    expect((await menu(page, MINE).boundingBox())!.width).toBe(232);
    await expect(items(page, MINE).first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu(page, MINE)).toHaveCount(0);
    await expect(mine).toBeFocused();
    for (const key of ["Shift+F10", "ContextMenu"]) {
      await page.keyboard.press(key);
      await expect(items(page, MINE)).toHaveText(ALL);
      await page.keyboard.press("Escape");
      await expect(mine).toBeFocused();
    }
    // More shows on keyboard focus, and on hover, and opens the same menu.
    const more = page.locator(".sent-picture").getByRole("button", { name: "More" });
    await expect(more).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(more).toHaveCSS("opacity", "0");
    await mine.hover();
    await expect(more).toHaveCSS("opacity", "1");
    await more.click();
    await expect(items(page, MINE)).toHaveText(ALL);
    // A bot's picture has the same menu.
    await page.keyboard.press("Escape");
    await expect(mine).toBeFocused();
  });

  test("#1385: in the view the menu opens by right-click, Shift+F10, the Menu key and More, without Open, and Escape closes the menu alone", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await picture(page, MINE).click();
    const view = viewer(page, MINE);
    const close = view.getByRole("button", { name: "Close", exact: true });
    await expect(close).toBeFocused();
    await view.getByRole("img", { name: MINE }).click({ button: "right" });
    await expect(items(page, MINE)).toHaveText(ALL.slice(1));
    // Over the view.
    await expect(items(page, MINE).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page, MINE)).toHaveCount(0);
    await expect(view).toBeVisible();
    await expect(close).toBeFocused();
    for (const key of ["Shift+F10", "ContextMenu"]) {
      await page.keyboard.press(key);
      await expect(items(page, MINE)).toHaveText(ALL.slice(1));
      await page.keyboard.press("Escape");
      await expect(close).toBeFocused();
    }
    await view.getByRole("button", { name: "More" }).click();
    await expect(items(page, MINE)).toHaveText(ALL.slice(1));
    // Tab leaves the menu for Close.
    await page.keyboard.press("Tab");
    await expect(menu(page, MINE)).toHaveCount(0);
    await expect(close).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(picture(page, MINE)).toBeFocused();
  });

  test("#1572: in the view Tab and Shift+Tab reach More, its focus shows, Enter and Space open the menu, and focus goes back to More", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await picture(page, MINE).focus();
    await page.keyboard.press("Enter");
    const view = viewer(page, MINE);
    const close = view.getByRole("button", { name: "Close", exact: true });
    const more = view.getByRole("button", { name: "More" });
    await expect(close).toBeFocused();
    // More is the stop before Close: Shift+Tab from Close, with the app's focus ring.
    await page.keyboard.press("Shift+Tab");
    await expect(more).toBeFocused();
    expect(await more.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
    await expect(more).toHaveCSS("outline-style", "solid");
    await expect(more).toHaveCSS("outline-width", "2px");
    for (const key of ["Enter", "Space"]) {
      await page.keyboard.press(key);
      await expect(items(page, MINE)).toHaveText(ALL.slice(1));
      await expect(items(page, MINE).first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu(page, MINE)).toHaveCount(0);
      await expect(view).toBeVisible();
      await expect(more).toBeFocused();
    }
    // Shift+F10 and the Menu key on More give focus back to More too.
    for (const key of ["Shift+F10", "ContextMenu"]) {
      await page.keyboard.press(key);
      await expect(items(page, MINE)).toHaveText(ALL.slice(1));
      await page.keyboard.press("Escape");
      await expect(more).toBeFocused();
    }
    // An item chosen by its keys does its work, and focus is on More again.
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect(item(page, MINE, "Save image…")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await host(page)).saved.length).toBe(1);
    await expect(menu(page, MINE)).toHaveCount(0);
    await expect(more).toBeFocused();
    // Tab from the menu still goes to Close, and round the view: Fit, Actual size, More, Close.
    await page.keyboard.press("Space");
    await expect(items(page, MINE).first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu(page, MINE)).toHaveCount(0);
    await expect(close).toBeFocused();
    for (const stop of [
      view.getByRole("button", { name: "Fit" }),
      view.getByRole("button", { name: "Actual size" }),
      more,
      close,
    ]) {
      await page.keyboard.press("Tab");
      await expect(stop).toBeFocused();
    }
    // A click on More opens it, and Escape gives focus to More, where the click put it.
    await more.click();
    await expect(items(page, MINE)).toHaveText(ALL.slice(1));
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    // Escape on More closes the view, and focus goes back to the picture.
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(picture(page, MINE)).toBeFocused();
  });

  test("#1572: Shift+F10 or the Menu key inside the menu opened from More changes nothing there, and focus still goes back to More", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    // Each context menu event the page sees, true where it left the browser's own menu to open.
    await page.evaluate(() => {
      const seen: boolean[] = [];
      (window as unknown as { browserMenus: boolean[] }).browserMenus = seen;
      window.addEventListener("contextmenu", (event) => seen.push(!event.defaultPrevented));
    });
    const browserMenus = () =>
      page.evaluate(() => (window as unknown as { browserMenus: boolean[] }).browserMenus);
    await picture(page, MINE).focus();
    await page.keyboard.press("Enter");
    const view = viewer(page, MINE);
    const more = view.getByRole("button", { name: "More" });
    await expect(view.getByRole("button", { name: "Fit" })).toBeVisible();
    // Tab to More, past Fit and Actual size.
    for (let press = 0; press < 3; press++) await page.keyboard.press("Tab");
    await expect(more).toBeFocused();
    let saved = 0;
    for (const key of ["Shift+F10", "ContextMenu"]) {
      for (const end of ["Escape", "Save image…"]) {
        await page.keyboard.press("Enter");
        await page.keyboard.press("ArrowDown");
        await expect(item(page, MINE, "Save image…")).toBeFocused();
        // Asked again inside it: the same menu, its item still focused, no browser menu.
        await page.keyboard.press(key);
        await expect(menu(page, MINE)).toHaveCount(1);
        await expect(items(page, MINE)).toHaveText(ALL.slice(1));
        await expect(item(page, MINE, "Save image…")).toBeFocused();
        expect(await browserMenus()).not.toContain(true);
        await page.keyboard.press(end === "Escape" ? "Escape" : "Enter");
        if (end !== "Escape")
          await expect.poll(async () => (await host(page)).saved.length).toBe(++saved);
        await expect(menu(page, MINE)).toHaveCount(0);
        await expect(more).toBeFocused();
      }
    }
  });

  test("#1385: the menu's keys are the app's menus' keys, and Open opens the view", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await picture(page, MINE).focus();
    await page.keyboard.press("Shift+F10");
    const each = items(page, MINE);
    await expect(each.nth(0)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(each.nth(1)).toBeFocused();
    await page.keyboard.press("End");
    await expect(each.nth(3)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(each.nth(0)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(each.nth(3)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(each.nth(0)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu(page, MINE)).toHaveCount(0);
    await expect(viewer(page, MINE)).toBeVisible();
    // A click outside closes it, and the picture keeps its place.
    await page.keyboard.press("Escape");
    await picture(page, MINE).click({ button: "right" });
    await page.mouse.click(5, 5);
    await expect(menu(page, MINE)).toHaveCount(0);
  });

  test("F-305: Copy image puts the picture itself on the clipboard as an image and says so", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Copy image").click();
    await expect(page.getByRole("status").filter({ hasText: "Copied the image" })).toHaveCount(1);
    await expect(picture(page, MINE)).toBeFocused();
    const own = await drawnBytes(page, MINE);
    expect(await pixelsOf(page, "clipboard")).toEqual(await pixelsOf(page, own));
    // In the view, too: a bot's picture.
    await open(page, "pictures");
    await drawn(page, BOTS);
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    await picture(page, BOTS).click();
    await viewer(page, BOTS).getByRole("img", { name: BOTS }).click({ button: "right" });
    await item(page, BOTS, "Copy image").click();
    await expect(
      viewer(page, BOTS).getByRole("status").filter({ hasText: "Copied the image" }),
    ).toHaveCount(1);
    const bots = await drawnBytes(page, BOTS);
    expect(await pixelsOf(page, "clipboard")).toEqual(await pixelsOf(page, bots));
  });

  test("F-306: Save image… hands the host the picture's own bytes under its own name, a bot's picture too, with the extension of its type", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Save image…").click();
    await expect.poll(async () => (await host(page)).saved.length).toBe(1);
    expect((await host(page)).saved).toEqual([
      { name: "calendar.png", data: await drawnBytes(page, MINE) },
    ]);
    await expect(page.getByRole("status").filter({ hasText: "Saved calendar.png" })).toHaveCount(1);
    await open(page, "pictures");
    await drawn(page, BOTS);
    await picture(page, BOTS).click();
    await viewer(page, BOTS).getByRole("button", { name: "More" }).click();
    await item(page, BOTS, "Save image…").click();
    await expect.poll(async () => (await host(page)).saved.length).toBe(1);
    expect((await host(page)).saved).toEqual([
      { name: "image-1.png", data: await drawnBytes(page, BOTS) },
    ]);
  });

  test("#7131: a picture over 5 MB, drawn from a smaller copy, is saved by its file's id under its own name; offline the menu offers the smaller preview", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=pictures-big&${OTTO_DISK}&panel=closed&pictures=desktop&handed=desktop`,
    );
    const HIKE = "Your picture: hike.png";
    // Copy and Open give less than was sent, and say so (#7159).
    const BIG = ["Open", "Copy smaller image", "Save image…", "Open in default appSmaller preview"];
    for (const name of [HIKE, BOTS]) {
      await drawn(page, name);
      await picture(page, name).click({ button: "right" });
      await expect(items(page, name)).toHaveText(BIG);
      await item(page, name, "Save image…").click();
      await expect(menu(page, name)).toHaveCount(0);
    }
    // By an id alone: no bytes went through the page.
    await expect
      .poll(async () => (await host(page)).saved)
      .toMatchObject([
        { name: "hike.png", data: "", fileId: expect.any(String) },
        { name: "banner.png", data: "", fileId: expect.any(String) },
      ]);
    await page.evaluate(() => {
      type State = { connection: { status: string } };
      (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: State) => State): void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, status: "reconnecting" },
      }));
    });
    await picture(page, HIKE).click({ button: "right" });
    const offline = BIG.map((each) => (each === "Save image…" ? "Save smaller preview…" : each));
    await expect(items(page, HIKE)).toHaveText(offline);
    await item(page, HIKE, "Save smaller preview…").click();
    await expect.poll(async () => (await host(page)).saved.length).toBe(3);
    expect((await host(page)).saved[2]).toEqual({
      name: "hike.webp",
      data: await drawnBytes(page, HIKE),
    });
  });

  test("#7508: opening a picture shows where the copy was saved and offers to reveal it", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Open in default app").click();
    const saved = page.getByTestId("picture-saved");
    await expect(saved.getByText("Saved in Downloads", { exact: true })).toBeVisible();
    const show = page.getByRole("button", { name: "Show in Finder" });
    await expect(show).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(saved).toHaveCount(0);
  });

  test("#9364: where a copy was saved waits for a menu that was opened meanwhile", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await page.evaluate(() => {
      const draw = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        (window as unknown as { letGo: () => void }).letGo = () => draw.apply(this, args);
      };
    });
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Open in default app").click();
    await picture(page, MINE).click({ button: "right" });
    await page.evaluate(() => (window as unknown as { letGo: () => void }).letGo());
    await expect(page.getByText("Saved in Downloads", { exact: true })).not.toHaveCount(0);
    await expect(page.getByTestId("picture-saved")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("picture-saved")).toBeVisible();

    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Open").click();
    await expect(viewer(page, MINE)).toBeVisible();
  });

  test("#8088: Show in Finder stays inside the enlarged picture and returns focus to More", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await picture(page, MINE).click();
    const dialog = viewer(page, MINE);
    const more = dialog.getByRole("button", { name: "More" });
    await more.click();
    await item(page, MINE, "Open in default app").click();
    await expect(page.getByTestId("picture-saved")).toBeVisible();
    const show = dialog.getByRole("button", { name: "Show in Finder" });
    await expect(show).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("picture-saved")).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test("#1385: Open in default app hands the host a PNG the page drew of the picture on screen, never the file as it came; the web host has no such item and saves as a download", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Open in default app").click();
    await expect.poll(async () => (await host(page)).opened.length).toBe(1);
    const [opened] = (await host(page)).opened;
    const original = await drawnBytes(page, MINE);
    expect(opened!.name).toBe("calendar.png");
    expect(opened!.data).not.toBe(original);
    const bytes = Buffer.from(opened!.data, "base64");
    // A whole PNG: its signature first and its IEND chunk last.
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(bytes.subarray(-12).toString("hex")).toBe("0000000049454e44ae426082");
    expect(await pixelsOf(page, opened!.data)).toEqual(await pixelsOf(page, original));
    await expect(menu(page, MINE)).toHaveCount(0);
    await expect(picture(page, MINE)).toBeFocused();

    await open(page, "pictures-sent", "dark", false);
    await drawn(page, MINE);
    await picture(page, MINE).click({ button: "right" });
    await expect(items(page, MINE)).toHaveText(ALL.slice(0, 3));
    const download = page.waitForEvent("download");
    await item(page, MINE, "Save image…").click();
    expect((await download).suggestedFilename()).toBe("calendar.png");
  });

  test("#1412: a large photo opens in the default app, drawn as large as the host takes", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    // A photo's own detail: 2400 by 1600 pixels that no PNG makes small.
    const whole = await page
      .getByRole("img", { name: MINE })
      .first()
      .evaluate(async (img: HTMLImageElement) => {
        const canvas = document.createElement("canvas");
        canvas.width = 2400;
        canvas.height = 1600;
        const context = canvas.getContext("2d")!;
        const pixels = context.createImageData(canvas.width, canvas.height);
        const words = new Uint32Array(pixels.data.buffer);
        let seed = 1;
        for (let at = 0; at < words.length; at++) {
          seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
          words[at] = (seed >>> 8) | 0xff000000;
        }
        context.putImageData(pixels, 0, 0);
        const png = await new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!)));
        const read = new FileReader();
        const address = new Promise<string>((done) => {
          read.onload = () => done(read.result as string);
        });
        read.readAsDataURL(png);
        img.src = await address;
        await img.decode();
        return png.size;
      });
    expect(whole).toBeGreaterThan(5_242_880);
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Open in default app").click();
    await expect.poll(async () => (await host(page)).opened.length, { timeout: 15_000 }).toBe(1);
    const [opened] = (await host(page)).opened;
    const bytes = Buffer.from(opened!.data, "base64");
    expect(bytes.length).toBeLessThanOrEqual(5_242_880);
    // Its header's width and height: the photo's shape, and no smaller than it has to be.
    const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    expect(width).toBeLessThan(2400);
    expect(width).toBeGreaterThan(1000);
    expect(Math.abs(width / height - 1.5)).toBeLessThan(0.01);
    await expect(failure(page)).toHaveCount(0);
  });

  test("#1412: what an item couldn't do shows on screen until the next press, in the conversation and in the view", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await breakDrawing(page);
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Open in default app").click();
    await expect(failure(page)).toBeVisible();
    await expect(failure(page)).toHaveText(NOT_DRAWN);
    await page.keyboard.press("Shift");
    await expect(failure(page)).toHaveCount(0);
    await picture(page, MINE).click();
    const more = viewer(page, MINE).getByRole("button", { name: "More" });
    await more.click();
    await item(page, MINE, "Open in default app").click();
    await expect(failure(page)).toBeVisible();
    // Over the view, not behind it.
    const box = (await failure(page).boundingBox())!;
    expect(
      await page.evaluate(
        ([x, y]) =>
          document.elementFromPoint(x!, y!)?.closest('[data-testid="picture-failed"]') !== null,
        [box.x + box.width / 2, box.y + box.height / 2],
      ),
    ).toBe(true);
    await more.click();
    await expect(failure(page)).toHaveCount(0);
    await expect(menu(page, MINE)).toBeVisible();
    // Escape closes what it says first, then the view.
    await item(page, MINE, "Open in default app").click();
    await expect(failure(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(failure(page)).toHaveCount(0);
    await expect(viewer(page, MINE)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer(page, MINE)).toHaveCount(0);
  });

  test("#1412: what an item couldn't do stays on screen while the person types", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await breakDrawing(page);
    await picture(page, MINE).click({ button: "right" });
    await item(page, MINE, "Open in default app").click();
    await expect(failure(page)).toBeVisible();
    // Focus without a press, as when it is in the field already as the answer comes.
    const field = page.getByTestId("composer-input");
    await field.focus();
    await page.keyboard.type("Bins on Friday");
    await expect(field).toHaveValue("Bins on Friday");
    await expect(failure(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(failure(page)).toHaveCount(0);
    await expect(field).toHaveValue("Bins on Friday");
  });

  test("#1385: a picture that can't be drawn into a PNG says it couldn't open it, and nothing escapes the menu", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    for (const broken of ["no context", "drawing throws"] as const) {
      await page.evaluate((broken) => {
        HTMLCanvasElement.prototype.getContext = function () {
          if (broken === "no context") return null;
          return {
            drawImage: () => {
              throw new Error("drawing failed");
            },
          } as unknown as CanvasRenderingContext2D;
        } as typeof HTMLCanvasElement.prototype.getContext;
      }, broken);
      await picture(page, MINE).click({ button: "right" });
      await item(page, MINE, "Open in default app").click();
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: "Couldn't open calendar.png. The picture couldn't be drawn." }),
      ).toHaveCount(1);
      await expect(picture(page, MINE)).toBeFocused();
    }
    expect((await host(page)).opened).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("#1385: nothing is read again: every item works from the picture already drawn", async ({
    page,
  }) => {
    const requests: string[] = [];
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    page.on("request", (request) => requests.push(request.url()));
    const before = (await host(page)).reads;
    for (const label of ["Copy image", "Save image…", "Open in default app", "Open"]) {
      await picture(page, MINE).click({ button: "right" });
      await item(page, MINE, label).click();
    }
    await expect(viewer(page, MINE)).toBeVisible();
    await expect.poll(async () => (await host(page)).opened.length).toBe(1);
    expect((await host(page)).reads).toBe(before);
    expect(requests.filter((url) => !url.startsWith("data:"))).toEqual([]);
  });

  test("#1385: More and the menu come once the picture has loaded, not before", async ({
    page,
  }) => {
    // The page's pictures are held back from loading until the test lets them go.
    await page.addInitScript(() => {
      const held: Array<[HTMLImageElement, string]> = [];
      const scope = window as unknown as { holding: boolean; letGo: () => void };
      scope.holding = true;
      const source = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
      const setAttribute = Element.prototype.setAttribute;
      const hold = (image: HTMLImageElement, value: string) => {
        if (!scope.holding || !value.startsWith("data:")) return false;
        held.push([image, value]);
        return true;
      };
      Object.defineProperty(HTMLImageElement.prototype, "src", {
        ...source,
        set(value: string) {
          if (!hold(this, String(value))) source.set!.call(this, value);
        },
      });
      Element.prototype.setAttribute = function (name: string, value: string) {
        if (!(this instanceof HTMLImageElement && name === "src" && hold(this, String(value))))
          setAttribute.call(this, name, value);
      };
      scope.letGo = () => {
        scope.holding = false;
        for (const [image, value] of held.splice(0)) source.set!.call(image, value);
      };
    });
    await open(page, "pictures-sent");
    const shown = page.locator(".sent-picture");
    await expect(picture(page, MINE)).toBeVisible();
    await expect(shown.getByRole("button", { name: "More" })).toHaveCount(0);
    await picture(page, MINE).click({ button: "right" });
    await picture(page, MINE).focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu")).toHaveCount(0);

    await page.evaluate(() => (window as unknown as { letGo: () => void }).letGo());
    await drawn(page, MINE);
    await expect(shown.getByRole("button", { name: "More" })).toHaveCount(1);
    await picture(page, MINE).click({ button: "right" });
    await expect(items(page, MINE)).toHaveText(ALL);
  });

  test("#1385: a picture that failed to load, or that is no longer kept, has no menu", async ({
    page,
  }) => {
    await open(page, "pictures-failed");
    const failed = page.getByTestId("picture");
    await expect(failed).toHaveAttribute("data-state", "failed");
    await expect(failed.getByRole("button", { name: "More" })).toHaveCount(0);
    await failed.click({ button: "right" });
    await expect(page.getByRole("menu")).toHaveCount(0);

    await open(page, "pictures-sent-back");
    await drawn(page, MINE);
    for (const state of ["gone", "failed"]) {
      const shown = page.locator(`[data-testid="sent-picture"][data-state="${state}"]`);
      await expect(shown).toHaveCount(1);
      await expect(shown.getByRole("button", { name: "More" })).toHaveCount(0);
      await shown.click({ button: "right" });
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
  });
});

test.describe("a picture's menu on a phone", () => {
  test.use(contextFor(PHONE));

  test("#1385: More is always shown on touch and opens the menu inside the window", async ({
    page,
  }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    const more = page.locator(".sent-picture").getByRole("button", { name: "More" });
    await expect(more).toHaveCSS("opacity", "1");
    await more.tap();
    await expect(items(page, MINE)).toHaveText(ALL);
    const box = (await menu(page, MINE).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(390 - 8);
    await item(page, MINE, "Open in default app").tap();
    await expect.poll(async () => (await host(page)).opened.length).toBe(1);
  });

  test("#1412: a tap on what an item couldn't do closes that alone", async ({ page }) => {
    await open(page, "pictures-sent");
    await drawn(page, MINE);
    await breakDrawing(page);
    // Over the picture, then over the large view beside it.
    await page.locator(".sent-picture").getByRole("button", { name: "More" }).tap();
    await item(page, MINE, "Open in default app").tap();
    await failure(page).tap();
    await expect(failure(page)).toHaveCount(0);
    await expect(viewer(page, MINE)).toHaveCount(0);
    await picture(page, MINE).tap();
    await viewer(page, MINE).getByRole("button", { name: "More" }).tap();
    await item(page, MINE, "Open in default app").tap();
    await failure(page).tap();
    await expect(failure(page)).toHaveCount(0);
    await expect(viewer(page, MINE)).toBeVisible();
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`picture menu failed ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1412: a picture that couldn't be opened says why where its menu was", async ({
      page,
    }) => {
      await open(page, "pictures-sent");
      await drawn(page, MINE);
      await expect(page.locator(".sent-picture-loading")).toHaveCount(0);
      const context = await page.evaluateHandle(() => HTMLCanvasElement.prototype.getContext);
      await breakDrawing(page);
      await page.getByTestId("sent-files").last().scrollIntoViewIfNeeded();
      await page.locator(".sent-picture").getByRole("button", { name: "More" }).click();
      await item(page, MINE, "Open in default app").click();
      await expect(failure(page)).toHaveText(NOT_DRAWN);
      // The check for button fills needs a working canvas for the document rows.
      await page.evaluate((get) => {
        HTMLCanvasElement.prototype.getContext = get;
      }, context);
      const box = (await failure(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width - 8);
      await settle(page);
      await expect(page).toHaveScreenshot(`picture-menu-failed-dark-${size.name}.png`);
    });
  });

  for (const theme of [...THEMES].reverse()) {
    test.describe(`picture menu ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#1385: the menu open on a picture in the conversation", async ({ page }) => {
        await open(page, "pictures-sent", theme);
        await drawn(page, MINE);
        await expect(page.locator(".sent-picture-loading")).toHaveCount(0);
        await page.getByTestId("sent-files").last().scrollIntoViewIfNeeded();
        await page.locator(".sent-picture").getByRole("button", { name: "More" }).click();
        await expect(items(page, MINE)).toHaveText(ALL);
        await settle(page);
        await expect(page).toHaveScreenshot(`picture-menu-${theme}-${size.name}.png`);
      });

      test("#1385: the menu open on the picture in its view", async ({ page }) => {
        await open(page, "pictures-sent", theme);
        await drawn(page, MINE);
        await expect(page.locator(".sent-picture-loading")).toHaveCount(0);
        await picture(page, MINE).click();
        await viewer(page, MINE).getByRole("button", { name: "More" }).click();
        await expect(items(page, MINE)).toHaveText(ALL.slice(1));
        await drawn(page, MINE);
        await settle(page);
        await expect(page).toHaveScreenshot(`picture-menu-viewer-${theme}-${size.name}.png`);
      });
    });
  }
}
