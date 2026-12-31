// An app running on the desktop (#6634): alone, in the chat it was made in, and with entries that
// aren't in. The fixture's apps are in apps/desktop/src/fixture/apps.ts, their pages in
// tools/sample-apps.ts.
import { type Page, test } from "@playwright/test";
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/bridge.ts";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import { PAGE_ENGINE_UPDATE, PAGE_UPDATE } from "../packages/core/src/page-merge.ts";
import { timesSaid, watchLiveRegions } from "./live-regions.ts";
import { BUDGET } from "../tools/budget-page.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const ALONE = (scene: string, app = "app-workouts") => `sheet=app&apps=${scene}&app=${app}`;
const CHAT = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;

const surface = (page: Page) => page.getByTestId("app-surface");
const inside = (page: Page) => surface(page).frameLocator("iframe");
const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: ClawtrateBridge & { sent: BridgeCommand[] } }
    ).clawtrateFixture.sent.filter(({ type }) => /App/.test(type) && !/^read/.test(type)),
  );
const connected = (page: Page, up: boolean) =>
  page.evaluate(
    (on) => (window as unknown as { clawtrateConnected(on: boolean): void }).clawtrateConnected(on),
    up,
  );

for (const size of SIZES.filter((each) => each.phone || each.name === "1440"))
  test.describe(`Apps ${size.name}`, () => {
    test.use(contextFor(size));

    for (const scene of ["filled", "empty", "unsaved"])
      test(`#6634: Workouts, ${scene}`, async ({ page }) => {
        await openFixture(page, ALONE(scene));
        await expect(inside(page).getByRole("button", { name: "Log set" })).toBeEnabled();
        if (scene === "empty")
          await expect(inside(page).getByText("Your squat strength over time")).toBeVisible();
        else await expect(inside(page).getByRole("img", { name: /^Squat, one-rep/ })).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`app-${scene}-dark-${size.name}.png`);
      });

    for (const target of ["app", "engine"] as const)
      test(`#8666: a saved page keeps the change when the ${target} needs an update`, async ({
        page,
      }) => {
        await openFixture(page, ALONE("filled", "app-budget"));
        const toggle = inside(page).getByRole("switch", { name: BUDGET.toggle });
        await expect(toggle).toBeChecked();
        await page.evaluate(
          ({ why, engine }) => {
            const { clawtrateFixture: fixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
                invoke(command: { type: string }): Promise<unknown>;
              };
            };
            const invoke = fixture.invoke.bind(fixture);
            fixture.invoke = async (command) =>
              command.type === "setAppValues" ? { outcome: "refused", why } : invoke(command);
            fixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, pageEdits: !engine, computer: "Studio" },
            }));
          },
          { why: target === "app" ? PAGE_UPDATE : PAGE_ENGINE_UPDATE, engine: target === "engine" },
        );
        await toggle.uncheck();
        const bar = page.getByRole("group", { name: "1 entry not saved" });
        await expect(bar).toContainText(
          target === "app"
            ? "The Clawtrate app on this device needs an update"
            : "The engine on Studio needs an update",
        );
        await expect(toggle).not.toBeChecked();
        await expect(bar.getByRole("button", { name: "Try again" })).toHaveCount(
          target === "app" ? 1 : 0,
        );
        await settle(page);
        await expect(page).toHaveScreenshot(`saved-page-${target}-needed-dark-${size.name}.png`);
      });

    test("#6634: a set's weight and reps are typed, and its form lines up with the page", async ({
      page,
    }) => {
      await openFixture(page, ALONE("filled"));
      const weight = inside(page).getByLabel("Weight, kg", { exact: true });
      const reps = inside(page).getByLabel("Reps", { exact: true });
      await expect(weight).toHaveValue("102.5");
      await expect(weight).toHaveAttribute("inputmode", "decimal");
      await expect(reps).toHaveAttribute("inputmode", "numeric");
      await weight.fill("87,5");
      await reps.fill("8");
      await reps.press("Enter");
      await expect(
        inside(page).getByRole("button", { name: "Remove Squat 87.5 kg × 8" }),
      ).toBeVisible();
      const left = async (selector: string) =>
        (await inside(page).locator(selector).boundingBox())!.x;
      expect(await left("#pick [aria-pressed=true]")).toBe(
        await left(size.phone ? "#form" : "#best"),
      );
    });

    test("#6634: an app in its chat runs there and is saved to Apps", async ({ page }) => {
      await openFixture(page, `${CHAT}&apps=chat`);
      const card = page.getByTestId("app-card");
      await inside(page).getByRole("button", { name: "Log set" }).click();
      await expect(
        inside(page).getByRole("button", { name: "Remove Squat 60 kg × 5" }),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`app-chat-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Save to Apps" }).click();
      await expect(card.getByRole("button", { name: "Save to Apps" })).toHaveCount(0);
      expect((await sent(page)).map(({ type }) => type)).toEqual(["writeApp", "saveApp"]);
      await card.getByRole("button", { name: "Open in Apps" }).click();
      await expect(
        page.getByTestId("apps-view").getByRole("heading", { name: "Workouts" }),
      ).toBeVisible();
    });
  });

test.describe("Apps, what isn't in", () => {
  test.use(contextFor(SIZES[0]!));

  test("#8427: Save to Apps says it saved once and keeps the keyboard on Open in Apps", async ({
    page,
  }) => {
    await openFixture(page, `${CHAT}&apps=chat`);
    const card = page.getByTestId("app-card");
    await watchLiveRegions(page);
    await card.getByRole("button", { name: "Save to Apps" }).press("Enter");
    await expect(card.getByRole("button", { name: "Open in Apps" })).toBeFocused();
    await expect.poll(() => timesSaid(page, "Saved to Apps")).toBe(1);
  });

  test("#6634: a set logged offline goes in once on reconnect without a press", async ({
    page,
  }) => {
    await openFixture(page, ALONE("filled"));
    const reps = inside(page).getByLabel("Reps", { exact: true });
    await expect(reps).toHaveValue("4");
    await reps.fill("3");
    await connected(page, false);
    await expect(surface(page).getByText("Not connected")).toBeVisible();
    await expect(reps).toHaveValue("3");
    await inside(page).getByRole("button", { name: "Log set" }).click();
    const bar = page.getByRole("group", { name: "1 entry waiting" });
    await expect(bar.getByText("Saves when you’re back online")).toBeVisible();
    await expect(bar.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(inside(page).getByRole("button", { name: "Log set" })).toBeEnabled();
    await expect(reps).toHaveValue("3");
    await expect(page).toHaveScreenshot("app-held-dark-1440.png");
    expect(await sent(page)).toEqual([]);

    await connected(page, true);
    await expect(bar).toHaveCount(0);
    await expect(
      inside(page).getByRole("button", { name: "Remove Squat 102.5 kg × 3" }),
    ).toHaveCount(1);
    await expect(inside(page).getByRole("button", { name: "Log set" })).toBeEnabled();
    expect((await sent(page)).map(({ type }) => type)).toEqual(["writeApp"]);
  });

  test("#6634: finishing a saved item leaves the next one being typed in the shopping list", async ({
    page,
  }) => {
    await openFixture(page, ALONE("offline", "app-shopping"));
    await expect(surface(page).getByText("Not connected")).toBeVisible();
    const item = inside(page).getByLabel("Item", { exact: true });
    await item.fill("Tea");
    await item.press("Enter");
    await expect(page.getByRole("group", { name: "1 entry waiting" })).toBeVisible();
    await expect(item).toHaveValue("");
    await expect(inside(page).getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    await page.reload();
    await expect(item).toHaveValue("");
    await item.fill("Rice");
    await connected(page, true);
    await expect(inside(page).getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    await expect(item).toHaveValue("Rice");
  });

  for (const app of ["app-workouts", "app-shopping"]) {
    test(`#6634: discarding an entry in ${app} leaves the form quiet`, async ({ page }) => {
      await openFixture(page, ALONE("offline", app));
      await expect(surface(page).getByText("Not connected")).toBeVisible();
      const frame = inside(page);
      const shopping = app === "app-shopping";
      const milk = frame.getByRole("checkbox", { name: "Oat milk" });
      if (shopping) await milk.check();
      else await frame.getByRole("button", { name: "Log set" }).click();
      await surface(page).getByRole("button", { name: "Discard" }).click();
      if (shopping) await expect(milk).not.toBeChecked();
      else {
        await frame.getByRole("button", { name: "More reps" }).click();
        await expect(frame.getByLabel("Reps", { exact: true })).toHaveValue("5");
      }
      await expect(frame.locator("#said")).toBeHidden();
    });
  }

  test("#6634: an entry that fails while connected offers retry and discard", async ({ page }) => {
    await openFixture(page, ALONE("unsaved"));
    const bar = page.getByRole("group", { name: "1 entry not saved" });
    await expect(bar.getByRole("button", { name: "Try again" })).toBeEnabled();
    await bar.getByRole("button", { name: "Discard" }).click();
    await expect(bar).toHaveCount(0);
    expect(await sent(page)).toMatchObject([
      { type: "writeApp", writeId: "write-waiting" },
      { type: "writeApp", writeId: "write-waiting" },
    ]);
    expect(
      await page.evaluate(() => Object.keys(localStorage).filter((key) => /app-writes/.test(key))),
    ).toEqual([]);
  });

  test("#6634: discarding in one tab leaves the other tab's unsaved entry after a reload", async ({
    page,
    context,
  }) => {
    const other = await context.newPage();
    for (const tab of [page, other]) {
      await openFixture(tab, ALONE("offline"));
      await expect(surface(tab).getByText("Not connected")).toBeVisible();
    }
    for (const tab of [page, other]) {
      await inside(tab).getByRole("button", { name: "Log set" }).click();
      await expect(tab.getByRole("group", { name: "1 entry waiting" })).toBeVisible();
    }
    await other.reload();
    await expect(other.getByRole("group", { name: "2 entries waiting" })).toBeVisible();
    await page.getByRole("button", { name: "Discard" }).click();
    expect(await sent(other)).toEqual([]);
    await connected(other, true);
    await expect.poll(() => sent(other)).toMatchObject([{ type: "writeApp" }]);
    await expect(surface(other).getByRole("group")).toHaveCount(0);
    await other.close();
  });

  async function twoRefusals(page: Page, sets = 1) {
    await openFixture(page, ALONE("refused"));
    await page.evaluate((count) => {
      const key = Object.keys(localStorage).find((name) => name.endsWith(":write-waiting"))!;
      const first = JSON.parse(localStorage.getItem(key)!);
      const op = first.change.ops[0];
      for (const [order, id] of ["write-waiting", "write-second"].entries()) {
        const ops = Array.from({ length: count }, (_, i) => ({
          ...op,
          id: `sets-${order}-${i}`,
          values: { ...op.values, reps: order ? 7 : 3 },
        }));
        localStorage.setItem(
          key.replace("write-waiting", id),
          JSON.stringify({ ...first, id, order, change: { ops } }),
        );
      }
    }, sets);
    await page.goto(`/?${ALONE("filled")}&theme=dark`);
    const first = page.getByRole("group", { name: "2 entries not saved" });
    await expect(first).toContainText("Reps 3");
    return first;
  }

  for (const action of ["Try again", "Discard"]) {
    test(`#7302: a double-click on ${action} leaves the next change for review`, async ({
      page,
    }) => {
      const first = await twoRefusals(page);
      await expect(first.getByRole("button", { name: "Try again" })).toBeEnabled();
      await first.getByRole("button", { name: action }).dblclick();
      const second = page.getByRole("group", { name: "1 entry not saved" });
      await expect(second).toContainText("Reps 7");
      expect(await sent(page)).toHaveLength(action === "Discard" ? 0 : 1);
      await second.getByRole("button", { name: action }).click();
      await expect(second).toHaveCount(0);
      expect(await sent(page)).toHaveLength(action === "Discard" ? 0 : 2);
    });
  }

  test("#7302: the buttons follow the whole comparison and the next one starts at the top", async ({
    page,
  }) => {
    const first = await twoRefusals(page, 20);
    const retry = first.getByRole("button", { name: "Try again" });
    const discard = first.getByRole("button", { name: "Discard" });
    await expect(retry).toBeEnabled();
    await expect(retry).not.toBeInViewport();
    await expect(discard).not.toBeInViewport();
    await retry.scrollIntoViewIfNeeded();
    await expect(retry).toBeInViewport();
    await discard.click();
    const second = page.getByRole("group", { name: "1 entry not saved" });
    await expect(second).toContainText("Reps 7");
    expect(await second.evaluate((bar) => bar.scrollTop)).toBe(0);
    await expect(second.getByRole("button", { name: "Try again" })).not.toBeInViewport();
  });

  test("#6634: a refused entry says why and Try again sends the set it kept", async ({ page }) => {
    await openFixture(page, ALONE("refused"));
    const bar = page.getByRole("group", { name: "1 entry not saved" });
    await expect(bar.getByText("This set changed on another device.")).toBeVisible();
    await bar.getByRole("button", { name: "Try again" }).click();
    await expect(bar).toHaveCount(0);
    expect(await sent(page)).toMatchObject([
      { type: "writeApp", ops: [{ id: "sets-waiting", values: { reps: 3 } }] },
    ]);
  });

  test("#6634: Try again opens an app that failed to load", async ({ page }) => {
    await openFixture(page, ALONE("failed"));
    await expect(surface(page).getByRole("status")).toHaveText("The app didn’t load.");
    await surface(page).getByRole("button", { name: "Try again" }).click();
    await expect(inside(page).getByRole("button", { name: "Log set" })).toBeEnabled();
  });

  test("#6634: a failed version leaves the old page running and retries on request or reconnect", async ({
    page,
  }) => {
    await openFixture(page, `${CHAT}&apps=chat`);
    const log = inside(page).getByRole("button", { name: "Log set" });
    await expect(log).toBeVisible();
    await page.evaluate(() => {
      const { clawtrateFixture: bridge } = window as unknown as {
        clawtrateFixture: ClawtrateBridge & {
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      const invoke = bridge.invoke.bind(bridge);
      let misses = 2;
      bridge.invoke = (async (command: BridgeCommand) => {
        if (command.type === "readAppSource" && command.n === 2) {
          if (misses-- > 0) throw new Error("Unavailable");
          return { n: 2, source: "<p>New workout</p>", collections: [] };
        }
        return invoke(command as never);
      }) as ClawtrateBridge["invoke"];
      bridge.setState((state) => ({
        ...state,
        apps: state.apps!.map((app) => ({ ...app, version: 2 })),
      }));
    });
    const retry = surface(page).getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await log.click();
    await expect(
      inside(page).getByRole("button", { name: "Remove Squat 60 kg × 5" }),
    ).toBeVisible();
    await retry.click();
    await expect(retry).toBeVisible();
    await connected(page, false);
    await expect(surface(page).getByText("Not connected")).toBeVisible();
    await connected(page, true);
    await expect(inside(page).getByText("New workout")).toBeVisible();
    await expect(retry).toHaveCount(0);
  });

  test("#6634: discarding a saved page change puts the switch back too", async ({ page }) => {
    await openFixture(page, ALONE("filled", "app-budget"));
    const toggle = inside(page).getByRole("switch", { name: BUDGET.toggle });
    await expect(toggle).toBeChecked();
    await connected(page, false);
    await toggle.uncheck();
    await surface(page).getByRole("button", { name: "Discard" }).click();
    await expect(toggle).toBeChecked();
    await expect(inside(page).locator("#left")).toHaveText(BUDGET.left.on);
    await connected(page, true);
    expect(await sent(page)).toEqual([]);
  });

  test("#6634: a version being tried takes entries on its own copy", async ({ page }) => {
    await openFixture(page, ALONE("empty") + "&trial");
    await inside(page).getByRole("button", { name: "Log set" }).click();
    await expect(
      inside(page).getByRole("button", { name: "Remove Squat 60 kg × 5" }),
    ).toBeVisible();
    expect(await sent(page)).toEqual([]);
  });

  test("#7032: a writer can save a page as an app and a reader cannot", async ({ page }) => {
    await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed&apps=none`);
    const sheet = page.getByTestId("interactive-page");
    const save = page.getByRole("button", { name: "Save as app" });
    // The page has started and has something to set, which is when it would be offered.
    const toggle = sheet.frameLocator("iframe").getByRole("switch", { name: BUDGET.toggle });
    await toggle.check();
    await expect(sheet.getByRole("button", { name: "Restart page" })).toBeVisible();
    await expect(save).toBeVisible();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: Object.fromEntries(
          Object.entries(state.tasksByBot).map(([bot, tasks]) => [
            bot,
            tasks.map((task) => ({ ...task, cantWrite: true })),
          ]),
        ),
      }));
    });
    await expect(save).toHaveCount(0);
    await expect(toggle).toBeChecked();
  });

  test("#7032: a page saved as an app opens with what was set on it, and keeps a change", async ({
    page,
  }) => {
    await openFixture(page, `${CHAT}&scene=page-budget&apps=none`.replace("scene=main&", ""));
    const sheet = page.getByTestId("interactive-page");
    await sheet.frameLocator("iframe").getByRole("switch", { name: BUDGET.toggle }).check();
    await expect(sheet.frameLocator("iframe").locator("#left")).toHaveText(BUDGET.left.on);
    await expect(page).toHaveScreenshot("app-from-page-dark-1440.png");
    await sheet.getByRole("button", { name: "Save as app" }).click();
    const card = page.getByTestId("app-card");
    await expect(card.getByText("In Apps")).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await expect(inside(page).getByRole("switch", { name: BUDGET.toggle })).toBeChecked();
    await expect(inside(page).locator("#left")).toHaveText(BUDGET.left.on);
    await inside(page).getByRole("switch", { name: BUDGET.toggle }).uncheck();
    await expect
      .poll(() => sent(page))
      .toMatchObject([
        { type: "savePageAsApp", values: [["deposit", "on"]] },
        { type: "setAppValues", was: [["deposit", "on"]], set: [["deposit", "off"]] },
      ]);
  });
});
