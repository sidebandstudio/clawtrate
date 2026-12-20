import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const writes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { sent: { type: string }[] } }).clawtrateFixture.sent
      .map(({ type }) => type)
      .filter((type) => ["stopRun", "sendMessage", "createTask"].includes(type)),
  );

// AltGr can arrive as Ctrl+Alt or with the AltGraph flag alone. A composing key can
// also arrive with code 229 before the browser reports composition.
async function typeKeys(target: Locator, keys: string[], mac: boolean) {
  const taken = await target.evaluate(
    (element, { keys, mac }) => {
      const cancelled = [];
      const command = mac ? { metaKey: true } : { ctrlKey: true };
      for (const key of keys) {
        const variants: KeyboardEventInit[] = [
          { ...command, altKey: true },
          { ...command, altKey: true, modifierAltGraph: true },
          { ...command, altKey: true, isComposing: true },
          { ...command, modifierAltGraph: true },
          { ...command, isComposing: true },
          { ...command, keyCode: 229 },
        ];
        if (key === "Enter")
          variants.push(
            { modifierAltGraph: true },
            { altKey: true, modifierAltGraph: true },
            { ...command, altKey: true, shiftKey: true },
            { isComposing: true },
            { keyCode: 229 },
          );
        for (const flags of variants) {
          const event = new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
            ...flags,
          });
          if (!element.dispatchEvent(event)) cancelled.push({ key, ...flags });
        }
        // A control can also have taken the plain shortcut before the window hears it.
        const handled = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...command,
        });
        handled.preventDefault();
        element.dispatchEvent(handled);
      }
      return cancelled;
    },
    { keys, mac },
  );
  expect(taken).toEqual([]);
}

for (const platform of ["Win32", "MacIntel"]) {
  const mac = platform === "MacIntel";
  const command = mac ? "Meta" : "Control";
  const enter = mac ? "↵" : "Enter";
  const newTask = mac ? "⇧⌘↵" : "Ctrl+Shift+Enter";

  test.describe(platform, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "platform", { value });
      }, platform);
    });

    test("#312: typing keeps the draft and run intact until the Stop and Settings shortcuts are pressed", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      const stop = page.getByTestId("stop");
      const settings = page.getByTestId("settings");
      await field.fill("Keep this draft");
      await expect(stop).toHaveAttribute("title", mac ? "Stop Otto (⌘.)" : "Stop Otto (Ctrl+.)");

      await typeKeys(field, [".", ",", "Enter"], mac);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("Keep this draft");
      await expect(settings).toHaveCount(0);
      await expect(stop).toBeVisible();
      expect(await writes(page)).toEqual([]);

      await field.press(`${command}+.`);
      await expect(stop).toHaveCount(0);
      expect(await writes(page)).toEqual(["stopRun"]);
      await expect(field).toHaveValue("Keep this draft");
      await field.press(`${command}+,`);
      await expect(settings).toBeVisible();
    });

    test("#312: only deliberate shortcuts add selected text, focus the field and send from the conversation", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      const transcript = page.getByTestId("transcript");
      await field.fill("About this");
      await page
        .locator(".task-line")
        .evaluate((heading) => getSelection()!.selectAllChildren(heading));
      await transcript.focus();

      await typeKeys(transcript, ["i", "l", "Enter"], mac);
      await expect(transcript).toBeFocused();
      await expect(field).toHaveValue("About this");
      expect(await writes(page)).toEqual([]);

      await page.keyboard.press(`${command}+l`);
      await expect(field).toHaveValue("About this\nDisk almost full on the media box");
      await expect(field).toBeFocused();
      await transcript.focus();
      await expect(transcript).toBeFocused();
      await page.keyboard.press(`${command}+i`);
      await expect(field).toBeFocused();
      await transcript.press(`${command}+Enter`);
      await expect(field).toHaveValue("");
      expect(await writes(page)).toEqual(["sendMessage"]);
    });

    test("#312: the menu shows the local keys to queue a message and start a new task", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      await field.fill("Queue this one");
      await page.getByRole("button", { name: "How to send: Steer" }).click();
      const menu = page.getByRole("menu", { name: "How to send" });
      await expect(
        menu.getByRole("menuitemradio", { name: "Request a steer" }).locator("kbd"),
      ).toHaveText(enter);
      await expect(
        menu.getByRole("menuitemradio", { name: "Queue after this turn" }).locator("kbd"),
      ).toHaveText(mac ? "⌥↵" : "Alt+Enter");
      await expect(
        menu.getByRole("menuitem", { name: "Start as new task" }).locator("kbd"),
      ).toHaveText(newTask);
      await page.keyboard.press("Escape");

      await field.press("Alt+Enter");
      await expect(page.getByTestId("shelf-row")).toContainText("Queue this one");
      await field.fill("Start a separate task");
      await field.press(`${command}+Shift+Enter`);
      await expect(page.getByTestId("announcer")).toHaveText("Started as a new task");
      await expect(field).toHaveValue("");
      expect(await writes(page)).toEqual(["sendMessage", "createTask"]);
    });

    test("#312: the idle Send menu shows the local Enter and new task shortcuts", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      await page.getByTestId("composer-input").fill("A new message");
      await page.getByTestId("send").press("Shift+F10");
      const menu = page.getByRole("menu", { name: "How to send" });
      await expect(menu.getByRole("menuitem")).toHaveText([
        `Send${enter}`,
        `Start as new task${newTask}`,
      ]);
    });
  });
}
