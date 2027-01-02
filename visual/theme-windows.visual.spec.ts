// Two windows of the app on one device, as two pages of one browser, which share storage and hear
// each other's changes to it: a theme the designer makes in one, and then refines, is painted in
// the other without opening it again; and a change storage refuses applies in its window for the
// session and says so, and the other window hears of it only once a change is kept. No pictures:
// what a person sees here is the theme designer's and the gallery's own.
import { fullDesign, interfaceDesign } from "../packages/ui/test/studio-design.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`;

const MIDNIGHT = {
  ...fullDesign,
  name: "Midnight Gold",
  light: {
    background: "#f7f3ea",
    sidebar: "#ece4d3",
    accent: "#9a6b12",
    messages: "#e8dcc0",
    text: "#1d2433",
    secondary: "#53689c",
  },
  dark: {
    background: "#101828",
    sidebar: "#0b1220",
    accent: "#d4a84b",
    messages: "#26334d",
    text: "#f2ede1",
    secondary: "#7d93c7",
  },
};

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  return settings;
}

const answer = (page: Page, value: unknown) =>
  page.evaluate(
    (given) =>
      (
        window as unknown as { clawtrateDesigner: { answer(value: unknown): void } }
      ).clawtrateDesigner.answer(given),
    value,
  );

/** The theme painted: its id, and the tokens a refinement of the sidebar and the page change. */
const painted = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    return {
      palette: root.dataset.palette,
      bg: style.getPropertyValue("--bg"),
      rail: style.getPropertyValue("--bg-rail"),
      accent: style.getPropertyValue("--accent"),
    };
  });

/** Storage refuses every write in `page`, as when it is full; `allow` puts it right again. */
const refuse = (page: Page) =>
  page.evaluate(() => {
    const own = Storage.prototype.setItem;
    (window as unknown as { setItem: typeof own }).setItem = own;
    Storage.prototype.setItem = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
  });
const allow = (page: Page) =>
  page.evaluate(() => {
    Storage.prototype.setItem = (window as unknown as { setItem: Storage["setItem"] }).setItem;
  });

test.describe("F-786: two windows on one device", () => {
  test.use(contextFor(WIDE, "dark"));

  test("a theme made and refined in one window is painted in the other without opening it again", async ({
    page,
  }) => {
    const other = await page.context().newPage();
    await openFixture(page, SCENE);
    await openFixture(other, SCENE);
    const before = await painted(other);
    expect(before.palette).toBe("clawtrate");
    // Gone if the other window loads again.
    await other.evaluate(() => ((window as unknown as { held: boolean }).held = true));

    await appearance(page);
    const card = page.getByRole("region", { name: "Studio", exact: true });
    const box = card.getByRole("textbox", { name: "Describe a theme" });
    await box.fill("midnight blue with soft gold accents");
    await box.press("Enter");
    await answer(page, MIDNIGHT);
    await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
    const made = await painted(page);
    expect(made.palette).toMatch(/^custom-[0-9a-f]{16}$/);
    await expect.poll(() => painted(other)).toEqual(made);

    await box.fill("a darker sidebar");
    await box.press("Enter");
    await answer(page, {
      ...MIDNIGHT,
      ...interfaceDesign,
      art: undefined,
      dark: { ...MIDNIGHT.dark, sidebar: "#05080f" },
    });
    await expect(card.getByText("Updated and saved Midnight Gold.")).toBeVisible();
    const refined = await painted(page);
    expect(refined.rail).not.toBe(made.rail);
    await expect.poll(() => painted(other)).toEqual(refined);
    // The other window was never opened again: what it holds in memory is still there.
    expect(await other.evaluate(() => (window as unknown as { held?: boolean }).held)).toBe(true);
    await other.close();
  });

  test("a theme picked when storage refuses it applies for this session, and the next kept change keeps it", async ({
    page,
  }) => {
    const other = await page.context().newPage();
    await openFixture(page, SCENE);
    await openFixture(other, SCENE);
    const settings = await appearance(page);
    await refuse(page);
    await settings.locator('.ap-card[data-theme-id="ocean"] .ap-choose').click();
    const notice = page.locator(".ap-notice");
    await expect(notice).toHaveText(
      "Changes last for this session. Export a theme to keep a copy.",
    );
    // Not a success: no check mark.
    await expect(notice.locator("svg")).toHaveCount(0);
    expect((await painted(page)).palette).toBe("ocean");
    await expect(settings.locator('.ap-card[data-theme-id="ocean"] .ap-choose')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The other window never hears of it.
    expect((await painted(other)).palette).toBe("clawtrate");

    // Storage works again: the next change is kept, and the other window follows it.
    await allow(page);
    await settings.locator('.ap-card[data-theme-id="ember"] .ap-choose').click();
    await expect.poll(async () => (await painted(other)).palette).toBe("ember");
    await other.close();
  });

  test("a theme made when storage refuses it is not counted or marked as saved until a change is kept", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await refuse(page);
    const card = page.getByRole("region", { name: "Studio", exact: true });
    const box = card.getByRole("textbox", { name: "Describe a theme" });
    await box.fill("midnight blue with soft gold accents");
    await box.press("Enter");
    await answer(page, MIDNIGHT);
    await expect(card.getByText("Created Midnight Gold for this session.")).toBeVisible();
    const made = settings.locator(".ap-card", { hasText: "Midnight Gold" });
    await expect(made.locator(".ap-choose")).toHaveAttribute("aria-pressed", "true");
    await expect(settings.getByRole("button", { name: "Saved themes" })).toHaveCount(0);
    await expect(made.getByRole("img", { name: "Saved theme" })).toHaveCount(0);

    await allow(page);
    await settings.getByRole("radio", { name: "Neutral" }).click();
    await expect(settings.getByRole("button", { name: "Saved themes" })).toHaveText("1 saved");
    await expect(made.getByRole("img", { name: "Saved theme" })).toHaveCount(1);
  });

  test("a /theme Undo that lasts for this session is said quietly in the Studio reply", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&designer=on`,
    );
    await refuse(page);
    const field = page.getByTestId("composer-input");
    await field.fill("/theme midnight blue with soft gold accents");
    await field.press("Enter");
    await answer(page, MIDNIGHT);
    const saved = page.getByTestId("theme-saved");
    await expect(saved).toContainText("Created Midnight Gold for this session.");
    await saved.getByRole("button", { name: "Undo creating Midnight Gold" }).click();
    const line = page.getByTestId("theme-line");
    await expect(line).toHaveText("Changes last for this session. Export a theme to keep a copy.");
    // Session-only changes are an ordinary status in the reply.
    await expect(line).not.toHaveAttribute("data-tone", /.+/);
    await expect(line.getByRole("status")).toHaveCount(1);
    await expect(page.getByRole("alert").filter({ hasText: "this session" })).toHaveCount(0);
  });

  const act = async (where: Page, name: string, action: string) => {
    await where.getByRole("button", { name: `Options for ${name}`, exact: true }).click();
    await where.getByRole("menuitem", { name: action, exact: true }).click();
  };

  test("#7239: Undo names the restored theme when another window reused its name", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await act(page, "Ocean", "Duplicate");
    await act(page, "Ocean copy", "Delete theme");
    const removed = settings.locator(".ap-notice").filter({ hasText: "Removed Ocean copy" });
    await removed.hover();

    const other = await page.context().newPage();
    await openFixture(other, SCENE);
    await appearance(other);
    await act(other, "Ocean", "Duplicate");
    const copy = settings.getByRole("button", { name: "Use Ocean copy", exact: true });
    await expect(copy).toHaveAttribute("aria-pressed", "true");
    await other.close();

    await removed.getByRole("button", { name: "Undo" }).click();
    await expect(settings.locator(".ap-notice")).toHaveText("Ocean copy 2 restored");
    await expect(copy).toHaveAttribute("aria-pressed", "true");
    await expect(settings.getByRole("button", { name: "Use Ocean copy 2" })).toBeVisible();
  });

  test("a full gallery keeps the Studio draft and a blocked Undo through the next deletion", async ({
    page,
  }) => {
    await page.addInitScript((dark) => {
      const colors = {
        ...dark,
        raised: "#101828",
        muted: "#aaaaaa",
        warning: "#ffcc00",
        error: "#ff4455",
      };
      const themes = Array.from({ length: 200 }, (_, i) => ({
        id: `custom-${String(i).padStart(16, "0")}`,
        name: `Sky ${i + 1}`,
        light: colors,
        dark: colors,
        scene: "aurora",
      }));
      localStorage.setItem("clawtrate.saved-themes", JSON.stringify(themes));
    }, MIDNIGHT.dark);
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    const count = settings.getByRole("button", { name: "Saved themes" });
    await expect(count).toHaveText("200 saved");
    const visibleArt = settings.locator(".ap-postcard canvas");
    await expect(visibleArt.first()).toBeVisible();
    expect(await visibleArt.count()).toBeLessThan(40);
    const last = settings.getByRole("button", { name: "Use Sky 200", exact: true });
    await last.scrollIntoViewIfNeeded();
    // Scrolled to, it is drawn with every card now in view, together: work that takes the runner's
    // time. So it waits for the canvas the app marks once drawn, as long as the test may run.
    await last.locator("canvas[data-scene]").waitFor();
    await expect(last.locator("canvas")).toHaveAttribute("data-scene", "aurora");
    expect(await visibleArt.count()).toBeLessThan(40);
    const card = page.getByRole("region", { name: "Studio", exact: true });
    const box = card.getByRole("textbox", { name: "Describe a theme" });
    await box.fill("blue and gold");
    await box.press("Enter");
    await answer(page, MIDNIGHT);
    const limit =
      "you already have 200 themes, the most Clawtrate keeps. Delete one, then try again.";
    await expect(card.getByRole("alert")).toHaveText(`Couldn't save Midnight Gold: ${limit}`);
    await expect(box).toHaveValue("blue and gold");
    await expect(box).toBeEditable();
    await settings.getByRole("button", { name: "Import theme" }).click();
    const dialog = page.getByRole("dialog", { name: "Import theme" });
    const text = dialog.getByRole("textbox", { name: "Theme JSON" });
    const edited = JSON.stringify({
      version: 1,
      name: "Sky 201",
      colors: { accent: "#abc" },
      scene: "aurora",
    });
    await text.fill(edited);
    await dialog.getByRole("button", { name: "Import and apply" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(`Couldn't save Sky 201: ${limit}`);
    await expect(text).toHaveValue(edited);
    await expect(text).toBeEditable();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(count).toHaveText("200 saved");
    await act(page, "Sky 1", "Duplicate");
    await expect(settings.locator(".ap-notice")).toHaveText(`Couldn't save Sky 1 copy: ${limit}`);
    await act(page, "Sky 1", "Delete theme");
    // The delete's notice times out by itself (#3360). The pointer rests on it, as a person's
    // would, which holds it while the other window loads and changes the gallery (#3389).
    const removed = settings.locator(".ap-notice").filter({ hasText: "Removed Sky 1" });
    const undo = removed.getByRole("button", { name: "Undo" });
    await expect(undo).toBeVisible();
    await removed.hover();
    await expect(count).toHaveText("199 saved");
    const other = await page.context().newPage();
    await openFixture(other, SCENE);
    await appearance(other);
    await act(other, "Sky 2", "Duplicate");
    await expect(count).toHaveText("200 saved");
    await other.close();
    await undo.click();
    const blocked = settings
      .locator(".ap-notice")
      .filter({ hasText: `Couldn't bring back Sky 1: ${limit}` });
    await expect(blocked).toBeVisible();
    // The refused Undo's notice times out too: the pointer holds it, and Sky 3 is deleted from
    // the keyboard so the pointer stays.
    await blocked.hover();
    await settings.getByRole("button", { name: "Options for Sky 3", exact: true }).focus();
    await page.keyboard.press("Enter");
    const remove = page.getByRole("menuitem", { name: "Delete theme", exact: true });
    await remove.focus();
    await page.keyboard.press("Enter");
    await expect(settings.getByRole("button", { name: "Use Sky 3", exact: true })).toHaveCount(0);
    // Sky 3's notice joins below and moves the blocked one up from under the pointer: once it is
    // drawn, the pointer rests on the blocked one again.
    await expect(settings.locator(".ap-notice").filter({ hasText: "Removed Sky 3" })).toBeVisible();
    await blocked.hover();
    await blocked.getByRole("button", { name: "Undo" }).click();
    await expect(settings.getByRole("button", { name: "Use Sky 1", exact: true })).toBeVisible();
    await expect(count).toHaveText("200 saved");
  });
});
