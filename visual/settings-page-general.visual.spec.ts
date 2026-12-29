// Settings › General on the engine: the Conversation group with the reply limit, and what the bots
// remember about the person, on its row and its page, at 1440 (dark and light) and at phone width;
// and the switch that keeps the bots' computer awake, where its engine can (#6095).
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = { ...SIZES.find((size) => size.name === "1440")!, height: 1300 };
const PHONE = SIZES.find((size) => size.name === "phone")!;
const ENGINE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`;

async function openGeneral(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("General");
  return settings;
}

/** The engine's answer about the person's profile, in place of the fixture's own. */
const answer = (page: Page, given: "refused" | "unread" | "none") =>
  page.evaluate((given) => {
    type Host = { invoke(command: { type: string }): Promise<unknown> };
    const host = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command) => {
      if (command.type !== "listProfileItems") return invoke(command);
      if (given === "refused") throw new Error("Only the owner can see their profile.");
      if (given === "none") return { items: [], unread: [] };
      const file = { scope: "personal", file: "USER.md", reason: "The file is too large." };
      return { items: [], unread: [file] };
    };
  }, given);

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`settings page general ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4658: General shows the reply limit under Conversation, with its mark", async ({
      page,
    }) => {
      await openFixture(page, ENGINE, theme);
      const settings = await openGeneral(page);
      const body = settings.locator(".b-section-body");
      const conversation = body.getByRole("group", { name: "Conversation" });
      await expect(conversation).toBeVisible();
      const row = conversation.getByTestId("turn-limit-row");
      await expect(row.locator(".sp-icon svg")).toBeVisible();
      await expect(
        row.getByRole("spinbutton", { name: "Stop a reply that runs longer than minutes" }),
      ).toBeVisible();
      await expect(row.locator(".sp-line")).toHaveText(
        "For every bot, whichever device started the reply.",
      );
      await expect(settings.getByTestId("about-you-row")).toBeVisible();
      await picture(page, `settings-page-general-${theme}-${size.name}.png`);
    });

    test("#4658: About you says how much is kept, opens the list, and Back returns to its row", async ({
      page,
    }) => {
      await openFixture(page, ENGINE, theme);
      const settings = await openGeneral(page);
      const row = settings
        .getByRole("group", { name: "Personalization" })
        .getByRole("button", { name: "About you 2 facts" });
      await expect(row).toHaveAccessibleDescription("What your bots remember across chats.");
      await row.click();
      await expect(settings.locator("#b-section-title")).toHaveText("About you");
      await expect(settings.locator("#b-section-title")).toBeFocused();
      const about = settings.getByTestId("about-you-page");
      await expect(about.getByText("Shared with every bot that uses your profile.")).toBeVisible();
      await expect(about.getByRole("listitem").locator("small")).toHaveText([
        "Pip in Plan the week · 3:10 PM",
        /^You · /,
      ]);
      await picture(page, `settings-page-about-you-${theme}-${size.name}.png`);

      await about.getByRole("button", { name: "Forget", exact: true }).first().click();
      await expect(about.getByRole("listitem")).toHaveCount(1);
      await settings.getByRole("button", { name: "Back to General" }).click();
      const now = settings.getByRole("button", { name: "About you 1 fact" });
      await expect(now).toBeFocused();
    });

    test("#4658: with nothing kept about you, the row says None yet and the page has Add", async ({
      page,
    }) => {
      await openFixture(page, ENGINE, theme);
      await answer(page, "none");
      const settings = await openGeneral(page);
      await settings.getByRole("button", { name: "About you None yet" }).click();
      const about = settings.getByTestId("about-you-page");
      await expect(about.getByText("Nothing saved yet.")).toBeVisible();
      await expect(settings.getByRole("button", { name: "Add fact" })).toBeVisible();
      await expect(
        about.getByText("A detail meant for just one bot belongs in its own memory."),
      ).toBeVisible();
      await picture(page, `settings-page-about-you-none-${theme}-${size.name}.png`);
    });

    test("#4658: a list that can't be read shows no number, and the page says why", async ({
      page,
    }) => {
      await openFixture(page, ENGINE, theme);
      await answer(page, "unread");
      const settings = await openGeneral(page);
      await settings.getByRole("button", { name: "About you", exact: true }).click();
      await expect(settings.getByTestId("about-you-page").getByRole("alert")).toHaveText(
        "Couldn't read this. The file is too large. Try again",
      );
      // Nothing can be saved to it either.
      await expect(settings.getByRole("button", { name: "Add fact" })).toHaveCount(0);
      await picture(page, `settings-page-about-you-unread-${theme}-${size.name}.png`);
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`settings page general, awake ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6095: General has the switch that keeps the computer awake while a bot works, and its card says what it doesn't do", async ({
      page,
    }) => {
      await openFixture(page, ENGINE, "dark");
      await page.evaluate(() => {
        type Host = { setState(change: (state: object) => object): void };
        const host = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
        host.setState((state) => ({ ...state, staysAwake: true }));
      });
      const settings = await openGeneral(page);
      const keeps = settings.getByRole("switch", {
        name: "Keep this Mac awake while a bot works",
      });
      await expect(keeps).toBeChecked();
      await settings.getByRole("button", { name: "About keeping this Mac awake" }).click();
      await expect(settings.locator("#stays-awake-note")).toBeVisible();
      await picture(page, `settings-page-general-awake-dark-${size.name}.png`);
      await keeps.click();
      await expect(keeps).not.toBeChecked();
      await keeps.click();
      await expect(keeps).toBeChecked();
    });
  });
}

test.describe("settings page general, opened", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4658: General's opened \"i\" and its field's error stand clear of the card's edges", async ({
    page,
  }) => {
    await openFixture(page, ENGINE, "dark");
    const settings = await openGeneral(page);
    const card = settings.getByRole("group", { name: "Conversation" }).locator(".sp-card");
    const clear = async (inside: Locator) => {
      await expect(inside).toBeVisible();
      await expect(inside).toHaveCSS("border-top-width", "0px");
      const [outer, inner] = [(await card.boundingBox())!, (await inside.boundingBox())!];
      expect(inner.x - outer.x).toBeGreaterThanOrEqual(16);
      expect(outer.x + outer.width - inner.x - inner.width).toBeGreaterThanOrEqual(16);
      expect(outer.y + outer.height - inner.y - inner.height).toBeGreaterThanOrEqual(12);
    };
    await card.getByRole("button", { name: "About stopping a long reply" }).click();
    await clear(settings.locator("#turn-limit-note"));
    await expect(settings.getByTestId("about-you-row")).toBeVisible();
    await picture(page, "settings-page-general-info-dark-1440.png");
    await page.keyboard.press("Escape");
    const field = settings.getByTestId("turn-limit");
    await field.fill("0");
    await field.press("Enter");
    await clear(card.getByRole("alert"));
  });
});

test.describe("settings page general, about you", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4658: what is forgotten about you comes back with Undo, and a fact is added in place", async ({
    page,
  }) => {
    await openFixture(page, ENGINE, "dark");
    const settings = await openGeneral(page);
    await settings.getByTestId("about-you-row").click();
    const about = settings.getByTestId("about-you-page");
    const first = about.getByRole("listitem").first();
    const fact = (await first.locator("p").first().textContent())!;
    await first.getByRole("button", { name: "Forget", exact: true }).click();
    await expect(about.getByText(`Forgot “${fact}”`)).toBeVisible();
    await picture(page, "settings-page-about-you-forgot-dark-1440.png");
    await about.getByRole("button", { name: "Undo" }).click();
    await expect(about.getByRole("listitem").filter({ hasText: fact })).toBeVisible();
    const add = settings.getByRole("button", { name: "Add fact" });
    await add.click();
    const editor = about.getByLabel("Memory text");
    // One at a time: the button waits until this one is saved or cancelled.
    await expect(add).toBeDisabled();
    await expect(editor).toBeFocused();
    await editor.fill("Moving to a new flat in May.");
    await about.getByRole("button", { name: "Save memory" }).click();
    await expect(about.getByRole("listitem")).toHaveCount(3);
    // The keyboard goes back to what opened the form, saved or cancelled.
    await expect(add).toBeFocused();
    await add.press("Enter");
    await expect(editor).toBeFocused();
    await about.getByRole("button", { name: "Cancel" }).press("Enter");
    await expect(add).toBeFocused();
  });

  test("#4658: Escape waits while a Forget is out, then goes back to General", async ({ page }) => {
    await openFixture(page, ENGINE, "dark");
    await page.evaluate(() => {
      type Host = { invoke(command: { type: string }): Promise<unknown> };
      const all = window as unknown as { clawtrateFixture: Host; answerForget: () => void };
      const host = all.clawtrateFixture;
      const invoke = host.invoke.bind(host);
      const held = new Promise<void>((resolve) => (all.answerForget = resolve));
      host.invoke = async (command) => {
        if (command.type === "removeMemoryItem") await held;
        return invoke(command);
      };
    });
    const settings = await openGeneral(page);
    await settings.getByTestId("about-you-row").click();
    const about = settings.getByTestId("about-you-page");
    await about.getByRole("button", { name: "Forget", exact: true }).first().click();
    const back = settings.getByRole("button", { name: "Back to General" });
    await expect(back).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(about).toBeVisible();
    await page.evaluate(() => (window as unknown as { answerForget: () => void }).answerForget());
    await expect(about.getByRole("button", { name: "Undo" })).toBeVisible();
    // Undo is in the page one render before Settings offers Back again, with no frame drawn
    // between, so no one sees Undo while Back still waits. Press Escape once Back is offered.
    await expect(back).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(settings.locator("#b-section-title")).toHaveText("General");
  });

  test("#4658: General has no About you row where the engine refuses the list", async ({
    page,
  }) => {
    await openFixture(page, ENGINE, "dark");
    await answer(page, "refused");
    const settings = await openGeneral(page);
    await expect(settings.getByRole("group", { name: "Conversation" })).toBeVisible();
    await expect(settings.getByRole("group", { name: "Personalization" })).toHaveCount(0);
    await expect(settings.getByText("About you")).toHaveCount(0);
  });
});
