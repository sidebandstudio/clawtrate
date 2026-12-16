// `/theme` in a chat, on an engine whose Claude Code and Codex can be asked (`designer=on`): the
// box while the question is out, its words held with Stop, and the notice over the chat once the
// theme is saved, with Undo. Nothing of it is a message: the chat shows no new row.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const SCENE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&designer=on`;

const SIX = {
  background: "#101828",
  sidebar: "#0b1220",
  accent: "#d4a84b",
  messages: "#26334d",
  text: "#f2ede1",
  secondary: "#7d93c7",
};
const MIDNIGHT = { name: "Midnight Gold", light: { ...SIX, background: "#f7f3ea" }, dark: SIX };

const answer = (page: Page, value: unknown) =>
  page.evaluate(
    (given) =>
      (
        window as unknown as { clawtrateDesigner: { answer(value: unknown): void } }
      ).clawtrateDesigner.answer(given),
    value,
  );

for (const [size, theme] of [
  [WIDE, "dark"],
  [PHONE, "dark"],
  [WIDE, "light"],
] as const) {
  test.describe(`F-776: theme command ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("the box while a theme is asked for, and the notice once it is saved", async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      const composer = page.getByTestId("composer");
      const field = page.getByTestId("composer-input");
      const rows = await page.getByTestId("transcript-turn").count();
      await field.fill("/theme midnight blue with soft gold accents");
      await field.press("Enter");
      await expect(composer.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
      await expect(field).toHaveAttribute("readonly", "");
      await picture(composer, `theme-command-asking-${theme}-${size.name}.png`);
      await answer(page, MIDNIGHT);
      await expect(page.getByTestId("theme-saved")).toContainText("Saved Midnight Gold");
      await expect(field).toHaveValue("");
      await expect(page.getByTestId("transcript-turn")).toHaveCount(rows);
      await picture(composer, `theme-command-saved-${theme}-${size.name}.png`);
    });
  });
}
