// Apps on the desktop (#6634): the sidebar's rows, the library, an app open in the main pane with
// its bot's chat, a design waiting, and what is asked before an app is made, shared or deleted.
// The fixture's apps are made up (apps/desktop/src/fixture/app-lists.ts).
import { test, type Page } from "@playwright/test";
import { composer, edit, rail, setState, surface, view } from "./apps-helpers.ts";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";

type Scene = {
  name: string;
  query: string;
  /** Drawn in every size and both themes; the rest at 1440 and on a phone, dark. */
  everywhere?: true;
  ready: (page: Page, phone: boolean) => Promise<void>;
};

async function library(page: Page, phone: boolean) {
  if (phone) await page.getByRole("button", { name: "Back to bots" }).click();
  await rail(page).getByRole("button", { name: "Apps", exact: true }).click();
  await expect(view(page)).toBeVisible();
}
const open = (name: string) => async (page: Page, phone: boolean) => {
  if (phone) await page.getByRole("button", { name: "Back to bots" }).click();
  await rail(page).getByRole("button", { name }).first().click();
  await drawn(page);
};
/** Workouts has its records and its chart. */
const drawn = (page: Page) =>
  expect(
    surface(page)
      .filter({ visible: true })
      .frameLocator("iframe")
      .getByRole("img", { name: /^Squat, one-rep/ }),
  ).toBeVisible();
const openMenu = async (page: Page, name: string) => {
  await view(page)
    .getByRole("button", { name: `More for ${name}` })
    .click();
  await expect(page.getByRole("menu")).toBeVisible();
};

const SCENES: Scene[] = [
  { name: "empty", query: "apps=none", everywhere: true, ready: library },
  { name: "library", query: "apps=some", everywhere: true, ready: library },
  { name: "open", query: "apps=some", everywhere: true, ready: open("Workouts") },
  { name: "offered", query: "apps=proposed", everywhere: true, ready: open("Workouts") },
  {
    name: "chat",
    query: "apps=some",
    everywhere: true,
    ready: async (page, phone) => {
      await open("Workouts")(page, phone);
      await edit(page).click();
      await expect(composer(page)).toBeFocused();
      await expect(page.locator(".bot-chats[inert] .task")).toHaveCount(0);
    },
  },
  { name: "many", query: "apps=many", ready: library },
  { name: "long-library", query: "apps=long", ready: library },
  { name: "long-open", query: "apps=long", ready: open("Everything") },
  {
    name: "trying",
    query: "apps=proposed",
    ready: async (page, phone) => {
      await open("Workouts")(page, phone);
      await view(page).getByRole("button", { name: "Preview" }).click();
      await drawn(page);
    },
  },
  {
    name: "menu",
    query: "apps=some",
    ready: async (page, phone) => {
      await library(page, phone);
      await openMenu(page, "Trips");
    },
  },
  {
    name: "new",
    query: "apps=some",
    ready: async (page, phone) => {
      await library(page, phone);
      await page.getByTestId("new-app").click();
      await expect(page.getByTestId("new-app-sheet")).toBeVisible();
    },
  },
  {
    name: "access",
    query: "apps=some",
    ready: async (page, phone) => {
      await open("Workouts")(page, phone);
      await openMenu(page, "Workouts");
      await page.getByRole("menuitem", { name: "Who can use it…" }).click();
      await expect(page.getByTestId("app-access")).toBeVisible();
    },
  },
  {
    name: "look",
    query: "apps=some",
    ready: async (page, phone) => {
      await open("Workouts")(page, phone);
      await openMenu(page, "Workouts");
      await page.getByRole("menuitem", { name: "Rename…" }).click();
      await expect(page.getByTestId("app-look")).toBeVisible();
    },
  },
  {
    name: "delete",
    query: "apps=some",
    ready: async (page, phone) => {
      await library(page, phone);
      await openMenu(page, "Workouts");
      await page.getByRole("menuitem", { name: "Delete…" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  {
    name: "deleted",
    query: "apps=some",
    ready: async (page, phone) => {
      await library(page, phone);
      await openMenu(page, "Workouts");
      await page.getByRole("menuitem", { name: "Delete…" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
      await expect(view(page).getByRole("button", { name: "Undo" })).toBeVisible();
    },
  },
  {
    name: "gone",
    query: "apps=some",
    ready: async (page, phone) => {
      await open("Workouts")(page, phone);
      await setState(page, (state) => ({
        ...state,
        apps: state.apps!.filter((app) => app.id !== "app-workouts"),
      }));
      await expect(view(page).getByRole("heading", { name: "This app isn't here" })).toBeVisible();
    },
  },
  {
    name: "offline",
    query: "apps=some",
    ready: async (page, phone) => {
      await open("Workouts")(page, phone);
      await setState(page, (state) => ({
        ...state,
        connection: { ...state.connection, status: "disconnected" },
      }));
      await expect(view(page).getByText("Not connected")).toBeVisible();
      await surface(page).frameLocator("iframe").getByRole("button", { name: "Log set" }).click();
      await expect(view(page).getByRole("group", { name: "1 entry waiting" })).toBeVisible();
    },
  },
  { name: "read-only", query: "apps=proposed&access=read", ready: open("Workouts") },
];

for (const size of SIZES)
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      const all = theme === "dark" && (size.name === "1440" || size.phone);
      if (all)
        test("#7316: a design chosen elsewhere leaves the unfinished entry focused", async ({
          page,
        }) => {
          await openFixture(page, "apps=some", theme);
          await open("Workouts")(page, size.phone === true);
          const weight = surface(page)
            .frameLocator("iframe")
            .getByLabel("Weight, kg", { exact: true });
          await expect(weight).toHaveValue("102.5");
          await weight.fill("87,5");
          await expect(weight).toBeFocused();
          await setState(page, (state) => ({
            ...state,
            apps: state.apps!.map((app) =>
              app.id === "app-workouts" ? { ...app, version: 3 } : app,
            ),
          }));
          const change = view(page).getByRole("button", { name: "Switch design" });
          await expect(change).toBeVisible();
          await expect(weight).toBeFocused();
          await expect(weight).toHaveValue("87,5");
          await settle(page);
          await expect(page).toHaveScreenshot(`apps-editing-design-${theme}-${size.name}.png`);
          await change.click();
          const question = page.getByRole("alertdialog");
          await expect(question).toContainText("Switching will discard your unsaved changes.");
          await question.getByRole("button", { name: "Keep editing" }).click();
          await expect(weight).toHaveValue("87,5");

          // Clearing the prefilled weight is another edit. The offer must stay.
          await weight.clear();
          await expect(weight).toHaveValue("");
          await change.press("Enter");
          await expect(question).toBeVisible();
          await question.getByRole("button", { name: "Switch design" }).press("Enter");
          await expect(change).toHaveCount(0);
          await expect(view(page).getByRole("heading", { name: "Workouts" })).toBeFocused();
        });
      for (const scene of SCENES.filter((each) => each.everywhere || all))
        test(`#6634: apps: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          await scene.ready(page, size.phone === true);
          await settle(page);
          await expect(page).toHaveScreenshot(`apps-${scene.name}-${theme}-${size.name}.png`);
        });
    });

for (const size of SIZES.filter((each) => each.phone || each.name === "1440"))
  test.describe(`Apps without a bot ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#7785: a saved app keeps working without its bot or chat", async ({ page }) => {
      await openFixture(page, "apps=some");
      await open("Workouts")(page, size.phone === true);
      await edit(page).click();
      await setState(page, (state) => ({
        ...state,
        apps: state.apps!.map((app) => ({ ...app, botId: "", taskId: null })),
        bots: [],
      }));
      await expect(page.getByText("The bot that made this app was deleted.")).toBeVisible();
      await expect(edit(page)).toHaveCount(0);
      await expect(page.locator("#app-chat")).toHaveCount(0);
      const inside = surface(page).frameLocator("iframe");
      const log = inside.getByRole("button", { name: "Log set" });
      await expect(log).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`app-without-bot-dark-${size.name}.png`);
      await inside.getByLabel("Reps", { exact: true }).fill("8");
      await log.click();
      await expect(inside.getByRole("button", { name: "Remove Squat 102.5 kg × 8" })).toBeVisible();
      await page.getByRole("button", { name: "Back to apps" }).click();
      await openMenu(page, "Workouts");
      await expect(page.getByRole("menuitem", { name: "Open its chat" })).toHaveCount(0);
    });
  });
