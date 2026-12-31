import { test, type Page } from "@playwright/test";
import type {
  AppActivity,
  AppDetail,
  BridgeCommand,
  ClawtrateState,
  RemovedApp,
} from "../packages/core/src/index.ts";
import { rail, sent, setState, surface, view } from "./apps-helpers.ts";
import { contextFor, expect, openFixture, picture, pictureOnly, SIZES, THEMES } from "./fixture.ts";

type FixtureWindow = {
  clawtrateFixture: {
    getState(): ClawtrateState;
    invoke(command: BridgeCommand): Promise<unknown>;
  };
};

const history = (page: Page) => page.getByTestId("app-history");
const open = async (page: Page, item: string) => {
  await view(page).getByRole("button", { name: "More for Workouts" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const library = (page: Page) =>
  rail(page).getByRole("button", { name: "Apps", exact: true }).click();
const deleted = (page: Page) =>
  view(page).getByRole("button", { name: "Recently deleted" }).click();
const work = async (page: Page) => {
  await rail(page).getByRole("button", { name: "Workouts", exact: true }).click();
  await expect(
    surface(page).frameLocator("iframe").getByRole("button", { name: "Log set" }),
  ).toBeVisible();
};

for (const size of SIZES.filter((s) => s.phone || s.name === "1440"))
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      const shot = (page: Page, name: string) =>
        picture(page, `apps-history-${name}-${theme}-${size.name}.png`);
      const start = async (page: Page, query = "apps=some") => {
        await openFixture(page, query, theme);
        if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      };
      const close = async (page: Page) => {
        await history(page)
          .getByRole("button", { name: size.phone ? "Back" : "Close" })
          .click();
        await expect(view(page).getByRole("button", { name: "More for Workouts" })).toBeFocused();
      };
      test("#6634: designs, a copy, activity in pages and a choice of export", async ({ page }) => {
        await start(page);
        await work(page);
        await view(page).getByRole("button", { name: "More for Workouts" }).click();
        await expect(page.getByRole("menu")).toBeVisible();
        await shot(page, "menu");
        await page.getByRole("menuitem", { name: "Designs…" }).click();
        await expect(history(page).getByText("Current")).toBeVisible();
        await shot(page, "designs");
        await history(page).getByRole("button", { name: "Preview" }).click();
        await expect(
          surface(page)
            .filter({ visible: true })
            .frameLocator("iframe")
            .getByRole("button", { name: "Log set" }),
        ).toBeVisible();
        await expect(view(page).getByRole("button", { name: "Back to yours" })).toBeFocused();
        await shot(page, "preview");
        await setState(page, (s) => ({
          ...s,
          apps: s.apps!.map((app) => (app.id === "app-workouts" ? { ...app, version: 1 } : app)),
        }));
        await expect(view(page)).toContainText("This design is now in use");
        await expect(view(page).getByText("Use this design")).toHaveCount(0);
        await shot(page, "adopted");
        await view(page).getByRole("button", { name: "Back to yours" }).click();
        expect(await sent(page, "useAppVersion")).toHaveLength(0);
        await expect(view(page).getByRole("button", { name: "More for Workouts" })).toBeFocused();
        await page.evaluate(() => {
          const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            if (command.type === "undoAppChange")
              throw new Error("That entry changed since. Look at it again.");
            const result = await invoke(command);
            if (command.type === "readAppActivity" && !command.before) {
              const { changes } = result as AppActivity;
              changes[0]!.op = "remove";
              changes[1]!.op = "update";
              changes[1]!.fields = [{ type: "number", label: "Weight", before: 100, value: 102.5 }];
              changes[1]!.by = { kind: "bot", botId: "pip", name: "Pip" };
              changes[2]!.undoable = false;
            }
            return result;
          };
        });
        await open(page, "What changed…");
        await expect(history(page).getByText("Show earlier changes")).toBeVisible();
        await shot(page, "activity");
        await history(page).getByText("Show earlier changes").click();
        const undo = history(page).getByRole("button", { name: "Undo" });
        await expect(undo).toHaveCount(99);
        await expect(undo.nth(1)).toHaveAccessibleDescription(/Weight from 100 to 102.5/);
        await expect(undo.first()).toHaveAccessibleDescription(/kg × [0-9]/);
        await undo.first().click();
        await expect(undo.first()).toHaveAccessibleDescription(/That entry changed since/);
        await expect(history(page).getByRole("alert")).toBeInViewport();
        await expect(history(page).getByText("Show earlier changes")).toBeVisible();
        await shot(page, "refused");
        await close(page);
        await open(page, "Export…");
        await expect(history(page).getByText("Save CSV")).toBeVisible();
        await expect(history(page)).not.toContainText("on this device");
        await shot(page, "export");
        await close(page);
      });
      test("#8454: a failed refresh leaves What changed open with a quiet line", async ({
        page,
      }) => {
        await start(page);
        await work(page);
        await open(page, "What changed…");
        const undo = history(page).getByRole("button", { name: "Undo" }).first();
        await undo.focus();
        await page.evaluate(() => {
          const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            if (command.type === "readAppActivity") throw new Error("Unavailable");
            return invoke(command);
          };
        });
        await setState(page, (s) => ({
          ...s,
          apps: s.apps!.map((app) =>
            app.id === "app-workouts" ? { ...app, changed: app.changed + 1 } : app,
          ),
        }));
        await expect(history(page).getByRole("status")).toHaveText(
          "Couldn’t load the latest changes.",
        );
        await expect(history(page).getByRole("alert")).toHaveCount(0);
        await expect(undo).toBeFocused();
        await pictureOnly(page).toHaveScreenshot(`apps-history-refresh-${theme}-${size.name}.png`);
      });
      test("#6634: What changed shows both long values before Undo", async ({ page }) => {
        if (size.phone) await page.setViewportSize({ width: 360, height: size.height });
        await start(page);
        await work(page);
        await page.evaluate(() => {
          const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            const result = await invoke(command);
            if (command.type !== "readAppActivity") return result;
            const change = (result as AppActivity).changes[0]!;
            change.op = "update";
            change.fields = [
              {
                label: "Note",
                type: "text",
                before: "Keep the weight steady and take two minutes to rest between sets.",
                value: "SquatTrainingBlock".repeat(5),
              },
            ];
            return { changes: [change], next: null };
          };
        });
        await open(page, "What changed…");
        const facts = history(page).getByText(/SquatTrainingBlock/);
        await expect(facts).toContainText("Keep the weight steady");
        expect(await facts.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
        await expect(history(page).getByRole("button", { name: "Undo" })).toBeInViewport();
        await shot(page, "long");
      });
      test("#6634: Export counts unsaved changes and still offers the saved entries", async ({
        page,
      }) => {
        await start(page, "apps=refused");
        await work(page);
        await expect(surface(page).getByRole("group", { name: "1 entry not saved" })).toBeVisible();
        await open(page, "Export…");
        await expect(history(page)).toContainText(
          "1 change on this device isn’t saved yet, so it may be missing from the file.",
        );
        await shot(page, "export-unsaved");
        await history(page).getByText("Save CSV").click();
        await expect(history(page)).toContainText("Requested download of Workouts - sets.csv");
        await close(page);
        await setState(page, (s) => ({
          ...s,
          connection: { ...s.connection, status: "disconnected" },
        }));
        await surface(page).frameLocator("iframe").getByRole("button", { name: "Log set" }).click();
        await open(page, "Export…");
        await expect(history(page)).toContainText(
          "2 changes on this device aren’t saved yet, so they may be missing from the file.",
        );
        await setState(page, (s) => ({
          ...s,
          connection: { ...s.connection, status: "connected" },
        }));
        await expect(history(page)).toContainText("1 change on this device isn’t saved yet");
      });
      test("#6634: Undo and Restore announce the result, and a first design has no earlier preview", async ({
        page,
      }) => {
        await start(page);
        await work(page);
        await open(page, "What changed…");
        await history(page).getByRole("button", { name: "Undo" }).first().click();
        await expect(history(page).getByRole("status")).toHaveText("Removed Squat");
        await expect(history(page).getByText("Show earlier changes")).toBeVisible();
        await shot(page, "undone");
        await close(page);
        await open(page, "Delete…");
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
        await deleted(page);
        await history(page).getByRole("button", { name: "Restore" }).click();
        await expect(history(page).getByText("Restored Workouts")).toBeVisible();
        await expect(history(page).getByText("No recently deleted apps")).toBeVisible();
        await shot(page, "restored");
        await page.keyboard.press("Escape");
        await expect(view(page).getByRole("button", { name: "Recently deleted" })).toHaveCount(0);
        await expect(view(page).getByRole("heading", { name: "Apps" })).toBeFocused();
        await view(page)
          .getByRole("button", { name: /^Trips,/ })
          .click();
        await view(page).getByRole("button", { name: "More for Trips" }).click();
        await page.getByRole("menuitem", { name: "Designs…" }).click();
        await expect(history(page).getByText("No other designs yet")).toBeVisible();
        await shot(page, "first");
      });
      test("#6634: recently deleted apps, cancelling a permanent deletion and confirming it", async ({
        page,
      }) => {
        await start(page);
        await library(page);
        await expect(view(page).getByRole("button", { name: "Recently deleted" })).toHaveCount(0);
        await open(page, "Delete…");
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
        await expect(view(page).getByRole("button", { name: "Recently deleted" })).toBeVisible();
        await shot(page, "library");
        await deleted(page);
        const purge = history(page).getByRole("button", { name: "Delete for good…" });
        await expect(purge).toBeVisible();
        await shot(page, "deleted");
        await purge.click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toHaveAccessibleName("Delete “Workouts” for good?");
        await expect(confirm).toContainText("196 entries");
        await shot(page, "confirm");
        await page.keyboard.press("Escape");
        await expect(purge).toBeFocused();
        expect(await sent(page, "purgeApp")).toHaveLength(0);
        await purge.click();
        await confirm.getByRole("button", { name: "Delete for good" }).click();
        await expect(history(page).getByText("No recently deleted apps")).toBeVisible();
        await shot(page, "purged");
        await page.keyboard.press("Escape");
        await expect(view(page).getByRole("button", { name: "Recently deleted" })).toHaveCount(0);
      });
      test("#8450: Delete for good follows changes waiting on this device", async ({ page }) => {
        await start(page, "apps=refused");
        await library(page);
        await open(page, "Delete…");
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
        await deleted(page);
        await history(page).getByRole("button", { name: "Delete for good…" }).click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText("196 entries");
        await expect(confirm).toContainText("1 unsaved change on this device");
        await pictureOnly(page).toHaveScreenshot(`apps-history-waiting-${theme}-${size.name}.png`);
        await page.evaluate(() => {
          const key = Object.keys(localStorage).find((key) => key.endsWith(":write-waiting"))!;
          localStorage.removeItem(key);
          window.dispatchEvent(new StorageEvent("storage", { key }));
        });
        await expect(confirm).not.toContainText("on this device");
      });

      test("#8450: Delete for good includes what the saved page keeps without an entry count", async ({
        page,
      }) => {
        await start(page, "apps=filled");
        await library(page);
        await view(page).getByRole("button", { name: "More for Garden club budget" }).click();
        await page.getByRole("menuitem", { name: "Delete…" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
        await deleted(page);
        await history(page).getByRole("button", { name: "Delete for good…" }).click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText("The page and everything saved on it will be lost.");
        await expect(confirm).not.toContainText("0 entries");
        await pictureOnly(page).toHaveScreenshot(`apps-history-page-${theme}-${size.name}.png`);
      });

      test("#7130: Restore refuses an earlier deletion and shows the new row for another look", async ({
        page,
      }) => {
        await start(page);
        await library(page);
        await open(page, "Delete…");
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
        await expect(view(page).getByRole("button", { name: "Recently deleted" })).toBeVisible();
        await page.evaluate(() => {
          const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            const answer = await invoke(command);
            if (command.type !== "listRemovedApps") return answer;
            fixture.invoke = invoke;
            const [app] = answer as RemovedApp[];
            return [{ ...app, name: "Garden", removedAt: app!.removedAt - 1 }];
          };
        });
        await deleted(page);
        await expect(history(page)).toContainText("Garden");
        const restore = history(page).getByRole("button", { name: "Restore" });
        await restore.click();
        await expect(history(page).getByRole("alert")).toContainText("restored and deleted again");
        await expect(history(page)).toContainText("Workouts");
        await restore.click();
        await expect(history(page)).toContainText("Restored Workouts");
        await expect(history(page)).toContainText("No recently deleted apps");
      });
      test("#6634: the last deleted app stays reachable and a stale confirmation reloads its count", async ({
        page,
      }) => {
        await start(page);
        await setState(page, (s) => ({
          ...s,
          apps: s.apps!.filter((app) => app.id === "app-workouts"),
        }));
        await library(page);
        await open(page, "Delete…");
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
        await expect(view(page).getByText("No apps yet")).toBeVisible();
        await expect(view(page).getByRole("button", { name: "Recently deleted" })).toBeVisible();
        await shot(page, "last");
        await page.evaluate(() => {
          const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            const answer = await invoke(command);
            if (command.type !== "listRemovedApps") return answer;
            fixture.invoke = invoke;
            const [app] = answer as RemovedApp[];
            return [{ ...app, removedAt: app!.removedAt - 1000, recordCount: 195 }];
          };
        });
        await deleted(page);
        const purge = history(page).getByRole("button", { name: "Delete for good…" });
        await purge.click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText("195 entries");
        await confirm.getByRole("button", { name: "Delete for good" }).click();
        await expect(history(page).getByRole("alert")).toContainText("restored and deleted again");
        await expect(purge).toBeVisible();
        await shot(page, "stale");
        await purge.click();
        await expect(confirm).toContainText("196 entries");
      });
      test("#6634: read access allows history without Undo or changing designs", async ({
        page,
      }) => {
        await start(page, "apps=some&access=read");
        await work(page);
        await open(page, "What changed…");
        await expect(history(page).getByText("Show earlier changes")).toBeVisible();
        await expect(history(page).getByText("Undo")).toHaveCount(0);
        await shot(page, "read");
        await close(page);
        await open(page, "Designs…");
        await history(page).getByRole("button", { name: "Preview" }).click();
        await expect(view(page).getByText("Use this design")).toHaveCount(0);
      });
      test("#6634: a list loading, a failed read, retry, offline and deletion elsewhere", async ({
        page,
      }) => {
        await start(page);
        await work(page);
        await page.evaluate(() => {
          const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          let reads = 0;
          fixture.invoke = (command) => {
            if (command.type !== "readAppActivity") return invoke(command);
            reads++;
            if (reads === 1) return new Promise(() => {});
            if (reads === 2) return Promise.reject(new Error("Unavailable"));
            return Promise.resolve({ changes: [], next: null });
          };
        });
        await open(page, "What changed…");
        await expect(history(page).getByText("Loading…")).toBeVisible();
        await shot(page, "loading");
        await close(page);
        await open(page, "What changed…");
        await expect(history(page).getByText("Try again")).toBeVisible();
        await shot(page, "failed");
        await history(page).getByText("Try again").click();
        await expect(history(page).getByText("No recent changes")).toBeVisible();
        await shot(page, "empty");
        await setState(page, (s) => ({
          ...s,
          connection: { ...s.connection, status: "disconnected" },
        }));
        await expect(history(page).getByText("Not connected")).toBeVisible();
        await shot(page, "offline");
        await setState(page, (s) => ({
          ...s,
          connection: { ...s.connection, status: "connected" },
          apps: [],
        }));
        await expect(history(page)).toHaveCount(0);
        await expect(view(page).getByText("This app isn't here")).toBeFocused();
        await shot(page, "gone");
      });
    });

test.describe("app history reads", () => {
  test.use(contextFor(SIZES[0]!));

  test("#8450: Delete for good checks past 100 writes and leaves new or replaced ones alone", async ({
    page,
  }) => {
    await openFixture(page, "apps=some");
    await library(page);
    await open(page, "Delete…");
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await deleted(page);
    const prefix = await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const prefix = `clawtrate.app-writes.${fixture.getState().connection.gatewayId}.app-workouts:`;
      const add = (id: string, text: string) =>
        localStorage.setItem(
          prefix + id,
          JSON.stringify({ id, change: { values: [["note", text]] } }),
        );
      for (let n = 0; n < 100; n++) add(String(n), "first");
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "purgeApp") {
          add("0", "replacement");
          add("late", "new");
        }
        return invoke(command);
      };
      return prefix;
    });
    await history(page).getByRole("button", { name: "Delete for good…" }).click();
    const confirm = page.getByRole("alertdialog");
    const remove = confirm.getByRole("button", { name: "Delete for good" });
    await expect(confirm).toContainText("100 unsaved changes");
    await page.evaluate((prefix) => {
      localStorage.setItem(prefix + "next", JSON.stringify({ id: "next", change: { values: [] } }));
    }, prefix);
    await remove.click();
    await expect(confirm).toContainText("101 unsaved changes");
    expect(await sent(page, "purgeApp")).toHaveLength(0);
    await remove.click();
    await expect(history(page)).toContainText("Deleted Workouts for good");
    expect(
      await page.evaluate(
        (prefix) =>
          Object.keys(localStorage)
            .filter((key) => key.startsWith(prefix))
            .sort(),
        prefix,
      ),
    ).toEqual([prefix + "0", prefix + "late"]);
  });

  test("#8454: What changed keeps the focused earlier row when its Undo goes away", async ({
    page,
  }) => {
    await openFixture(page, "apps=some");
    await work(page);
    await open(page, "What changed…");
    const list = history(page);
    await list.getByText("Show earlier changes").click();
    const row = list.locator(".a-event").nth(70);
    const id = await row.locator("[id]").getAttribute("id");
    await row.getByText("Undo").focus();
    const top = (await row.boundingBox())!.y;
    await page.evaluate((id) => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const { gatewayId, target } = fixture.getState().connection;
      return fixture.invoke({
        type: "undoAppChange",
        appId: "app-workouts",
        change: Number(id!.slice("change-".length)),
        stamp: { gatewayId, target },
      });
    }, id);
    await expect(list.locator(".a-event").first()).toContainText("Removed");
    const previous = list.locator("#" + id);
    await expect(previous.locator("..").getByText("Undo")).toHaveCount(0);
    await expect(previous).toBeFocused();
    await expect(previous).toBeInViewport();
    expect(Math.abs((await previous.locator("..").boundingBox())!.y - top)).toBeLessThan(2);
  });

  test("#6984: Export names the whole app and each collection even when labels match", async ({
    page,
  }) => {
    await openFixture(page, "apps=some");
    await work(page);
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        const result = await invoke(command);
        if (command.type !== "readApp") return result;
        const app = result as AppDetail;
        const sets = { ...app.collections[0]!, label: app.name };
        return { ...app, collections: [sets, { ...sets, key: "other" }] };
      };
    });
    await open(page, "Export…");
    await expect(history(page).getByRole("strong")).toHaveText([
      "Whole app and entries",
      "1. Entries in Workouts",
      "2. Entries in Workouts",
    ]);
    for (const name of [
      "Save JSON Whole app and entries Workouts",
      "Save CSV 1. Entries in Workouts",
      "Save CSV 2. Entries in Workouts",
    ])
      await expect(history(page).getByRole("button", { name, exact: true })).toBeVisible();
  });

  test("#6634: Export counts stored changes even when the app fails to load", async ({ page }) => {
    await openFixture(page, "apps=refused");
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type !== "readAppSource") return invoke(command);
        fixture.invoke = invoke;
        throw new Error("Unavailable");
      };
    });
    await rail(page).getByRole("button", { name: "Workouts", exact: true }).click();
    await expect(surface(page).getByText("The app didn’t load.")).toBeVisible();
    await open(page, "Export…");
    await expect(history(page).getByText("Save CSV")).toBeEnabled();
    await expect(history(page)).toContainText("1 change on this device");
    await page.keyboard.press("Escape");
    await surface(page).getByText("Try again").click();
    await surface(page).getByRole("button", { name: "Discard" }).click();
    await open(page, "Export…");
    await expect(history(page).getByText("Save CSV")).toBeEnabled();
    await expect(history(page)).not.toContainText("on this device");
  });

  test("#6634: earlier changes can be retried and a fresh list clears the error", async ({
    page,
  }) => {
    await openFixture(page, "apps=some");
    await work(page);
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      let earlier = 0;
      fixture.invoke = async (command) => {
        if (command.type === "readAppActivity" && command.before && ++earlier !== 2)
          throw new Error("Unavailable");
        return invoke(command);
      };
    });
    await open(page, "What changed…");
    const more = history(page).getByText("Show earlier changes");
    const alert = history(page).getByRole("alert");
    const undo = history(page).getByRole("button", { name: "Undo" });
    await more.click();
    await expect(alert).toBeVisible();
    await expect(undo).toHaveCount(50);
    await expect(history(page).getByText("Try again")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(undo).toHaveCount(100);
    await expect(alert).toHaveCount(0);
    await more.click();
    await expect(alert).toBeVisible();
    await setState(page, (s) => ({
      ...s,
      apps: s.apps!.map((app) => (app.id === "app-workouts" ? { ...app, version: 1 } : app)),
    }));
    await expect(undo).toHaveCount(50);
    await expect(alert).toHaveCount(0);
  });

  test("#6634: Export warns about a write still awaiting its answer", async ({ page }) => {
    await openFixture(page, "apps=some");
    await work(page);
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "writeApp")
          await new Promise<void>((resolve) =>
            window.addEventListener("save-entry", () => resolve(), { once: true }),
          );
        return invoke(command);
      };
    });
    await surface(page).frameLocator("iframe").getByRole("button", { name: "Log set" }).click();
    await open(page, "Export…");
    await expect(history(page)).toContainText("1 change on this device");
    await expect(history(page).getByText("Save JSON")).toBeEnabled();
    await page.evaluate(() => window.dispatchEvent(new Event("save-entry")));
    await expect(history(page)).not.toContainText("on this device");
  });

  test("#6634: a version change clears the error when the list loads", async ({ page }) => {
    await openFixture(page, "apps=some");
    await work(page);
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type !== "readAppActivity") return invoke(command);
        fixture.invoke = invoke;
        throw new Error("Unavailable");
      };
    });
    await open(page, "What changed…");
    await expect(history(page).getByText("Try again")).toBeVisible();
    await setState(page, (s) => ({
      ...s,
      apps: s.apps!.map((app) => (app.id === "app-workouts" ? { ...app, version: 1 } : app)),
    }));
    await expect(history(page).getByText("Show earlier changes")).toBeVisible();
    await expect(history(page).getByRole("alert")).toHaveCount(0);
  });

  test("#7785: with no bots or apps left, the sidebar still leads to Recently deleted", async ({
    page,
  }) => {
    await openFixture(page, "apps=some");
    await library(page);
    await open(page, "Delete…");
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await setState(page, (state) => ({
      ...state,
      bots: [],
      apps: [],
      removedAppsWithoutBot: true,
    }));
    await library(page);
    await deleted(page);
    await history(page).getByRole("button", { name: "Restore" }).click();
    await expect(history(page).getByText("Restored Workouts")).toBeVisible();
  });

  test("#6634: Recently deleted stays reachable after a failed lookup", async ({ page }) => {
    await openFixture(page, "apps=some");
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      let reads = 0;
      fixture.invoke = async (command) => {
        if (command.type === "listRemovedApps" && ++reads <= 2) throw new Error("Unavailable");
        return invoke(command);
      };
    });
    await library(page);
    await expect(view(page).getByRole("button", { name: "Recently deleted" })).toBeVisible();
    await deleted(page);
    await history(page).getByText("Try again").click();
    await expect(history(page).getByText("No recently deleted apps")).toBeVisible();
  });
});
