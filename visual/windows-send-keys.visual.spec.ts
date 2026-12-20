import { test, type Page } from "@playwright/test";
import type { BridgeCommand } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const writes = (page: Page) =>
  page.evaluate(() => {
    const { sent } = (window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } })
      .clawtrateFixture;
    return sent.filter(
      ({ type }) => type === "createTask" || type === "sendMessage" || type === "stopRun",
    );
  });

for (const platform of ["Win32", "MacIntel"]) {
  const mac = platform === "MacIntel";
  const command = mac ? "Meta" : "Control";
  const enter = mac ? "↵" : "Enter";
  const queue = mac ? "⌥↵" : "Alt+Enter";

  test.describe(platform, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "platform", { value });
      }, platform);
    });

    test("#312: the new task shortcut in the idle menu creates one task even with Send focused", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      const menu = page.getByRole("menu", { name: "How to send" });
      await field.fill("Check the printer");
      await page.getByTestId("send").press("Shift+F10");
      await expect(menu.getByRole("menuitem", { name: "Send", exact: true })).toBeFocused();

      await page.keyboard.press(`${command}+Shift+Enter`);
      await expect(menu).toHaveCount(0);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("");
      await expect(page.getByTestId("announcer")).toHaveText("Started as a new task");
      expect(await writes(page)).toMatchObject([{ type: "createTask", text: "Check the printer" }]);
    });

    test("#312: Enter selects Queue and moves the hint, then the new task shortcut overrides the focused mode", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      const menu = page.getByRole("menu", { name: "How to send" });
      const steer = menu.getByRole("menuitemradio", { name: "Request a steer" });
      const after = menu.getByRole("menuitemradio", { name: "Queue after this turn" });
      await field.fill("Run this separately");
      await page.getByRole("button", { name: "How to send: Steer" }).click();
      await expect(steer).toBeFocused();
      await expect(steer.locator("kbd")).toHaveText(enter);
      await expect(after.locator("kbd")).toHaveText(queue);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("Run this separately");
      expect(await writes(page)).toEqual([]);

      await page.getByRole("button", { name: "How to send: Queue" }).click();
      await expect(after).toBeFocused();
      await expect(after.locator("kbd")).toHaveText(enter);
      await expect(steer.locator("kbd")).toHaveCount(0);
      await page.keyboard.press(`${command}+Shift+Enter`);
      await expect(menu).toHaveCount(0);
      await expect(page.getByTestId("announcer")).toHaveText("Started as a new task");
      expect(await writes(page)).toMatchObject([
        { type: "createTask", text: "Run this separately" },
      ]);
    });

    test("#312: Alt+Enter in the run menu queues once without changing Steer or activating the focused item", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      const menu = page.getByRole("menu", { name: "How to send" });
      const mode = page.getByRole("button", { name: "How to send: Steer" });
      await field.fill("Write a summary");
      await mode.click();
      await expect(menu.getByRole("menuitemradio", { name: "Request a steer" })).toBeFocused();
      await page.keyboard.press("End");
      const item = menu.getByRole("menuitem", { name: "Start as new task" });
      await expect(item).toBeFocused();

      // Composing and AltGr keystrokes still belong to the input method.
      const taken = await item.evaluate((button, mac) => {
        const task = { shiftKey: true, metaKey: mac, ctrlKey: !mac };
        const variants: KeyboardEventInit[] = [
          { ...task, isComposing: true },
          { ...task, keyCode: 229 },
          { ...task, modifierAltGraph: true },
          { ctrlKey: true, altKey: true },
          { altKey: true, modifierAltGraph: true },
          { altKey: true, isComposing: true },
        ];
        return variants.filter(
          (flags) =>
            !button.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Enter",
                bubbles: true,
                cancelable: true,
                ...flags,
              }),
            ),
        );
      }, mac);
      expect(taken).toEqual([]);
      await expect(item).toBeFocused();
      expect(await writes(page)).toEqual([]);

      await page.keyboard.press("Alt+Enter");
      await expect(menu).toHaveCount(0);
      await expect(field).toBeFocused();
      await expect(page.getByTestId("shelf-row")).toContainText("Write a summary");
      expect(await writes(page)).toMatchObject([
        { type: "sendMessage", mode: "queue", text: "Write a summary" },
      ]);
      await field.fill("Continue");
      await expect(mode).toBeVisible();
    });

    test("#312: Send menu shortcuts respect a disabled Send button and keep a file in its original task", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      const send = page.getByTestId("send");
      const menu = page.getByRole("menu", { name: "How to send" });
      const steer = menu.getByRole("menuitemradio", { name: "Request a steer" });
      await field.fill("Check my notes");
      await page.getByRole("button", { name: "How to send: Steer" }).click();
      await expect(steer).toBeFocused();

      // Returning to the field by keyboard leaves the menu open.
      await page.keyboard.press(`${command}+i`);
      await field.fill("");
      await expect(send).toBeDisabled();
      await steer.press("Alt+Enter");
      await expect(steer).toBeFocused();
      await page.keyboard.press(`${command}+Shift+Enter`);
      await expect(steer).toBeFocused();
      expect(await writes(page)).toEqual([]);

      await field.fill("Check my notes");
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("notes"),
      });
      await expect(send).toBeEnabled();
      await steer.press(`${command}+Shift+Enter`);
      await expect(page.locator(".composer-shelf [role=alert]")).toContainText(
        "A new task can't take files yet.",
      );
      await expect(field).toHaveValue("Check my notes");
      await expect(page.locator(".attachments .chip")).toHaveText([/notes\.txt/]);
      expect(await writes(page)).toEqual([]);
    });

    test("#312: Hold keeps the Enter hint and a message queued from its menu waits for an answer", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-question&${OTTO_DISK}&panel=closed`);
      await page.getByTestId("composer-input").fill("Keep the yearly ones");
      await page.getByRole("button", { name: "How to send: Hold" }).click();
      const menu = page.getByRole("menu", { name: "How to send" });
      const hold = menu.getByRole("menuitemradio", { name: "Hold until you answer" });
      await expect(hold).toBeFocused();
      await expect(hold.locator("kbd")).toHaveText(enter);
      await expect(
        menu.getByRole("menuitemradio", { name: "Queue after this turn" }).locator("kbd"),
      ).toHaveText(queue);
      await page.keyboard.press("Alt+Enter");
      await expect(menu).toHaveCount(0);
      await expect(
        page.getByTestId("shelf-row").filter({ hasText: "Keep the yearly ones" }),
      ).toContainText("Held until you answer");
      expect(await writes(page)).toMatchObject([
        { type: "sendMessage", mode: "queue", text: "Keep the yearly ones" },
      ]);
    });

    test("#312: the shortcut sheet names Queue and Esc stops only from the empty message field", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      await field.fill("Stay here");
      await field.press(`${command}+Slash`);
      const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      await expect(
        sheet
          .locator("dt")
          .filter({ hasText: mac ? /^↵$/ : /^Enter$/ })
          .locator("+ dd"),
      ).toContainText("Send, steer, queue or hold");
      await expect(sheet.locator("dt", { hasText: "Esc" }).locator("+ dd")).toHaveText(
        "Stop when the message field is empty and focused",
      );
      await page.keyboard.press("Escape");
      await expect(field).toBeFocused();
      await field.press("Escape");
      await expect(field).toHaveValue("Stay here");
      expect(await writes(page)).toEqual([]);
      await field.fill("");
      await field.press("Escape");
      await expect(page.getByTestId("stop")).toHaveCount(0);
      expect(await writes(page)).toMatchObject([{ type: "stopRun" }]);
    });
  });
}
