// Settings › Computers: removing a computer added with a setup code while something typed for its
// bots isn't sent (#6468). The sheet says in how many chats, Cancel leaves it in its box, and only a
// press that says so deletes it. The host is the desktop app's stand-in; every name and
// word is made up.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WORDS = "Bring six blue folders for Friday.";
const WARNS =
  "Unsent words or files in 1 chat will be deleted from this Mac. To keep any, go back and copy them first.";

type Fixture = {
  clawtrateFixture: {
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
  };
};

/** The app on a computer added with a setup code, which can be removed. */
async function open(page: Page) {
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "otherComputerForget"
        ? Promise.resolve({ state: "removed" })
        : invoke(command);
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "studio",
        otherComputer: {
          name: "studio",
          host: "studio.example.net",
          current: true,
          here: "this Mac",
        },
      },
    }));
  });
}
/** The sheet Remove opens, from the computer's page in Settings. */
async function ask(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await settings.locator('[data-machine="code"] .mh-open').click();
  await settings.getByRole("button", { name: "Remove studio from this Mac…" }).click();
  const sheet = page.getByRole("alertdialog", { name: "Remove studio from this Mac?" });
  await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
  return sheet;
}
const kept = (page: Page) =>
  page.evaluate(
    // The draft's first line says what it answers; its words are the rest.
    (words) =>
      Object.values(localStorage).flatMap((each) => (each === `null\n${words}` ? [words] : [])),
    WORDS,
  );

for (const theme of ["dark", "light"] as const)
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
    test.describe(`#6468: removing a computer with a draft for its bots, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#6468: the sheet says the draft goes, Cancel leaves it in its box, and Remove takes it", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin`,
          theme,
        );
        await open(page);
        const box = page.getByTestId("composer-input");
        await box.fill(WORDS);
        const sheet = await ask(page);
        await expect(sheet).toHaveAccessibleDescription(
          `Clawtrate and your bots keep running on studio. ${WARNS}`,
        );
        await expect(sheet).not.toContainText(WORDS);
        await picture(page, `removal-drafts-${theme}-${size.name}.png`);
        await sheet.getByRole("button", { name: "Cancel" }).press("Enter");
        await expect(sheet).toHaveCount(0);
        await escapeSettings(page);
        await expect(box).toHaveValue(WORDS);
        expect(await kept(page)).toEqual([WORDS]);
        const again = await ask(page);
        await again.getByRole("button", { name: "Delete and remove" }).click();
        await expect(again).toHaveCount(0);
        expect(await kept(page)).toEqual([]);
      });
    });
