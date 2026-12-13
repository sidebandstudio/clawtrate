// A bot's name and label edited where they are shown (bots.md section 25; F-026, F-038, F-039):
// a double-click on a bot's name in the sidebar makes it a field in the row; the Work pane's name
// and label are buttons on admin that turn into a field in place, the label's empty state "Add a
// label" in grey. Enter saves, Escape leaves it, a click away saves; what can't be saved stays in
// the field with the reason; a connection without admin shows them as text with the reason behind
// an "i". The pictures are dark at 1440 and phone width. The live checks, on the engine, are in
// e2e-engine/bot-edit.spec.ts.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=open`;
const BELOW = `scene=main&${OTTO_DISK}&panel=open`;
type Fixture = {
  clawtrateFixture: {
    sent: Array<Record<string, unknown>>;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
  };
};
const sent = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (window as unknown as Fixture).clawtrateFixture.sent
        .filter((each) => each.type === type)
        .map((each) => ({ ...each })),
    type,
  );
/** The bot list shown was read on another gateway's connection: another answered at this address. */
const staleList = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      discovery: {
        ...state.discovery,
        botsRead: { ...state.discovery.botsRead!, gatewayId: "another-gateway" },
      },
    })),
  );
/** Otto with no label, so the hero shows its empty state. */
const noLabel = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, theme: null } : bot)),
    })),
  );
const hero = (page: Page) => page.locator(".work-hero");
const row = (page: Page, name: string) =>
  page.getByTestId("bot").filter({ has: page.getByText(name, { exact: true }) });
/**
 * Open a bot, then double-click its name. Opening a bot folds the one open before it, which can
 * move the row out from under the pointer, so a double-click on a row that isn't open yet may land
 * beside it: the person double-clicks once more.
 */
const renameInRow = async (page: Page, name: string) => {
  await row(page, name).click();
  await expect(row(page, name)).toHaveAttribute("aria-current", "true");
  await row(page, name).locator(".bot-name").dblclick();
};

/** Answers the label save `botedit=release` holds for `label`: saved, or refused. */
const answerLabel = (page: Page, label: string, refused = false) =>
  page.evaluate(
    ([label, refused]) =>
      (window as unknown as { heldLabels: Map<string, (refused: boolean) => void> }).heldLabels.get(
        label,
      )!(refused),
    [label, refused] as const,
  );
/** Holds the page's animation frames, the focus a closed field queues among them, until released. */
const holdFrames = (page: Page) =>
  page.evaluate(() => {
    const held: FrameRequestCallback[] = [];
    const own = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => held.push(callback);
    (window as unknown as { releaseFrames: () => void }).releaseFrames = () => {
      window.requestAnimationFrame = own;
      for (const callback of held) callback(performance.now());
    };
  });
const releaseFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { releaseFrames: () => void }).releaseFrames());
/** Otto's label saved as "Backups", with the focus its closed field queues held back. */
async function labelSavedFocusHeld(page: Page) {
  await openFixture(page, `${ADMIN}&botedit=release`, "dark");
  await noLabel(page);
  await hero(page).getByRole("button", { name: "Add a label to Otto" }).click();
  const label = page.getByRole("textbox", { name: "Otto's label" });
  await label.fill("Backups");
  await label.press("Enter");
  await holdFrames(page);
  await answerLabel(page, "Backups");
  await expect(
    hero(page).getByRole("button", { name: "Change Otto's label, Backups" }),
  ).toBeVisible();
}

for (const size of [WIDE, PHONE]) {
  test.describe(`bot edit ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    test('F-039: on admin an empty label reads "Add a label" in grey under the name', async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "dark");
      await noLabel(page);
      await expect(hero(page).getByRole("button", { name: "Add a label to Otto" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-edit-hero-admin-dark-${size.name}.png`);
    });

    test("F-038: the name as a field in the Work pane", async ({ page }) => {
      await openFixture(page, ADMIN, "dark");
      await hero(page).getByRole("button", { name: "Otto. Rename" }).click();
      await expect(page.getByRole("textbox", { name: "Rename Otto" })).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-edit-name-field-dark-${size.name}.png`);
    });

    test("F-039: the label as a field in the Work pane", async ({ page }) => {
      await openFixture(page, ADMIN, "dark");
      await hero(page)
        .getByRole("button", { name: /^Change Otto's label/ })
        .click();
      await expect(page.getByRole("textbox", { name: "Otto's label" })).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-edit-label-field-dark-${size.name}.png`);
    });

    test("F-038: a name the gateway refused stays in the field with the reason", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&botedit=refused`, "dark");
      await hero(page).getByRole("button", { name: "Otto. Rename" }).click();
      const field = page.getByRole("textbox", { name: "Rename Otto" });
      await field.fill("Otto the Second");
      await field.press("Enter");
      await expect(hero(page).getByRole("alert")).toHaveText(
        "agents.update: INVALID_REQUEST (a gateway's own words)",
      );
      await expect(field).toHaveValue("Otto the Second");
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-edit-refused-dark-${size.name}.png`);
    });

    test("F-039: a label changed elsewhere while the person typed is said, and their text kept", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&botedit=elsewhere`, "dark");
      await hero(page)
        .getByRole("button", { name: /^Change Otto's label/ })
        .click();
      const field = page.getByRole("textbox", { name: "Otto's label" });
      await field.fill("Backups");
      await field.press("Enter");
      await expect(hero(page).getByRole("alert")).toHaveText(
        "The label was changed elsewhere to Writing. Press Enter to use yours.",
      );
      await expect(field).toHaveValue("Backups");
      // Not a refusal: the field keeps its focus colour.
      await expect(field).not.toHaveAttribute("data-refused");
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-edit-label-elsewhere-dark-${size.name}.png`);
    });

    test("F-038: below admin the name and label are text, with the reason behind an i", async ({
      page,
    }) => {
      await openFixture(page, BELOW, "dark");
      await expect(hero(page).getByRole("button", { name: "Otto. Rename" })).toHaveCount(0);
      const info = hero(page).getByRole("button", { name: "About changing Otto's name" });
      await info.click();
      await expect(hero(page).getByRole("note")).toHaveText(
        "Changing Otto's name and label needs admin access.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-edit-below-admin-dark-${size.name}.png`);
    });
  });
}

test.describe("bot edit 1440 dark: the sidebar", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-026: double-clicking a bot's name makes it a field in its row", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, "dark");
    await renameInRow(page, "Pip");
    const field = page.getByRole("textbox", { name: "Rename Pip" });
    await expect(field).toBeFocused();
    await settle(page);
    await expect(page).toHaveScreenshot("bot-edit-rail-field-dark-1440.png");
  });
});

test.describe("bot edit behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-026: in the sidebar Enter saves through the one rename path, held to the name the field opened on, and the row shows the name", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, "dark");
    await renameInRow(page, "Pip");
    const field = page.getByRole("textbox", { name: "Rename Pip" });
    await field.fill("  Pip   the Planner ");
    await field.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(row(page, "Pip the Planner")).toBeVisible();
    expect(await sent(page, "renameBot")).toEqual([
      expect.objectContaining({ botId: "pip", name: "Pip the Planner", seen: "Pip" }),
    ]);
    // Focus goes back to the row it was opened from.
    await expect(row(page, "Pip the Planner")).toBeFocused();
  });

  test("F-026: Escape leaves the name as it was and sends nothing; an unchanged name sends nothing", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, "dark");
    await renameInRow(page, "Pip");
    const field = page.getByRole("textbox", { name: "Rename Pip" });
    await field.fill("Something else");
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(row(page, "Pip")).toBeVisible();
    await renameInRow(page, "Pip");
    await page.getByRole("textbox", { name: "Rename Pip" }).press("Enter");
    expect(await sent(page, "renameBot")).toEqual([]);
  });

  test("F-026: a click away saves, as a task's title does", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, "dark");
    await renameInRow(page, "Pip");
    await page.getByRole("textbox", { name: "Rename Pip" }).fill("Pipkin");
    await page.locator(".composer-input").click();
    await expect(row(page, "Pipkin")).toBeVisible();
    expect(await sent(page, "renameBot")).toHaveLength(1);
  });

  test("F-026: below admin a double-click doesn't open a field", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`, "dark");
    await renameInRow(page, "Pip");
    await expect(page.getByRole("textbox", { name: "Rename Pip" })).toHaveCount(0);
  });

  test("F-038: renamed elsewhere while the person typed: said, their name kept, and Enter again sends it over the new name", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&botedit=elsewhere`, "dark");
    await hero(page).getByRole("button", { name: "Otto. Rename" }).click();
    // The field's name follows the bot's, which another writer changes meanwhile.
    const field = page.getByTestId("work-name-field").getByRole("textbox");
    await field.fill("Otto Prime");
    await field.press("Enter");
    await expect(hero(page).getByRole("alert")).toHaveText(
      "Otto was renamed to Juniper Two elsewhere. Press Enter to use yours.",
    );
    await expect(field).toHaveValue("Otto Prime");
    await field.press("Enter");
    await expect(hero(page).getByRole("button", { name: "Otto Prime. Rename" })).toBeVisible();
    const renames = await sent(page, "renameBot");
    expect(renames.map((each) => each.seen)).toEqual(["Otto", "Juniper Two"]);
  });

  test("F-038: a name being saved keeps its field, read-only and busy, until the gateway answers", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&botedit=hold`, "dark");
    await hero(page).getByRole("button", { name: "Otto. Rename" }).click();
    const field = page.getByRole("textbox", { name: "Rename Otto" });
    await field.fill("Otto Prime");
    await field.press("Enter");
    await expect(field).toHaveAttribute("aria-busy", "true");
    await expect(field).toHaveAttribute("readonly", "");
    await expect(page.getByTestId("work-name-field").getByRole("status")).toHaveText("Saving…");
  });

  test("F-026: an emptied name isn't sent: the field says a bot needs a name, and Escape puts the name back", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, "dark");
    await renameInRow(page, "Pip");
    const field = page.getByRole("textbox", { name: "Rename Pip" });
    await field.fill("   ");
    await field.press("Enter");
    await expect(page.getByTestId("bot-rename").getByRole("alert")).toHaveText(
      "A bot needs a name.",
    );
    await field.press("Escape");
    await expect(row(page, "Pip")).toBeVisible();
    expect(await sent(page, "renameBot")).toEqual([]);
  });

  test("F-039: a label added and taken away, each announced, with the label line held to what the field opened on", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    await noLabel(page);
    await hero(page).getByRole("button", { name: "Add a label to Otto" }).click();
    const field = page.getByRole("textbox", { name: "Otto's label" });
    await expect(field).toHaveAttribute("placeholder", "Add a label");
    await field.fill("Backups");
    await field.press("Enter");
    const labelled = hero(page).getByRole("button", { name: "Change Otto's label, Backups" });
    await expect(labelled).toBeFocused();
    await labelled.click();
    await page.getByRole("textbox", { name: "Otto's label" }).fill("");
    await page.getByRole("textbox", { name: "Otto's label" }).press("Enter");
    await expect(hero(page).getByRole("button", { name: "Add a label to Otto" })).toBeVisible();
    expect((await sent(page, "setBotLabel")).map(({ label, seen }) => ({ label, seen }))).toEqual([
      { label: "Backups", seen: null },
      { label: "", seen: "Backups" },
    ]);
  });

  test("F-038: with no bot list read on the live connection, the name and label are text, with no reason given and no field", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    await staleList(page);
    await expect(hero(page).getByRole("heading", { name: "Otto" })).toBeVisible();
    await expect(hero(page).getByRole("button", { name: "Otto. Rename" })).toHaveCount(0);
    await expect(hero(page).getByRole("button", { name: /label/ })).toHaveCount(0);
    await expect(hero(page).getByRole("button", { name: /^About/ })).toHaveCount(0);
    await row(page, "Otto").locator(".bot-name").dblclick();
    await expect(page.getByRole("textbox", { name: "Rename Otto" })).toHaveCount(0);
  });

  test("F-026: a field open when the bot list's read stops being the live one sends nothing and says the connection changed", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    await hero(page)
      .getByRole("button", { name: /^Change Otto's label/ })
      .click();
    const field = page.getByRole("textbox", { name: "Otto's label" });
    await field.fill("Backups");
    await staleList(page);
    await field.press("Enter");
    await expect(hero(page).getByRole("alert")).toHaveText(
      "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
    );
    expect(await sent(page, "setBotLabel")).toEqual([]);
  });

  test("F-039: a held Enter is one press: after a change made elsewhere, sending over it takes a second press of its own", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&botedit=elsewhere`, "dark");
    await hero(page)
      .getByRole("button", { name: /^Change Otto's label/ })
      .click();
    const field = page.getByRole("textbox", { name: "Otto's label" });
    await field.fill("Backups");
    await page.keyboard.down("Enter");
    await expect(hero(page).getByRole("alert")).toContainText("changed elsewhere to Writing");
    // The key still held: its repeats submit nothing.
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    expect(await sent(page, "setBotLabel")).toHaveLength(1);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await sent(page, "setBotLabel")).length).toBe(2);
  });

  test("F-038: the name is reached by keyboard and Escape returns focus to its button", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const name = hero(page).getByRole("button", { name: "Otto. Rename" });
    await name.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Rename Otto" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(name).toBeFocused();
    expect(await sent(page, "renameBot")).toEqual([]);
  });
});

// Saves that land late (#2678): each answer, and the focus a closed field queues, held by the test.
for (const size of [WIDE, PHONE]) {
  test.describe(`bot edit ${size.name} dark: saves that land late`, () => {
    test.use(contextFor(size, "dark"));

    test("F-038: a label saved while the name is being typed leaves the name's field open, with its text and the focus", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&botedit=release`, "dark");
      await noLabel(page);
      await hero(page).getByRole("button", { name: "Add a label to Otto" }).click();
      const label = page.getByRole("textbox", { name: "Otto's label" });
      await label.fill("Backups");
      await label.press("Enter");
      await expect(label).toHaveAttribute("aria-busy", "true");
      await hero(page).getByRole("button", { name: "Otto. Rename" }).click();
      const field = page.getByRole("textbox", { name: "Rename Otto" });
      await field.fill("Otto Prime");
      await answerLabel(page, "Backups");
      await expect(
        hero(page).getByRole("button", { name: "Change Otto's label, Backups" }),
      ).toBeVisible();
      await settle(page);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("Otto Prime");
      expect(await sent(page, "renameBot")).toEqual([]);
    });

    test("F-038: Rename opened before a saved label's focus comes back keeps the typed name and the focus, and sends no rename", async ({
      page,
    }) => {
      await labelSavedFocusHeld(page);
      await hero(page).getByRole("button", { name: "Otto. Rename" }).click();
      const field = page.getByRole("textbox", { name: "Rename Otto" });
      await field.fill("Otto Prime");
      await releaseFrames(page);
      await settle(page);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("Otto Prime");
      expect(await sent(page, "renameBot")).toEqual([]);
    });

    test("F-039: a control focused before a saved label's focus comes back keeps the focus", async ({
      page,
    }) => {
      await labelSavedFocusHeld(page);
      const close = page
        .getByTestId("work-panel")
        .getByRole("button", { name: "Close work panel" });
      await close.focus();
      await releaseFrames(page);
      await settle(page);
      await expect(close).toBeFocused();
    });

    for (const refusedFirst of [true, false])
      test(`F-039: a label left by Escape while saving and refused ${refusedFirst ? "before" : "after"} the next label saves: the next is saved, its field closes, nothing more is sent`, async ({
        page,
      }) => {
        await openFixture(page, `${ADMIN}&botedit=release`, "dark");
        await noLabel(page);
        const add = hero(page).getByRole("button", { name: "Add a label to Otto" });
        const field = page.getByRole("textbox", { name: "Otto's label" });
        await add.click();
        await field.fill("Backups");
        await field.press("Enter");
        await expect(field).toHaveAttribute("aria-busy", "true");
        await field.press("Escape");
        await expect(field).toHaveCount(0);
        await add.click();
        await field.fill("Research help");
        await field.press("Enter");
        await expect(field).toHaveAttribute("aria-busy", "true");
        if (refusedFirst) await answerLabel(page, "Backups", true);
        await answerLabel(page, "Research help");
        if (!refusedFirst) await answerLabel(page, "Backups", true);
        const saved = hero(page).getByRole("button", {
          name: "Change Otto's label, Research help",
        });
        await expect(saved).toBeVisible();
        await expect(field).toHaveCount(0);
        await settle(page);
        await expect(saved).toBeFocused();
        expect(
          (await sent(page, "setBotLabel")).map(({ label, seen }) => ({ label, seen })),
        ).toEqual([
          { label: "Backups", seen: null },
          { label: "Research help", seen: null },
        ]);
      });
  });
}

/** The Work drawer (a 1100 px window) opened by keyboard, focus on its Close. */
async function openDrawer(page: Page) {
  await page.getByRole("button", { name: "Show work panel" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Close work panel" }).last()).toBeFocused();
}
/** What holds focus: its name, else its role. */
const focusName = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    return active.getAttribute("aria-label") ?? active.getAttribute("role") ?? active.tagName;
  });

test.describe("the Work drawer and Escape", () => {
  test.use({ viewport: { width: 1100, height: 700 } });

  for (const [access, controls] of [
    [
      "admin",
      [
        "Change Otto's picture",
        "Otto. Rename",
        "Change Otto's label, home server operations",
        "tab",
        "About this task's model",
        "Model: dev-1",
        "Effort: Medium",
      ],
    ],
    ["read", ["About changing Otto's name", "tab", "About this task's model"]],
  ] as const) {
    test(`Escape closes the nearest thing open: from each control of the drawer's top and Details, the drawer, after the card of an i that focus opened (${access})`, async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=${access}&taskmodel=set`, "dark");
      const shell = page.locator(".shell");
      if ((await shell.getAttribute("data-panel")) === "open") await page.keyboard.press("Escape");
      const reached: string[] = [];
      // Every stop Tab reaches, until it comes round to Close again.
      for (let stops = 1; stops < 20; stops += 1) {
        await openDrawer(page);
        for (let i = 0; i < stops; i += 1) await page.keyboard.press("Tab");
        const name = await focusName(page);
        if (name === "Close work panel") break;
        reached.push(name);
        // An "i" opens its card on focus (F-613): the first Escape puts the card away only.
        const active = page.locator(":focus");
        if ((await active.getAttribute("aria-expanded")) === "true" && name.startsWith("About ")) {
          await page.keyboard.press("Escape");
          await expect(active, `the card of ${name}`).toHaveAttribute("aria-expanded", "false");
          await expect(shell, `the drawer, after the card of ${name}`).toHaveAttribute(
            "data-panel",
            "open",
          );
        }
        await page.keyboard.press("Escape");
        await expect(shell, `Escape from ${name}`).toHaveAttribute("data-panel", "closed");
        await expect(page.getByRole("button", { name: "Show work panel" })).toBeFocused();
      }
      expect(reached).toEqual(expect.arrayContaining([...controls]));
    });
  }

  test("a card opened by pressing its i is closed by the first Escape, the drawer by the next", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=read&taskmodel=set`, "dark");
    const shell = page.locator(".shell");
    if ((await shell.getAttribute("data-panel")) === "open") await page.keyboard.press("Escape");
    await openDrawer(page);
    await page.getByRole("button", { name: "About this task's model" }).press("Enter");
    const card = page.locator("#task-model-info");
    await expect(card).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(shell).toHaveAttribute("data-panel", "open");
    await page.keyboard.press("Escape");
    await expect(shell).toHaveAttribute("data-panel", "closed");
  });
});
