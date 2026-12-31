import { pairedMac } from "./paired-mac.ts";
import { test, type Page } from "@playwright/test";
import type { BridgeCommand } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, picture, SIZES } from "./fixture.ts";
import { OPEN, onEngine, type Fixture } from "./link-chips-helpers.ts";

// A test editor on a made-up desktop. No system capture or desktop APIs.
async function computer(page: Page, host = "") {
  await openFixture(page, OPEN + "&panel=open" + host);
  await onEngine(page);
  await expect(page.getByRole("tab", { name: "Computer" })).toHaveCount(0);
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: BridgeCommand): Promise<unknown> };
    };
    const screen = document.createElement("canvas");
    screen.width = 1440;
    screen.height = 900;
    const ctx = screen.getContext("2d")!;
    const backdrop = ctx.createLinearGradient(0, 0, 1440, 900);
    backdrop.addColorStop(0, "#173d59");
    backdrop.addColorStop(0.55, "#2c6e80");
    backdrop.addColorStop(1, "#171f3d");
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, 1440, 900);
    ctx.fillStyle = "#122739";
    ctx.fillRect(0, 0, 1440, 35);
    ctx.font = "bold 18px sans-serif";
    ctx.fillStyle = "white";
    ctx.fillText(
      "TextEdit      File      Edit      Format      View      Window      Help",
      32,
      24,
    );
    ctx.shadowColor = "#00162180";
    ctx.shadowBlur = 50;
    ctx.beginPath();
    ctx.roundRect(229, 130, 982, 631, 16);
    ctx.fillStyle = "#212325";
    ctx.fill();
    ctx.shadowBlur = 0;
    for (const [index, color] of ["#ff6059", "#febc2e", "#28c840"].entries()) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(255 + index * 23, 156, 7, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.fillStyle = "#e5e6ea";
    ctx.fillText("Note.txt", 680, 163);
    ctx.fillStyle = "#414345";
    ctx.fillRect(229, 182, 982, 1);
    ctx.fillStyle = "white";
    ctx.font = "25px sans-serif";
    ctx.fillText("The garden opens at nine.", 260, 236);
    ctx.fillStyle = "#62aeff";
    ctx.fillRect(262 + ctx.measureText("The garden opens at nine.").width, 211, 2, 30);
    const jpeg = screen.toDataURL("image/jpeg").split(",")[1];
    const invoke = fixture.invoke.bind(fixture);
    let control = false;
    let taken = false;
    let number = 0;
    fixture.invoke = async (command) => {
      if (command.type === "viewMac") {
        const occupied = document.body.hasAttribute("data-other-view");
        if (control && occupied) {
          control = false;
          taken = true;
        }
        const frameId = String(++number);
        document.body.dataset.macFrame = frameId;
        return {
          status: "frame",
          working: true,
          control: control || occupied,
          jpeg,
          occupied,
          taken,
          ...(control &&
            command.full &&
            command.view &&
            !occupied && { frameId, validForMs: 1200 }),
        };
      }
      if (command.type === "inputMac") {
        fixture.sent.push(command);
        return document.body.hasAttribute("data-own-window") ? "own-window" : true;
      }
      if (command.type === "controlMac") {
        fixture.sent.push(command);
        if (command.take) {
          document.body.removeAttribute("data-other-view");
          taken = false;
        }
        control = command.take;
        return control;
      }
      return invoke(command);
    };
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
      bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, canUseMac: true } : bot)),
    }));
  });
  await page.getByRole("tab", { name: "Computer" }).click();
}

const inputs = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
    return fixture.sent
      .filter((command) => command.type === "inputMac")
      .map((command) => command.input);
  });

const changes = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    return clawtrateFixture.sent
      .filter((command) => command.type === "controlMac")
      .map((command) => command.take);
  });

// Let the fixture act on the command now, but deliver its answer out of order.
async function delayReply(page: Page, type: "viewMac" | "controlMac" | "inputMac") {
  const reply = await page.evaluateHandle((type) => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
    };
    const invoke = fixture.invoke.bind(fixture);
    const ready = Promise.withResolvers<void>();
    const deliver = Promise.withResolvers<boolean>();
    fixture.invoke = async (command) => {
      if (command.type !== type) return invoke(command);
      fixture.invoke = invoke;
      const answer = await invoke(command);
      ready.resolve();
      if (await deliver.promise) throw new Error("No reply");
      return answer;
    };
    return { ready: ready.promise, send: deliver.resolve };
  }, type);
  return {
    ready: () => reply.evaluate((r) => r.ready),
    send: () => reply.evaluate((r) => r.send(false)),
    lose: () => reply.evaluate((r) => r.send(true)),
  };
}

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone)) {
  test.describe(`The Mac view at ${size.name}`, () => {
    test.use(contextFor(size));
    test("#3753: a virtual screen stays view only and drops a late frame when the machine changes", async ({
      page,
    }) => {
      await computer(page);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        fixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            computer: "Garden",
            virtualScreen: true,
            scopes: ["read", "operate", "manage"],
          },
        }));
      });
      const open = page.getByRole("button", { name: "Open Garden, Live" });
      await expect(open.getByRole("img", { name: "Desktop of Garden" })).toBeVisible();
      await picture(page, `virtual-screen-dark-${size.name}.png`);
      await open.click();
      const panel = page.getByRole("dialog", { name: "Garden", exact: true });
      await expect(panel.getByRole("img")).toBeVisible();
      await expect(panel.getByRole("button")).toHaveCount(1);
      await picture(panel, `virtual-screen-view-dark-${size.name}.png`);
      await panel.getByRole("img").click();
      await page.keyboard.press("a");
      expect(await inputs(page)).toEqual([]);
      expect(await changes(page)).toEqual([]);
      const late = await delayReply(page, "viewMac");
      await late.ready();
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        fixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            gatewayId: "second",
            computer: "Studio",
            scopes: ["read"],
          },
        }));
      });
      await late.send();
      await expect(panel).toHaveCount(0);
      await expect(page.getByRole("tab", { name: "Computer" })).toHaveCount(0);
      await expect(page.getByRole("img", { name: "Desktop of Garden" })).toHaveCount(0);
    });
    test("#3348: a late picture cannot cancel taking control back", async ({ page }) => {
      await computer(page);
      await pairedMac(page);
      const open = page.getByRole("button", { name: "Open Studio Mac, Working" });
      await open.click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const take = panel.getByRole("button", { name: "Take control" });
      const image = panel.getByRole("img");
      await take.click();
      await expect(image).toBeFocused();
      await page.keyboard.press("a");
      await page.evaluate(() => document.body.setAttribute("data-other-view", ""));
      await expect(panel.getByRole("alert")).toHaveText("Another device took control.");
      const old = await delayReply(page, "viewMac");
      await old.ready();
      const claim = await delayReply(page, "controlMac");
      await take.click();
      await claim.ready();
      await old.send();
      await expect(take).toBeDisabled();
      await claim.send();
      await expect(image).toBeFocused();
      await expect(panel.getByRole("alert")).toHaveCount(0);
      await page.keyboard.press("b");
      await panel.getByRole("button", { name: "Back" }).click();
      await expect(panel).not.toBeVisible();
      expect.soft(await inputs(page)).toEqual([
        { action: "type", text: "a" },
        { action: "type", text: "b" },
      ]);
      await expect.poll(() => changes(page)).toEqual([true, true, false]);
      await expect(open).toBeFocused();
    });
    test("#3348: closing a pending claim cancels it and a later transfer still wins", async ({
      page,
    }) => {
      await computer(page);
      await pairedMac(page);
      const open = page.getByRole("button", { name: "Open Studio Mac, Working" });
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const take = panel.getByRole("button", { name: "Take control" });
      const back = panel.getByRole("button", { name: "Back" });
      await open.click();
      const first = await delayReply(page, "controlMac");
      await take.click();
      await first.ready();
      await back.click();
      await expect.poll(() => changes(page)).toEqual([true, false]);
      await open.click();
      const second = await delayReply(page, "controlMac");
      await take.click();
      await second.ready();
      await first.send();
      await expect(take).toBeDisabled();
      await page.evaluate(() => document.body.setAttribute("data-other-view", ""));
      await second.send();
      await expect(panel.getByRole("alert")).toHaveText("Another device took control.");
      await expect(take).toHaveAttribute("aria-pressed", "false");
      await back.click();
      await expect(panel).not.toBeVisible();
      expect(await changes(page)).toEqual([true, false, true]);
    });
    test("#7267: reopening before the last close event still lets the person take control", async ({
      page,
    }) => {
      await computer(page, "&motion=reduce");
      await pairedMac(page);
      const open = page.getByRole("button", { name: "Open Studio Mac, Working" });
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const take = panel.getByRole("button", { name: "Take control" });
      const back = panel.getByRole("button", { name: "Back" });
      await open.click();
      const first = await delayReply(page, "controlMac");
      await take.click();
      await first.ready();
      // The row can be pressed again before the browser delivers the previous close event.
      await back.evaluate(async (button) => {
        const dialog = button.closest("dialog")!;
        const closed = new Promise<void>((done) =>
          dialog.addEventListener("close", () => done(), { once: true }),
        );
        if (!(button instanceof HTMLButtonElement)) throw new Error("No Back button");
        button.click();
        document.querySelector<HTMLButtonElement>(".mac-row")!.click();
        await closed;
      });
      await expect.poll(() => changes(page)).toEqual([true, false]);
      await expect(take).toBeEnabled();
      await take.click();
      await first.send();
      await expect(panel.getByRole("img")).toBeFocused();
      await back.click();
      await expect(panel).not.toBeVisible();
      await expect.poll(() => changes(page)).toEqual([true, false, true, false]);
    });
    test("#3348: hiding the paired view or leaving its task releases control", async ({ page }) => {
      await computer(page);
      await pairedMac(page);
      await page.getByRole("button", { name: "Open Studio Mac, Working" }).click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const take = panel.getByRole("button", { name: "Take control" });
      const hidden = (value: boolean) =>
        page.evaluate((hide) => {
          Object.defineProperty(document, "hidden", { configurable: true, value: hide });
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);
      await take.click();
      await expect(panel.getByRole("img")).toBeFocused();
      await hidden(true);
      await expect.poll(() => changes(page)).toEqual([true, false]);
      await expect(panel.getByRole("img")).toHaveCount(0);
      await hidden(false);
      await expect(panel.getByRole("button", { name: "Watching" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const pending = await delayReply(page, "controlMac");
      await take.click();
      await pending.ready();
      await hidden(true);
      await expect.poll(() => changes(page)).toEqual([true, false, true, false]);
      await hidden(false);
      await pending.send();
      await expect(take).toBeEnabled();
      await expect(take).toHaveAttribute("aria-pressed", "false");
      await take.click();
      await expect(panel.getByRole("img")).toBeFocused();
      await pairedMac(page, "older");
      await expect.poll(() => changes(page)).toEqual([true, false, true, false, true, false]);
      // After control, only the person closes the empty view. Keep typing out of the chat.
      await expect(panel.getByRole("status")).toHaveText("Unavailable");
      await expect(panel.getByRole("img")).toHaveCount(0);
      await expect(take).toBeDisabled();
      await expect(panel.getByRole("button", { name: "Watching" })).toBeDisabled();
      await expect(panel.locator(".mac-display")).toBeFocused();
      for (const key of ["b", "Space", "c", "Enter"]) await page.keyboard.press(key);
      await expect(panel).toBeVisible();
      expect(await inputs(page)).toEqual([]);
      expect(await changes(page)).toEqual([true, false, true, false, true, false]);
      await page.keyboard.press("Escape");
      await expect(panel).not.toBeVisible();
      await expect(page.getByTestId("composer-input")).toHaveValue("");
    });
    test("#312: Windows sends F10 only to a controlled Mac picture with focus and keeps Alt for Menu", async ({
      page,
    }) => {
      await computer(page, "&host=windows");
      await pairedMac(page);
      const menus = () =>
        page.evaluate(() => (window as unknown as { windowMenus: unknown[] }).windowMenus.length);
      await page.getByRole("button", { name: "Open Studio Mac, Working" }).click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      await panel.getByRole("button", { name: "Take control" }).click();
      const image = panel.getByRole("img", { name: "Mac desktop" });
      await expect(image).toBeFocused();
      await page.keyboard.press("F10");
      await expect.poll(() => inputs(page)).toEqual([{ action: "key", keys: "f10" }]);
      expect(await menus()).toBe(0);
      await page.keyboard.press("Alt");
      await expect.poll(menus).toBe(1);
      await panel.getByRole("button", { name: "Watching" }).focus();
      await page.keyboard.press("F10");
      await expect.poll(menus).toBe(2);
      await image.focus();
      await page.keyboard.press("Escape");
      await expect(panel).not.toBeVisible();
      await page.keyboard.press("F10");
      await expect.poll(menus).toBe(3);
      expect(await inputs(page)).toEqual([{ action: "key", keys: "f10" }]);
    });

    test("#5622: only arrows and deletion keys held on the focused Mac repeat until release", async ({
      page,
    }) => {
      await computer(page);
      await pairedMac(page);
      await page.getByRole("button", { name: "Open Studio Mac, Working" }).click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const image = panel.getByRole("img");
      const { keyboard } = page;
      await keyboard.down("ArrowLeft");
      await panel.getByRole("button", { name: "Take control" }).click();
      await expect(image).toBeFocused();
      await keyboard.down("ArrowLeft");
      await keyboard.up("ArrowLeft");
      expect(await inputs(page)).toEqual([]);

      const hold = async (key: string) => {
        await keyboard.down(key);
        await keyboard.down(key);
        await keyboard.up(key);
      };
      await hold("Enter");
      await hold("Space");
      await keyboard.down("Meta");
      await hold("s");
      await hold("Backspace");
      await keyboard.up("Meta");
      expect(await inputs(page)).toEqual([
        { action: "key", keys: "enter" },
        { action: "type", text: " " },
        { action: "key", keys: "cmd+s" },
        { action: "key", keys: "cmd+backspace" },
      ]);

      for (const key of [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Backspace",
        "Delete",
      ]) {
        const before = (await inputs(page)).length;
        await hold(key);
        const input = { action: "key", keys: key.replace(/^Arrow/, "").toLowerCase() };
        expect((await inputs(page)).slice(before)).toEqual([input, input]);
        await image.dispatchEvent("keydown", { key, code: key, repeat: true });
        expect(await inputs(page)).toHaveLength(before + 2);
      }

      await keyboard.down("Delete");
      const sent = await inputs(page);
      await keyboard.down("Control");
      await keyboard.down("Delete");
      await keyboard.up("Control");
      expect(await inputs(page)).toEqual(sent);
      await panel.getByRole("button", { name: "Watching" }).focus();
      await image.focus();
      await keyboard.down("Delete");
      await keyboard.up("Delete");
      expect(await inputs(page)).toEqual(sent);
    });

    test("#3348: paired input stays on the picture and ends with the open view", async ({
      page,
    }) => {
      await computer(page);
      await pairedMac(page);
      const open = page.getByRole("button", { name: "Open Studio Mac, Working" });
      await open.click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const take = panel.getByRole("button", { name: "Take control" });
      const watch = panel.getByRole("button", { name: "Watching" });
      const pictureArea = panel.getByRole("img", { name: "Mac desktop" });
      await pictureArea.click();
      expect(await inputs(page)).toEqual([]);
      await take.click();
      await expect(pictureArea).toBeFocused();
      await picture(panel, `mac-paired-held-dark-${size.name}.png`);
      const box = (await pictureArea.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      if (box.width / box.height > 1.62) await page.mouse.click(box.x + 1, y);
      if (box.width / box.height < 1.58) await page.mouse.click(x, box.y + 1);
      expect(await inputs(page)).toEqual([]);
      await page.mouse.click(x, y);
      await expect
        .poll(() => inputs(page))
        .toMatchObject([{ action: "click", x: expect.closeTo(0.5, 2), y: expect.closeTo(0.5, 2) }]);
      await page.keyboard.press("a");
      await page.keyboard.press("Meta+s");
      await page.mouse.click(x, y, { button: "right" });
      await page.mouse.move(x - 20, y);
      await page.mouse.down();
      await page.mouse.move(x + 20, y);
      await page.mouse.up();
      await page.mouse.wheel(0, 72);
      await expect
        .poll(() => inputs(page))
        .toMatchObject([
          { action: "click" },
          { action: "type", text: "a" },
          { action: "key", keys: "cmd+s" },
          { action: "right_click" },
          { action: "drag" },
          { action: "scroll", direction: "down", amount: 2 },
        ]);
      await watch.click();
      await expect(watch).toHaveAttribute("aria-pressed", "true");
      await pictureArea.click();
      expect(await inputs(page)).toHaveLength(6);
      await take.click();
      await expect(pictureArea).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(open).toBeFocused();
      await open.click();
      await expect(watch).toHaveAttribute("aria-pressed", "true");
      await page.evaluate(() => document.body.setAttribute("data-other-view", ""));
      await expect(
        page.getByRole("button", { name: "Open Studio Mac, Paused", includeHidden: true }),
      ).toHaveCount(1);
      await expect(take).toBeEnabled();
      await expect(watch).toHaveAttribute("aria-pressed", "true");
      await expect(panel.getByRole("img")).not.toHaveAttribute("tabindex", "0");
      await picture(panel, `mac-paired-occupied-dark-${size.name}.png`);
      await take.click();
      await expect(pictureArea).toBeFocused();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.evaluate(() => document.body.setAttribute("data-other-view", ""));
      await expect(panel.getByRole("alert")).toHaveText("Another device took control.");
      await expect(watch).toHaveAttribute("aria-pressed", "true");
      await expect(take).toBeEnabled();
      await picture(panel, `mac-paired-taken-dark-${size.name}.png`);
      await take.press("Enter");
      await expect(pictureArea).toBeFocused();
      await expect(panel.getByRole("alert")).toHaveCount(0);
      await page.mouse.up();
      expect(await inputs(page)).toHaveLength(6);
    });
    test("#8063: the paired view warns about missed keys without replaying them on the next picture", async ({
      page,
    }) => {
      await computer(page);
      await pairedMac(page);
      await page.getByRole("button", { name: "Open Studio Mac, Working" }).click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const image = panel.getByRole("img");
      const alert = panel.getByRole("alert");
      const take = panel.getByRole("button", { name: "Take control" });
      const watch = panel.getByRole("button", { name: "Watching" });
      const warning = "A key may not have reached the Mac. Check what you typed.";
      await take.click();
      await expect(image).toBeFocused();
      const first = await delayReply(page, "inputMac");
      await page.keyboard.press("a");
      await first.ready();
      await page.keyboard.press("b");
      await expect(alert).toHaveText(warning);
      const current = () => page.evaluate(() => document.body.dataset.macFrame);
      const before = await current();
      await first.send();
      await expect.poll(current).not.toBe(before);
      await expect(alert).toHaveText(warning);
      expect(await inputs(page)).toEqual([{ action: "type", text: "a" }]);
      await watch.click();
      await expect(alert).toHaveCount(0);
      await take.click();
      await expect(image).toBeFocused();
      // A key pressed after the displayed frame expires cannot go on a later picture.
      await image.evaluate((element) => {
        const now = performance.now.bind(performance);
        performance.now = () => now() + 2000;
        try {
          element.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true }));
        } finally {
          performance.now = now;
        }
      });
      await expect(alert).toHaveText(warning);
      expect(await inputs(page)).toHaveLength(1);
    });

    test("#8063: a lost key reply warns only the view that sent it", async ({ page }) => {
      await computer(page);
      await pairedMac(page);
      await page.getByRole("button", { name: "Open Studio Mac, Working" }).click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const image = panel.getByRole("img");
      const take = panel.getByRole("button", { name: "Take control" });
      await take.click();
      await expect(image).toBeFocused();
      const lost = await delayReply(page, "inputMac");
      await page.keyboard.press("Backspace");
      await lost.ready();
      await lost.lose();
      await expect(panel.getByRole("alert")).toHaveText(
        "A key may not have reached the Mac. Check what you typed.",
      );
      await panel.getByRole("button", { name: "Watching" }).click();
      await take.click();
      await expect(image).toBeFocused();
      const late = await delayReply(page, "inputMac");
      await page.keyboard.press("d");
      await late.ready();
      await panel.getByRole("button", { name: "Watching" }).click();
      await take.click();
      await expect(image).toBeFocused();
      await late.lose();
      await expect.poll(() => inputs(page)).toHaveLength(2);
      await expect(panel.getByRole("alert")).toHaveCount(0);
    });

    test("#4192: a device controlling the screen is told to use Clawtrate directly, and keeps control", async ({
      page,
    }) => {
      await computer(page);
      await pairedMac(page);
      await page.getByRole("button", { name: "Open Studio Mac, Working" }).click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const image = panel.getByRole("img");
      const take = panel.getByRole("button", { name: "Take control" });
      await take.click();
      await expect(image).toBeFocused();
      const current = () => page.evaluate(() => document.body.dataset.macFrame);
      await page.evaluate(() => document.body.setAttribute("data-own-window", ""));
      const first = await current();
      await image.click();
      const alert = panel.getByRole("alert");
      await expect(alert).toHaveText(
        "Clawtrate can’t be used through the screen. Use it on this device.",
      );
      await expect(take).toHaveAttribute("aria-pressed", "true");
      await expect(image).toBeFocused();
      await picture(panel, `mac-paired-own-window-dark-${size.name}.png`);
      await page.evaluate(() => document.body.removeAttribute("data-own-window"));
      await expect.poll(current).not.toBe(first);
      await image.click();
      await expect(alert).toHaveCount(0);
      await expect(take).toHaveAttribute("aria-pressed", "true");
    });
    test("#3348: two clicks across refreshed frames send two clicks and an expired press sends none", async ({
      page,
    }) => {
      await computer(page);
      await pairedMac(page);
      await page.getByRole("button", { name: "Open Studio Mac, Working" }).click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      const image = panel.getByRole("img");
      await panel.getByRole("button", { name: "Take control" }).click();
      await expect(image).toBeFocused();
      const current = () => page.evaluate(() => document.body.dataset.macFrame);
      const first = await current();
      await image.click();
      await expect.poll(current).not.toBe(first);
      await image.click();
      await expect
        .poll(() => inputs(page))
        .toMatchObject([{ action: "click" }, { action: "click" }]);
      const before = await current();
      await page.mouse.down();
      await page.evaluate(() => {
        const now = performance.now.bind(performance);
        performance.now = () => now() + 2000;
      });
      await expect.poll(current).not.toBe(before);
      await page.mouse.up();
      expect(await inputs(page)).toHaveLength(2);
    });
    test("#3348: only an invited manager sees the engine Mac and its live view", async ({
      page,
    }) => {
      await computer(page);
      await pairedMac(page, "older");
      const tab = page.getByRole("tab", { name: "Computer" });
      await expect(tab).toHaveCount(0);
      await picture(page, `mac-before-pairing-dark-${size.name}.png`);
      await pairedMac(page, "read");
      await expect(tab).toHaveCount(0);
      await pairedMac(page);
      await tab.click();
      const open = page.getByRole("button", { name: "Open Studio Mac, Working" });
      await expect(open.getByRole("img")).toBeVisible();
      await picture(page, `mac-paired-row-dark-${size.name}.png`);
      await open.click();
      const panel = page.getByRole("dialog", { name: "Studio Mac", exact: true });
      await expect(panel.getByRole("button", { name: "Watching" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await picture(panel, `mac-paired-view-dark-${size.name}.png`);
      await panel.getByRole("button", { name: "Back" }).click();
      await expect(open).toBeFocused();
    });
    for (const paired of [false, true]) {
      const mac = paired ? "Studio Mac" : "this Mac";
      test(`#3348: a Mac without Screen Recording says so in its view${paired ? " on a paired device" : ""}, and Back keeps the task and its draft`, async ({
        page,
      }) => {
        await computer(page, "&mac-permissions=");
        if (paired) await pairedMac(page);
        await page.evaluate(() => {
          const { clawtrateFixture: fixture } = window as unknown as {
            clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
          };
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) =>
            command.type === "viewMac" && !document.body.hasAttribute("data-recording")
              ? { status: "recording", working: false, control: false }
              : invoke(command);
        });
        const draft = page.getByLabel("Message Otto", { exact: true });
        // At phone width the work panel covers the chat and closes from its own bar.
        const chat = () =>
          (size.phone
            ? page.getByTestId("work-chrome").getByRole("button", { name: "Close work panel" })
            : page.getByRole("button", { name: "Hide work panel" })
          ).click();
        await chat();
        await draft.fill("Which window is in front?");
        await page.getByRole("button", { name: "Show work panel" }).click();
        const task = page.url();
        const open = page.getByRole("button", { name: `Open ${mac}, Needs Screen Recording` });
        await open.click();
        const panel = page.getByRole("dialog", { name: mac });
        await expect(
          panel.getByRole("heading", { name: `Clawtrate needs Screen Recording on ${mac}` }),
        ).toBeVisible();
        // Seeing the screen and using it are two permissions, and this is only the first.
        await expect(panel.getByText("Clicking and typing need Accessibility too")).toBeVisible();
        const settings = panel.getByRole("button", { name: "Turn on", exact: true });
        if (paired)
          await expect(
            panel.getByText(`Turn on Screen Recording for Clawtrate on ${mac}.`, { exact: false }),
          ).toBeVisible();
        const opened = () =>
          page.evaluate(
            () => (window as unknown as { clawtratePanesOpened: string[] }).clawtratePanesOpened,
          );
        // Looking opens nothing, and only the Mac's own app can open its settings.
        expect(await opened()).toEqual([]);
        await picture(panel, `mac-${paired ? "paired-" : ""}view-recording-dark-${size.name}.png`);
        if (paired) await expect(settings).toHaveCount(0);
        else {
          await settings.click();
          expect(await opened()).toEqual(["recording"]);
          await expect(
            panel.getByText("If Clawtrate isn’t listed", { exact: false }),
          ).toBeVisible();
          await picture(panel, `mac-view-recording-open-dark-${size.name}.png`);
        }
        await panel.getByRole("button", { name: "Back" }).click();
        await expect(panel).not.toBeVisible();
        await expect(open).toBeFocused();
        await chat();
        await expect(draft).toBeVisible();
        await expect(draft).toHaveValue("Which window is in front?");
        expect(page.url()).toBe(task);
        expect(await changes(page)).toEqual([]);
        // Once it is given, the same view shows the screen.
        await page.getByRole("button", { name: "Show work panel" }).click();
        await open.click();
        await page.evaluate(() => document.body.setAttribute("data-recording", ""));
        await expect(panel.getByRole("img", { name: "Mac desktop" })).toBeVisible();
        await expect(panel.getByRole("heading")).toHaveCount(0);
      });
    }
    test("F-142 a live thumbnail opens to Watching and the person controls the handback", async ({
      page,
    }) => {
      await computer(page);
      const open = page.getByRole("button", { name: "Open this Mac, Working" });
      await expect(open.getByRole("img")).toBeVisible();
      await picture(page, `mac-row-dark-${size.name}.png`);
      await open.click();
      const panel = page.getByRole("dialog", { name: "This Mac", exact: true });
      const watch = panel.getByRole("button", { name: "Watching" });
      const take = panel.getByRole("button", { name: "Take control" });
      await expect(watch).toHaveAttribute("aria-pressed", "true");
      await picture(page, `mac-view-dark-${size.name}.png`);
      await take.press("Enter");
      await expect(take).toHaveAttribute("aria-pressed", "true");
      await picture(page, `mac-held-dark-${size.name}.png`);
      await panel.getByRole("button", { name: "Back" }).click();
      const paused = page.getByRole("button", { name: "Open this Mac, Paused" });
      await expect(paused).toBeFocused();
      await paused.click();
      await watch.click();
      await expect(watch).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await expect(panel).not.toBeVisible();
      await expect(open).toBeFocused();
    });
  });
}
