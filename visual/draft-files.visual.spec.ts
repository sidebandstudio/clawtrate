import { test } from "@playwright/test";
import { contextFor, expect, openFixture, settle, showList, SIZES } from "./fixture.ts";
import { onEngine, OPEN, type Fixture } from "./link-chips-helpers.ts";

type Hooks = { clawtrateFixture: { takeNoFile(why: "full" | "other"): void } };
type Command = { type: string; attachmentIds: string[] };
/** The page's fixture, whose reads and writes of a file come once `go` is called. */
type Held = {
  clawtrateFixture: { invoke(command: Command): Promise<unknown> };
  go: Record<"read" | "write", () => void>;
};
const picture = {
  name: "beds.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  ),
};
const files = ["schedule.txt", "notes.md", "agenda.txt"].map((name) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from("Friday"),
}));

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`draft files at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6574: a file says that it is being saved while it is read and written", async ({
      page,
    }) => {
      await openFixture(page, `${OPEN}&engine=on`);
      await onEngine(page);
      await page.evaluate(() => {
        const w = window as unknown as Held;
        const [read, write] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
        w.go = { read: () => read.resolve(), write: () => write.resolve() };
        const { arrayBuffer } = File.prototype;
        File.prototype.arrayBuffer = async function (this: File) {
          await read.promise;
          return arrayBuffer.call(this);
        };
        const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
        w.clawtrateFixture.invoke = async (command) => {
          if (command.type !== "storeAttachments") return invoke(command);
          await write.promise;
          return { there: command.attachmentIds, full: [] };
        };
      });
      const chips = page.locator(".composer .attachments .chip");
      const rings = page.locator(".composer .attachments .chip-saving");
      const send = page.getByTestId("send");
      await page.locator('.composer input[type="file"]').setInputFiles([files[0]!, picture]);
      const saving = ["schedule.txtSaving…", "beds.png Saving…"];
      await expect(chips).toHaveText(saving);
      await expect(page.getByTestId("chip-preview")).toHaveCount(1);
      await expect(rings).toHaveCount(1);
      await expect(send).toBeDisabled();
      // On the picture, clear of its Remove.
      const [tile, ring, remove] = await Promise.all(
        [chips.nth(1), rings, chips.nth(1).locator(".chip-remove")].map(
          async (each) => (await each.boundingBox())!,
        ),
      );
      expect(ring!.x).toBeGreaterThanOrEqual(tile!.x);
      expect(ring!.y).toBeGreaterThanOrEqual(tile!.y);
      expect(ring!.x + ring!.width).toBeLessThanOrEqual(remove!.x);
      await settle(page);
      await expect(page).toHaveScreenshot(`draft-files-saving-dark-${size.name}.png`);

      // Read, it can be sent, but the disk has none of it yet.
      await page.evaluate(() => (window as unknown as Held).go.read());
      await expect(send).toBeEnabled();
      await expect(chips).toHaveText(saving);
      await expect(rings).toHaveCount(1);
      await page.evaluate(() => (window as unknown as Held).go.write());
      await expect(chips).toHaveText(["schedule.txt6 B", "beds.png 68 B"]);
      await expect(rings).toHaveCount(0);
      await expect(page.locator(".composer .chip[aria-busy=true]")).toHaveCount(0);
    });

    for (const [why, room] of [
      ["full", " This computer is full."],
      ["other", ""],
    ] as const)
      test(`#6134: a file that a restart would lose says so on its chip (${why})`, async ({
        page,
      }) => {
        // The note names the computer by the browser's platform, and the record is Linux's.
        await page.addInitScript(() =>
          Object.defineProperty(navigator, "platform", { get: () => "Linux x86_64" }),
        );
        await openFixture(page, `${OPEN}&engine=on`);
        await onEngine(page);
        await page.evaluate(
          (why) => (window as unknown as Hooks).clawtrateFixture.takeNoFile(why),
          why,
        );
        const chips = page.locator(".composer .attachments .chip");
        await page.locator('.composer input[type="file"]').setInputFiles([files[0]!, picture]);
        const note = `Won't be kept if Clawtrate closes.${room}`;
        await expect(chips).toHaveText([`schedule.txt${note}`, `beds.png${note}`]);
        // Whole, also where the box is narrow.
        const box = (await page.locator(".composer .attachments").boundingBox())!;
        for (const chip of await chips.all()) {
          const { x, width } = (await chip.boundingBox())!;
          expect(x).toBeGreaterThanOrEqual(box.x);
          expect(x + width).toBeLessThanOrEqual(box.x + box.width);
          // The name, the words and Remove, whose touch area alone may reach further.
          for (const part of await chip.locator(":scope > *").all()) {
            const at = (await part.boundingBox())!;
            expect(at.x).toBeGreaterThanOrEqual(x);
            expect(at.x + at.width).toBeLessThanOrEqual(x + width);
          }
        }
        await expect(page.getByTestId("send")).toBeEnabled();
        // So do the words, once there are any (#6853).
        const words = page.locator(".composer .attachments-note");
        await expect(words).toHaveCount(0);
        if (why === "full") {
          await page.getByTestId("composer-input").fill("Water the beds");
          await expect(words).toHaveText(note);
        }
        await settle(page);
        await expect(page).toHaveScreenshot(`draft-files-unkept-${why}-dark-${size.name}.png`);
      });

    test("#6648: a file that moved before it was read is chosen again from its own chip", async ({
      page,
    }) => {
      // The second file moves as it is about to be read.
      await page.addInitScript(() => {
        const read = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function (this: File) {
          if (this.name !== "notes.md" || this.size !== 6) return read.call(this);
          return Promise.reject(new DOMException("The file is gone.", "NotFoundError"));
        };
        // Each time the app asks for a picker.
        const asked = { count: 0 };
        Object.assign(window, { asked });
        HTMLInputElement.prototype.click = function () {
          asked.count += 1;
          HTMLElement.prototype.click.call(this);
        };
      });
      // Pickers are caught from here on. A wait alone stops catching them after each, and starts
      // again without saying when: the next press can come before that, and opens one nobody sees.
      page.on("filechooser", () => {});
      await openFixture(page, `${OPEN}&engine=on`);
      await onEngine(page);
      const field = page.getByTestId("composer-input");
      const send = page.getByTestId("send");
      const chips = page.locator(".composer .attachments .chip");
      await field.fill("Check the attached schedule");
      await page
        .locator('.composer input[type="file"][multiple]')
        .setInputFiles([files[0]!, files[1]!, { ...files[1]!, buffer: Buffer.from("Saturday") }]);
      const moved = chips.nth(1);
      await expect(moved.getByRole("alert")).toHaveText(
        "notes.md, 1 of 2Couldn't be read. It may have moved.",
      );
      await expect(chips).toHaveCount(3);
      await expect(send).toBeDisabled();
      await expect(send).toHaveAccessibleDescription(
        "Choose notes.md (1 of 2) again, or remove it to send without it.",
      );
      // Its words and both buttons stand inside the chip, also where the box is narrow.
      const { x, y, width, height } = (await moved.boundingBox())!;
      const box = (await page.locator(".composer .attachments").boundingBox())!;
      expect(x + width).toBeLessThanOrEqual(box.x + box.width);
      const again = moved.getByRole("button", { name: "Choose again for notes.md, 1 of 2" });
      const remove = moved.getByRole("button", { name: "Remove notes.md, 1 of 2" });
      for (const part of [moved.getByRole("alert"), again, remove]) {
        const at = (await part.boundingBox())!;
        expect(at.x).toBeGreaterThanOrEqual(x);
        expect(at.x + at.width).toBeLessThanOrEqual(x + width);
        expect(at.y).toBeGreaterThanOrEqual(y);
        expect(at.y + at.height).toBeLessThanOrEqual(y + height);
      }

      const label = moved.locator("b");
      expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await settle(page);
      await expect(page).toHaveScreenshot(`draft-files-unread-dark-${size.name}.png`);

      // By keyboard, and cancelled first: nothing changes, and the button is there to press again.
      let presses = 0;
      const open = async () => {
        const choosing = page.waitForEvent("filechooser");
        await page.keyboard.press("Enter");
        presses += 1;
        const asked = () =>
          page.evaluate(() => (window as unknown as { asked: { count: number } }).asked.count);
        await expect.poll(asked, "the app asks for the picker at each press").toBe(presses);
        return choosing;
      };
      await again.focus();
      await (await open()).setFiles([]);
      await expect(again).toBeFocused();
      await expect(moved.getByRole("alert")).toBeVisible();
      await expect(chips).toHaveCount(3);
      await expect(field).toHaveValue("Check the attached schedule");
      await expect(send).toBeDisabled();
      const chooser = await open();
      expect(chooser.isMultiple()).toBe(false);
      await chooser.setFiles({ ...files[1]!, name: "moved-notes.md" });
      await expect(chips.locator("b")).toHaveText(["schedule.txt", "moved-notes.md", "notes.md"]);
      await expect(moved.getByRole("alert")).toHaveCount(0);
      await expect(field).toHaveValue("Check the attached schedule");
      await expect(field).toBeFocused();
      await expect(send).toBeEnabled();
    });

    test("#6648: a late read of the moved file changes nothing once another is chosen", async ({
      page,
    }) => {
      // Its first read hangs. The one made as its chat is opened again fails.
      await page.addInitScript(() => {
        const read = File.prototype.arrayBuffer;
        let reads = 0;
        File.prototype.arrayBuffer = function (this: File) {
          if (this.name !== "notes.md") return read.call(this);
          reads += 1;
          if (reads > 1) return Promise.reject(new DOMException("Gone.", "NotFoundError"));
          return new Promise((resolve) => {
            Object.assign(window, { readLate: () => resolve(read.call(this)) });
          });
        };
      });
      await openFixture(page, `${OPEN}&engine=on`);
      await onEngine(page);
      const field = page.getByTestId("composer-input");
      const chips = page.locator(".composer .attachments .chip");
      await field.fill("Check the attached schedule");
      await page
        .locator('.composer input[type="file"][multiple]')
        .setInputFiles([files[1]!, files[0]!]);
      await expect(chips).toHaveCount(2);
      // To another chat and back, each pressed in the list: that chat has a box of its own.
      const goTo = async (name: string) => {
        await showList(page);
        const task = page.getByTestId("task").filter({ hasText: name });
        await task.click();
        await expect(task).toHaveAttribute("aria-current", "true");
      };
      await goTo("Weekly backup check");
      await expect(chips).toHaveCount(0);
      await goTo("Disk almost full");
      await expect(chips).toHaveCount(2);
      const again = chips.nth(0).getByRole("button", { name: "Choose again for notes.md" });
      const choosing = page.waitForEvent("filechooser");
      await again.click();
      await (await choosing).setFiles({ ...files[1]!, name: "moved-notes.md" });
      const chosen = ["moved-notes.md", "schedule.txt"];
      await expect(chips.locator("b")).toHaveText(chosen);
      /** How many files the app has let go of. */
      const released = () =>
        page.evaluate(() => {
          const { sent } = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
          const ids = sent.flatMap((command) =>
            command.type === "releaseAttachments" ? command.attachmentIds : [],
          );
          return new Set(ids).size;
        });
      const before = await released();
      await page.evaluate(() => (window as unknown as { readLate(): void }).readLate());
      // It did come, and the app let go of it.
      await expect.poll(released).toBe(before + 1);
      await settle(page);
      await expect(chips.locator("b")).toHaveText(chosen);
      await expect(field).toHaveValue("Check the attached schedule");
      await expect(page.getByTestId("send")).toBeEnabled();
    });

    for (const [count, message] of [
      [1, "schedule.txt wasn't kept. Add it again, or send without it."],
      [2, "schedule.txt and notes.md weren't kept. Add them again, or send without them."],
      [3, "3 files weren't kept. Add them again, or send without them."],
    ] as const) {
      test(`F-073: before Send a reloaded draft says what wasn't kept (${count})`, async ({
        page,
      }) => {
        await openFixture(page, OPEN);
        await onEngine(page);
        const field = page.getByTestId("composer-input");
        const input = page.locator('.composer input[type="file"]');
        const send = page.getByTestId("send");
        const note = page.getByText(message, { exact: true });
        await input.setInputFiles(files.slice(0, count));
        await expect(page.locator(".composer .attachments")).toContainText("schedule.txt");
        await field.fill("Check the attached schedule");
        await expect(send).toBeEnabled();
        await page.reload();
        await onEngine(page);
        await expect(field).toHaveValue("Check the attached schedule");
        await expect(page.locator(".composer .attachments")).toHaveCount(0);
        await expect(send).toBeEnabled();
        await expect(note).toBeVisible();
        await expect(field).toHaveAccessibleDescription(message);
        const saved = await page.evaluate(() =>
          Object.entries(localStorage)
            .filter(([key]) => key.startsWith("clawtrate.draft-files."))
            .map(([, value]) => JSON.parse(value)),
        );
        expect(saved).toEqual([files.slice(0, count).map((file) => file.name)]);
        await settle(page);
        await expect(page).toHaveScreenshot(`draft-files-${count}-dark-${size.name}.png`);

        if (count === 1) await send.click();
        else if (count === 2) {
          await input.setInputFiles(files[0]!);
          await expect(field).toHaveAccessibleDescription(
            "notes.md wasn't kept. Add it again, or send without it.",
          );
        } else await field.clear();
        await expect(note).toHaveCount(0);
        await page.reload();
        await onEngine(page);
        await expect(field).toHaveValue(count === 2 ? "Check the attached schedule" : "");
        if (count === 2) {
          // The replacement lived only in this window. After reload both files are missing again.
          await expect(page.locator(".composer .attachments")).toHaveCount(0);
          await expect(note).toBeVisible();
        } else await expect(note).toHaveCount(0);
      });
    }
  });
}
