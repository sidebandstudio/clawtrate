// Light-mode fields inside cards and usage meter tracks (#2920): a field inside a settings card
// or budget form stays distinct from its card with full-contrast text, and a usage bar's track
// shows on its card even at 0. Dark mode stays unchanged.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  picture,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const GENERAL = "scene=main&notify=quiet";
const FIELDS = {
  General: ["turn-limit"],
  Notifications: ["quiet-hours-from", "quiet-hours-to"],
} as const;
// The gateway's Usage, a bar a window; the engine's Your plan draws the same bar, one a plan.
const USAGE = "gateway=on&scene=main&plimit=words";
const BUDGET =
  "gateway=on&scene=main&panel=open&tab=settings&access=admin&bot=otto&uview=usage&budget=invalid";

/** General, or Notifications, whose fields stand on their cards. */
async function openPage(page: Page, theme: "light" | "dark", name: "General" | "Notifications") {
  await openFixture(page, GENERAL, theme);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name, exact: true }).click();
  for (const field of FIELDS[name]) await expect(settings.getByTestId(field)).toBeVisible();
  await settle(page);
  return settings;
}

async function openUsage(page: Page, theme: "light" | "dark", query = USAGE) {
  await openFixture(page, query, theme);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Usage", exact: true }).click();
  await expect(settings.locator(".c-meter-bar").first()).toBeVisible();
  await settle(page);
  return settings;
}

async function openBudget(page: Page, theme: "light" | "dark") {
  await openFixture(page, BUDGET, theme);
  const field = page.getByTestId("budget-tokens");
  await expect(field).toBeVisible();
  // Blur the auto-focused field so the check and picture inspect it at rest.
  await field.evaluate((el) => (el as HTMLElement).blur());
  return page;
}

type FieldCheck = {
  testId: string;
  fieldBg: string;
  cardBg: string;
  textColor: string;
  expectedText: string;
};

/** Inspects every visible `.input` inside a card: its landed fill, its card's landed fill, and its text colour. */
async function measureCardFields(page: Page): Promise<FieldCheck[]> {
  return page.evaluate(() => {
    const context = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true })!;
    const landed = (element: Element) => {
      const chain: Element[] = [];
      for (let each: Element | null = element; each; each = each.parentElement) chain.unshift(each);
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 1, 1);
      for (const each of chain) {
        context.fillStyle = getComputedStyle(each).backgroundColor;
        context.fillRect(0, 0, 1, 1);
      }
      return context.getImageData(0, 0, 1, 1).data.join(",");
    };
    const probe = document.createElement("span");
    probe.style.color = "var(--text)";
    document.body.append(probe);
    const expectedText = getComputedStyle(probe).color;
    probe.remove();

    const results: FieldCheck[] = [];
    for (const input of document.querySelectorAll<HTMLElement>(
      ".facts .input, .settings-card .input, .sp-card .input, .c-form .input, .c-budget-card .input",
    )) {
      if (!input.checkVisibility({ visibilityProperty: true })) continue;
      const card = input.closest(".c-form, .c-budget-card, .settings-card, .sp-card, .facts");
      if (!card) continue;
      results.push({
        testId: input.getAttribute("data-testid") ?? input.id ?? input.tagName,
        fieldBg: landed(input),
        cardBg: landed(card),
        textColor: getComputedStyle(input).color,
        expectedText,
      });
    }
    return results;
  });
}

type TrackCheck = {
  label: string;
  zeroBot: boolean;
  trackBg: string;
  cardBg: string;
  width: number;
  height: number;
};

/** Inspects every visible `.c-meter-bar` inside a card: its landed fill, its card's landed fill, and its box. */
async function measureMeterTracks(page: Page): Promise<TrackCheck[]> {
  return page.evaluate(() => {
    const context = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true })!;
    const landed = (element: Element) => {
      const chain: Element[] = [];
      for (let each: Element | null = element; each; each = each.parentElement) chain.unshift(each);
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 1, 1);
      for (const each of chain) {
        context.fillStyle = getComputedStyle(each).backgroundColor;
        context.fillRect(0, 0, 1, 1);
      }
      return context.getImageData(0, 0, 1, 1).data.join(",");
    };

    const results: TrackCheck[] = [];
    for (const bar of document.querySelectorAll<HTMLElement>(".c-meter-bar")) {
      if (!bar.checkVisibility({ visibilityProperty: true })) continue;
      const card = bar.closest(".c-bars, .c-budget-card, .settings-card, .facts");
      if (!card) continue;
      const box = bar.getBoundingClientRect();
      results.push({
        label: bar.getAttribute("aria-label") ?? bar.parentElement?.textContent?.trim() ?? "bar",
        zeroBot:
          bar.closest('[data-testid="usage-bots"]') !== null &&
          bar.nextElementSibling?.textContent === "0 tokens",
        trackBg: landed(bar),
        cardBg: landed(card),
        width: box.width,
        height: box.height,
      });
    }
    return results;
  });
}

test.describe("light mode fields and usage meter tracks (#2920)", () => {
  test.use(contextFor(WIDE, "light"));

  test("General's and Notifications' fields in light mode differ from their card and keep full-contrast text", async ({
    page,
  }) => {
    for (const name of ["General", "Notifications"] as const) {
      await openPage(page, "light", name);
      const fields = await measureCardFields(page);
      expect(fields.map((f) => f.testId)).toEqual(FIELDS[name]);
      for (const field of fields) {
        expect(field.fieldBg, `${field.testId} fill differs from card`).not.toBe(field.cardBg);
        expect(field.textColor, `${field.testId} keeps full-contrast text`).toBe(
          field.expectedText,
        );
      }
    }
  });

  test("Usage meter tracks in light mode differ from their card, including at zero", async ({
    page,
  }) => {
    await openUsage(page, "light");
    const limitTracks = await measureMeterTracks(page);
    expect(limitTracks.length).toBeGreaterThanOrEqual(4);
    for (const track of limitTracks) {
      expect(track.width, `${track.label} width`).toBeGreaterThan(0);
      expect(track.height, `${track.label} height`).toBeGreaterThan(0);
      expect(track.trackBg, `${track.label} track fill differs from card`).not.toBe(track.cardBg);
    }
    // Gateway Usage also renders 0-token bars in By bot; each empty track stays visible on its card.
    await openUsage(page, "light", "gateway=on&scene=main&access=write&plimit=words");
    // Provider limits can appear before the usage report supplies the bot rows.
    await expect(page.getByTestId("usage-bots")).toBeVisible();
    const allTracks = await measureMeterTracks(page);
    expect(allTracks.filter((track) => track.zeroBot)).toHaveLength(2);
    for (const track of allTracks) {
      expect(track.width, `${track.label} width`).toBeGreaterThan(0);
      expect(track.height, `${track.label} height`).toBeGreaterThan(0);
      expect(track.trackBg, `${track.label} track fill differs from card`).not.toBe(track.cardBg);
    }
  });

  test("Bot budget field in light mode differs from its card and keeps full-contrast text", async ({
    page,
  }) => {
    await openBudget(page, "light");
    const fields = await measureCardFields(page);
    expect(fields.map((f) => f.testId)).toEqual(["budget-tokens"]);
    for (const field of fields) {
      expect(field.fieldBg, `${field.testId} fill differs from card`).not.toBe(field.cardBg);
      expect(field.textColor, `${field.testId} keeps full-contrast text`).toBe(field.expectedText);
    }
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`light fields records ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test(`General in light at ${size.name}`, async ({ page }) => {
      await openPage(page, "light", "General");
      await picture(page, `light-fields-general-light-${size.name}.png`);
    });

    test(`#4654: Notifications in light at ${size.name}`, async ({ page }) => {
      await openPage(page, "light", "Notifications");
      await picture(page, `light-fields-notifications-light-${size.name}.png`);
    });

    test(`Usage in light at ${size.name}`, async ({ page }) => {
      await openUsage(page, "light");
      await picture(page, `light-fields-usage-light-${size.name}.png`);
    });

    test(`Bot budget in light at ${size.name}`, async ({ page }) => {
      await openBudget(page, "light");
      await settle(page);
      await picture(page, `light-fields-budget-light-${size.name}.png`);
    });
  });
}

test.describe("dark fields unchanged", () => {
  test.use(contextFor(WIDE, "dark"));

  test("General in dark stays unchanged at 1440", async ({ page }) => {
    for (const name of ["Notifications", "General"] as const) {
      await openPage(page, "dark", name);
      const fields = await measureCardFields(page);
      expect(fields.map((f) => f.testId)).toEqual(FIELDS[name]);
      for (const field of fields) {
        // Each is a lighter box in its card: the reply limit's (#4658) and quiet hours' (#5506).
        expect(field.fieldBg, `${field.testId} is lighter than its card`).toBe("44,45,47,255");
        expect(field.cardBg, `${field.testId} dark card stays #1f2022`).toBe("31,32,34,255");
      }
    }
    await picture(page, "light-fields-general-dark-1440.png");
  });
});
