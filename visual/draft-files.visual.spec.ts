import { test } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine, OPEN } from "./link-chips-helpers.ts";

type Hooks = { clawtrateFixture: { takeNoFile(why: "full" | "other"): void } };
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
        // So do the words, once there are any: a full disk takes neither (#6853).
        const words = page.locator(".composer .attachments-note");
        await expect(words).toHaveCount(0);
        if (why === "full") {
          await page.getByTestId("composer-input").fill("Water the beds");
          await expect(words).toHaveText(note);
        }
        await settle(page);
        await expect(page).toHaveScreenshot(`draft-files-unkept-${why}-dark-${size.name}.png`);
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
        else if (count === 2) await input.setInputFiles(files[0]!);
        else await field.clear();
        await expect(note).toHaveCount(0);
        await page.reload();
        await onEngine(page);
        await expect(field).toHaveValue(count === 2 ? "Check the attached schedule" : "");
        await expect(note).toHaveCount(0);
      });
    }
  });
}
