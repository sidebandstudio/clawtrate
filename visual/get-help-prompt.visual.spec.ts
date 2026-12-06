// The AI troubleshooting prompt (#1756, docs/parity.md F-676), in the fixture mode: Get help over a
// gateway refusing this device's token, then Copy AI prompt…, which shows the exact text first and
// copies only when asked. Dark, at 1440 and phone width. Every name and address here is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, showList, SIZES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

/** The gateway menu's Get help, then its AI prompt. */
async function openPrompt(page: Page) {
  await showList(page);
  await page
    .getByRole("button", { name: /Open the gateway menu\.$/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Get help…" }).click();
  const panel = page.getByTestId("get-help-panel");
  await expect(panel.getByTestId("help-checks")).toBeVisible();
  await panel.getByTestId("help-prompt").click();
  await expect(panel.getByRole("heading", { name: "AI prompt" })).toBeVisible();
  return panel;
}

for (const size of SHOWN) {
  test.describe(`dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-676: the AI prompt's preview, with the gateway refusing this device", async ({
      page,
    }) => {
      await openFixture(page, "scene=help-refused", "dark");
      const panel = await openPrompt(page);
      const text = panel.getByTestId("help-prompt-text");
      await expect(text).toContainText("- Error code: AUTH_DEVICE_TOKEN_MISMATCH");
      await expect(text).toContainText(
        "> unauthorized: device token mismatch from [address] for operator [email]",
      );
      await expect(text).not.toContainText("example.com");
      await expect(panel.getByTestId("help-prompt-copy")).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`get-help-prompt-dark-${size.name}.png`);
    });
  });
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-676: Copy prompt copies exactly what the preview shows, sends nothing, and Back returns to the checks", async ({
    page,
  }) => {
    await openFixture(page, "scene=offline-down", "dark");
    await page.evaluate(() => {
      const written: string[] = [];
      (window as unknown as { written: string[] }).written = written;
      navigator.clipboard.writeText = async (text: string) => {
        written.push(text);
      };
    });
    const panel = await openPrompt(page);
    const shown = await panel.getByTestId("help-prompt-text").textContent();
    expect(shown).toContain("- Problem: This device can't reach your gateway.");
    expect(shown).toContain("> Nothing answered at [loopback address]:18789.");
    expect(shown).toContain("https://clawtrate.dev/docs/#troubleshooting");
    // Nothing is copied until Copy prompt is pressed.
    expect(await page.evaluate(() => (window as unknown as { written: string[] }).written)).toEqual(
      [],
    );
    await panel.getByTestId("help-prompt-copy").click();
    await expect(panel.getByTestId("help-prompt-status")).toHaveText(
      "Copied. Paste it into the AI assistant you use.",
    );
    expect(await page.evaluate(() => (window as unknown as { written: string[] }).written)).toEqual(
      [shown],
    );
    await panel.getByTestId("help-prompt-back").click();
    await expect(panel.getByTestId("help-prompt")).toBeFocused();
    await expect(panel.getByTestId("help-checks")).toBeVisible();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.map((command) => command.type),
    );
    expect(sent.filter((type) => type.startsWith("help"))).toEqual(["helpCheck"]);
  });
});
