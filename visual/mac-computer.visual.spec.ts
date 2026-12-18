import { pairedMac } from "./paired-mac.ts";
import { test, type Page } from "@playwright/test";
import type { BridgeCommand } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, picture, SIZES } from "./fixture.ts";
import { OPEN, onEngine, type Fixture } from "./link-chips-helpers.ts";

// A test editor on a made-up desktop. No system capture or desktop APIs.
async function computer(page: Page) {
  await openFixture(page, OPEN + "&panel=open");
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
    fixture.invoke = async (command) => {
      if (command.type === "viewMac") return { status: "frame", working: true, control, jpeg };
      if (command.type === "controlMac") {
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

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone)) {
  test.describe(`The Mac view at ${size.name}`, () => {
    test.use(contextFor(size));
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
