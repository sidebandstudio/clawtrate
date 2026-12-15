import { test } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine, OPEN } from "./link-chips-helpers.ts";

const files = ["schedule.txt", "notes.md", "agenda.txt"].map((name) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from("Friday"),
}));

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`draft files at ${size.name}`, () => {
    test.use(contextFor(size));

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
