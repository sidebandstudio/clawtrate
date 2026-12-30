// What Apps does (#6634): where it opens from and goes back to, what stays when it is left, and
// that nothing a person did not press changes an app. The fixture's apps are made up
// (apps/desktop/src/fixture/app-lists.ts).
import { expect, test, type Page } from "@playwright/test";
import type { ClawtrateState, OutgoingMessage } from "../packages/core/src/index.ts";
import type { BridgeCommand } from "../packages/core/src/bridge.ts";
import { pickFrom } from "../e2e/pick-from.ts";
import { composer, edit, rail, sent, setState, surface, view } from "./apps-helpers.ts";
import {
  contextFor,
  keepWidth,
  openFixture,
  OTTO_DISK,
  reloadFixture,
  showList,
  SIZES,
} from "./fixture.ts";

type FixtureWindow = {
  clawtrateNotifications: { choose(target: unknown): void };
  finish: (refuse?: boolean) => void;
  clawtrateFixture: {
    getState(): ClawtrateState;
    invoke(command: BridgeCommand): Promise<unknown>;
  };
};

const BACK = process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft";
const FORWARD = process.platform === "darwin" ? "Meta+]" : "Alt+ArrowRight";
const size = (name: string) => SIZES.find((each) => each.name === name)!;

const row = (page: Page, name: string) => rail(page).getByRole("button", { name, exact: true });
const rows = (page: Page) =>
  rail(page)
    .getByRole("button")
    .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));
const heading = (page: Page, name: string) => view(page).getByRole("heading", { name });
const more = async (page: Page, app: string, item: string) => {
  await view(page)
    .getByRole("button", { name: `More for ${app}` })
    .click();
  await page.getByRole("menuitem", { name: item }).click();
};

const elsewhere = (page: Page, type: "removeApp" | "restoreApp") =>
  page.evaluate((type) => {
    const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
    const { gatewayId, target } = fixture.getState().connection;
    return fixture.invoke({ type, appId: "app-workouts", stamp: { gatewayId, target } });
  }, type);

const notification = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as FixtureWindow;
    const state = w.clawtrateFixture.getState();
    const task = state.tasksByBot.otto![0]!;
    w.clawtrateNotifications.choose({
      gatewayId: state.connection.gatewayId,
      botId: "otto",
      taskKey: task.key,
      sessionId: task.sessionId ?? "",
      card: null,
    });
  });

const hold = (page: Page, type: BridgeCommand["type"]) =>
  page.evaluate((type) => {
    const w = window as unknown as FixtureWindow;
    const fixture = w.clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === type
        ? new Promise((resolve, reject) => {
            w.finish = (refuse) =>
              refuse ? reject(new Error("Refused")) : resolve(invoke(command));
          })
        : invoke(command);
  }, type);

test.describe("apps, desktop", () => {
  test.use(contextFor(size("1440"), "dark"));

  test("#6634: an engine from before apps shows no Apps row, and finds none", async ({ page }) => {
    await openFixture(page, "scene=main");
    await expect(page.getByRole("button", { name: "Routines", exact: true })).toBeVisible();
    await expect(rail(page)).toHaveCount(0);
  });

  test("#6634: the sidebar lists the pinned apps, then those opened last, five at most, and pressing one moves no row", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=many");
    const listed = [
      "Apps",
      "Workouts",
      "Groceries",
      "Books to read",
      "Budget",
      "Watering the plants",
    ];
    expect(await rows(page)).toEqual(listed);
    await row(page, "Watering the plants").click();
    await expect(heading(page, "Watering the plants")).toBeFocused();
    await expect(row(page, "Watering the plants")).toHaveAttribute("aria-current", "page");
    expect(await rows(page)).toEqual(listed);
    // Opened from the library, an app not listed takes the place of the one opened longest ago.
    await row(page, "Apps").click();
    await view(page)
      .getByRole("button", { name: /^Sleep,/ })
      .click();
    await expect(row(page, "Sleep")).toHaveAttribute("aria-current", "page");
    expect(await rows(page)).toHaveLength(6);
  });

  test("#6634: with an app open the bots keep their numbers, and one goes to its bot", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&apps=some&${OTTO_DISK}`);
    await row(page, "Workouts").click();
    await expect(surface(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+1");
    await expect(view(page)).toHaveCount(0);
    await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto\b/);
  });

  test("#6634: the sidebar of pictures has each app as its picture, named", async ({ page }) => {
    await keepWidth(page, "railWidth", "72");
    await openFixture(page, "scene=main&apps=some");
    await expect(row(page, "Groceries")).toHaveAttribute("title", "Groceries");
    for (const each of await rail(page).getByRole("button").all()) {
      const box = (await each.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(72);
    }
    await row(page, "Groceries").click();
    await expect(heading(page, "Groceries")).toBeVisible();
    await expect(row(page, "Groceries")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  test("#6634: Search finds an app by its name and opens it", async ({ page }) => {
    await openFixture(page, "scene=main&apps=many");
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search" }).fill("dog wal");
    await page.getByRole("option", { name: /Dog walks/ }).click();
    await expect(heading(page, "Dog walks")).toBeVisible();
  });

  test("#6634: back and forward go through the chats, the library and the apps", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&apps=some&${OTTO_DISK}`);
    await row(page, "Apps").click();
    await row(page, "Workouts").click();
    await row(page, "Groceries").click();
    await page.keyboard.press(BACK);
    await expect(heading(page, "Workouts")).toBeVisible();
    await page.keyboard.press(BACK);
    await expect(heading(page, "Apps")).toBeVisible();
    await page.keyboard.press(BACK);
    await expect(view(page)).toHaveCount(0);
    await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto\b/);
    await page.keyboard.press(FORWARD);
    await page.keyboard.press(FORWARD);
    await expect(heading(page, "Workouts")).toBeVisible();
  });

  test("#7050: an unfinished entry stays in its frame through the library, a chat and another app", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&apps=some&${OTTO_DISK}`);
    await row(page, "Workouts").click();
    const weight = surface(page).frameLocator("iframe").getByLabel("Weight, kg", { exact: true });
    await weight.fill("87,5");
    await view(page).getByRole("button", { name: "Back to apps" }).click();
    await expect(view(page).locator(".a-surface[hidden][inert] iframe")).toHaveCount(1);
    await view(page).getByRole("button", { name: "Back to conversation" }).click();
    await expect(view(page)).toHaveCount(0);
    await row(page, "Groceries").click();
    await row(page, "Workouts").click();
    await expect(weight).toHaveValue("87,5");
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await expect(view(page)).toHaveCount(0);
    await row(page, "Workouts").click();
    await expect(weight).toHaveValue("87,5");
    await row(page, "Groceries").click();
    await row(page, "Workouts").click();
    await expect(weight).toHaveValue("87,5");
  });

  test("#7050: switching access to Off closes a hidden app", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await expect(surface(page).locator("iframe")).toBeVisible();
    const access = (level: "read" | "none") =>
      page.evaluate((level) => {
        const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
        const { gatewayId, target } = fixture.getState().connection;
        return fixture.invoke({
          type: "setAppAccess",
          appId: "app-workouts",
          botId: "otto",
          level,
          stamp: { gatewayId, target },
        });
      }, level);
    await access("read");
    await view(page).getByRole("button", { name: "Back to apps" }).click();
    const resting = view(page).locator(".a-surface[hidden] iframe");
    await expect(resting).toHaveCount(1);
    await access("none");
    await expect(resting).toHaveCount(0);
  });

  test("#6634: an app open as the window closes is open again in the next, and one left is not", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await expect(surface(page)).toBeVisible();
    await reloadFixture(page);
    await expect(heading(page, "Workouts")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+1");
    await expect(view(page)).toHaveCount(0);
    await reloadFixture(page);
    await expect(view(page)).toHaveCount(0);
  });

  test("#6634: Back returns to the library with focus on the app, then to the chat with focus on Apps", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Apps").press("Enter");
    await expect(heading(page, "Apps")).toBeFocused();
    const trips = view(page).getByRole("button", { name: /^Trips,/ });
    await trips.press("Enter");
    await expect(heading(page, "Trips")).toBeFocused();
    await view(page).getByRole("button", { name: "Back to apps" }).press("Enter");
    await expect(trips).toBeFocused();
    await view(page).getByRole("button", { name: "Back to conversation" }).press("Enter");
    await expect(view(page)).toHaveCount(0);
    await expect(row(page, "Apps")).toBeFocused();
  });

  test("#6634: a chat an app covers is not marked read", async ({ page }) => {
    await openFixture(page, `scene=main&apps=some&${OTTO_DISK}`);
    await row(page, "Workouts").click();
    await expect(surface(page)).toBeVisible();
    const before = (await sent(page, "markTask")).length;
    await setState(page, (state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task) =>
          task.key === "agent:otto:disk-space" ? { ...task, unread: true } : task,
        ),
      },
    }));
    await page.waitForTimeout(400);
    expect(await sent(page, "markTask")).toHaveLength(before);
    expect(
      await page.evaluate(() =>
        (window as unknown as { clawtrateChatOnScreen(): string | null }).clawtrateChatOnScreen(),
      ),
    ).toBeNull();
  });

  test("#6634: Edit with bot tags the draft in the app's own chat and keeps the person's words", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&apps=some&${OTTO_DISK}`);
    await row(page, "Workouts").click();
    await edit(page).click();
    await expect(edit(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Pip, Workout log/);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as FixtureWindow).clawtrateFixture
            .getState()
            .tasksByBot.pip!.find((task) => task.title === "Workout log")?.botId,
      ),
    ).toBe("pip");
    await expect(composer(page)).toBeFocused();
    await expect(composer(page)).toHaveValue("");
    const remove = page.getByRole("button", { name: "Remove Workouts" });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(remove).toHaveCount(0);
    await expect(composer(page)).toBeFocused();
    // Beside it, not over it: the app's end is the chat's start, and no scrim is between.
    const app = (await surface(page).boundingBox())!;
    const chat = (await page.locator(".conversation").boundingBox())!;
    expect(Math.round(app.x + app.width)).toBeLessThanOrEqual(Math.round(chat.x));
    // Its edge gives it another width.
    await page.getByRole("separator", { name: "Chat width" }).press("ArrowLeft");
    await expect
      .poll(async () => (await page.locator(".conversation").boundingBox())!.width)
      .toBeGreaterThan(chat.width);
    await page.locator(".icon-button[aria-label='Close chat']").click();
    await expect(edit(page)).toBeFocused();
    await expect(composer(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+1");
    // Finished words stay with the chat.
    await row(page, "Workouts").click();
    await edit(page).click();
    await composer(page).pressSequentially("add rest times");
    await page.locator(".icon-button[aria-label='Close chat']").click();
    await edit(page).click();
    await expect(composer(page)).toHaveValue("add rest times");
    await expect(remove).toBeVisible();
    await composer(page).press("Enter");
    await expect
      .poll(() => sent(page, "sendMessage"))
      .toMatchObject([{ app: "app-workouts", text: "add rest times" }]);
  });

  test("#6634: removing an app stays with the draft until its words are cleared", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await edit(page).click();
    await composer(page).fill("Something else");
    const remove = page.getByRole("button", { name: "Remove Workouts" });
    await remove.click();
    await page.locator(".icon-button[aria-label='Close chat']").click();
    await edit(page).click();
    await expect(composer(page)).toHaveValue("Something else");
    await expect(remove).toHaveCount(0);
    await composer(page).fill("");
    await expect(remove).toBeVisible();
  });

  test("#6634: Edit restores only the waiting message’s app until the draft goes", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&apps=some&${OTTO_DISK}`);
    await row(page, "Workouts").click();
    await edit(page).click();
    await setState(page, (state) => {
      const key = "agent:pip:workouts";
      const chat = state.transcripts[key]!;
      const waiting: OutgoingMessage = {
        id: "waiting",
        app: "budget",
        text: "Add a total",
        status: "queued",
        mode: "queue",
        runId: "later",
        messageSeq: null,
        createdAt: 1,
        leftAt: 1,
        error: null,
        attachments: [],
      };
      return {
        ...state,
        transcripts: { ...state.transcripts, [key]: { ...chat, outbox: [waiting] } },
      };
    });
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) =>
        command.type === "takeBackMessage"
          ? Promise.resolve(fixture.getState().transcripts[command.key]!.outbox[0])
          : invoke(command);
    });
    const take = page.getByTestId("shelf-row").getByRole("button", { name: "Edit" });
    const tag = page.locator('.composer [data-kind="app"]');
    await expect(tag).toHaveText(["Workouts"]);
    await take.click();
    await expect(tag).toHaveText(["Budget"]);
    await expect(composer(page)).toHaveValue("Add a total");
    await composer(page).fill("");
    await expect(tag).toHaveText(["Workouts"]);
    await take.click();
    await page.getByRole("button", { name: "Remove Budget" }).click();
    await expect(tag).toHaveCount(0);
    await composer(page).press("Enter");
    await expect.poll(() => sent(page, "sendMessage")).toHaveLength(1);
    expect((await sent(page, "sendMessage"))[0]).not.toHaveProperty("app");
    await expect(tag).toHaveText(["Workouts"]);
  });

  test("#6634: a new design is tried on a copy, then used or discarded, and pressing Preview changes nothing", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=proposed");
    await row(page, "Workouts").click();
    await view(page).getByRole("button", { name: "Preview" }).click();
    await expect(view(page)).toContainText("Trying the new design on a copy.");
    const trial = surface(page).filter({ visible: true }).frameLocator("iframe");
    await trial.getByRole("button", { name: "Log set" }).click();
    await expect(trial.getByRole("button", { name: /^Remove Squat/ }).first()).toBeVisible();
    expect(await sent(page, "writeApp")).toHaveLength(0);
    await view(page).getByRole("button", { name: "Back to yours" }).click();
    await expect(view(page)).toContainText("New design ready");
    expect(await sent(page, "useAppVersion")).toHaveLength(0);
    await view(page).getByRole("button", { name: "Use it" }).click();
    await expect(view(page)).not.toContainText("New design ready");
    await expect(heading(page, "Workouts")).toBeFocused();
    expect(await sent(page, "useAppVersion")).toMatchObject([
      { appId: "app-workouts", n: 3, proposalOnly: true },
    ]);
  });

  for (const which of ["earlier", "proposed"]) {
    const preview = async (page: Page) => {
      await openFixture(page, which === "earlier" ? "apps=some" : "apps=proposed");
      await row(page, "Workouts").click();
      if (which === "earlier") await more(page, "Workouts", "Designs…");
      await view(page).getByRole("button", { name: "Preview" }).click();
      await expect(view(page).getByText("Back to yours")).toBeVisible();
    };

    test(`#6634: the ${which} design on a copy cannot undo or export live entries`, async ({
      page,
    }) => {
      await preview(page);
      await more(page, "Workouts", "What changed…");
      const sheet = page.getByTestId("app-history");
      await expect(sheet.getByText("Show earlier changes")).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Undo" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await view(page).getByRole("button", { name: "More for Workouts" }).click();
      await expect(page.getByRole("menuitem", { name: "Export…" })).toHaveCount(0);
    });

    test(`#6634: adopting the ${which} design elsewhere keeps this preview on its copy`, async ({
      page,
    }) => {
      await preview(page);
      const version = which === "earlier" ? 1 : 3;
      await setState(
        page,
        version === 1
          ? (state) => ({
              ...state,
              apps: state.apps!.map((app) => ({ ...app, version: 1 })),
            })
          : (state) => ({
              ...state,
              apps: state.apps!.map((app) => ({ ...app, version: 3, proposed: null })),
            }),
      );
      await expect(view(page)).toContainText("This design is now in use");
      const trial = surface(page).filter({ visible: true }).frameLocator("iframe");
      await trial.getByRole("button", { name: "Log set" }).click();
      await expect(trial.getByRole("button", { name: /^Remove Squat/ }).first()).toBeVisible();
      expect(await sent(page, "writeApp")).toHaveLength(0);
      await view(page).getByRole("button", { name: "Back to yours" }).click();
      await expect(surface(page)).toHaveCount(1);
    });
  }

  test("#6634: a web address as the app name keeps both export extensions", async ({ page }) => {
    await openFixture(page, "apps=some");
    await row(page, "Workouts").click();
    await setState(page, (state) => ({
      ...state,
      apps: state.apps!.map((app) => ({ ...app, name: "https://example.org/Lifts?day=1" })),
    }));
    await more(page, "https://example.org/Lifts?day=1", "Export…");
    for (const [format, name] of [
      ["JSON", "Lifts.json"],
      ["CSV", "Lifts - sets.csv"],
    ]) {
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: `Save ${format}` }).click();
      expect((await download).suggestedFilename()).toBe(name);
    }
  });

  test("#6634: Discard keeps the design in use", async ({ page }) => {
    await openFixture(page, "scene=main&apps=proposed");
    await row(page, "Workouts").click();
    await view(page).getByRole("button", { name: "Discard" }).click();
    await expect(view(page)).not.toContainText("New design ready");
    expect(await sent(page, "setAsideAppVersion")).toMatchObject([{ appId: "app-workouts", n: 3 }]);
    expect(await sent(page, "useAppVersion")).toHaveLength(0);
  });

  test("#6634: a change the engine refuses is said, and the design still waits", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=failing");
    await row(page, "Workouts").click();
    await view(page).getByRole("button", { name: "Use it" }).click();
    await expect(view(page)).toContainText("The engine didn't take it.");
    await expect(view(page)).toContainText("New design ready");
  });

  test("#6634: Delete follows a renamed app and its entries, then closes when it goes", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Apps").click();
    await more(page, "Workouts", "Delete…");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("196");
    await page.evaluate(async () => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const { gatewayId, target } = fixture.getState().connection;
      const app = { appId: "app-workouts", stamp: { gatewayId, target } };
      await fixture.invoke({ type: "renameApp", ...app, name: "Training" });
      await fixture.invoke({
        type: "writeApp",
        ...app,
        writeId: "other",
        ops: [{ op: "remove", id: "sets-1", revision: 1 }],
      });
    });
    await expect(dialog).toHaveAccessibleName("Delete “Training”?");
    await expect(dialog).toContainText("195 entries");
    await elsewhere(page, "removeApp");
    await expect(dialog).toHaveCount(0);
    await elsewhere(page, "restoreApp");
    await expect(row(page, "Training")).toBeVisible();
    await expect(dialog).toHaveCount(0);
  });

  for (const item of ["Rename…", "Who can use it…"])
    test(`#6634: restoring an app leaves ${item} closed`, async ({ page }) => {
      await openFixture(page, "scene=main&apps=some");
      await row(page, "Workouts").click();
      await more(page, "Workouts", item);
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      await elsewhere(page, "removeApp");
      await expect(sheet).toHaveCount(0);
      await elsewhere(page, "restoreApp");
      await expect(heading(page, "Workouts")).toBeVisible();
      await expect(sheet).toHaveCount(0);
    });

  test("#6634: removing an app with More open leaves the next More press working", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Apps").click();
    await view(page).getByRole("button", { name: "More for Workouts" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await elsewhere(page, "removeApp");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await view(page).getByRole("button", { name: "More for Groceries" }).click();
    await expect(page.getByRole("menu", { name: "Groceries" })).toBeVisible();
  });

  test("#6634: when entries fail to load, Try again reads them", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (command.type !== "readAppRecords") return invoke(command);
        fixture.invoke = invoke;
        return Promise.reject(new Error("Unavailable"));
      };
    });
    await row(page, "Workouts").click();
    await expect(surface(page).getByRole("status")).toHaveText("The entries didn’t load");
    await surface(page).getByRole("button", { name: "Try again" }).click();
    await expect(
      surface(page).frameLocator("iframe").getByLabel("Reps", { exact: true }),
    ).toHaveValue("4");
  });

  test("#6634: Delete says how many entries go, and Undo puts the app back", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await more(page, "Workouts", "Delete…");
    const asks = page.getByRole("dialog", { name: "Delete “Workouts”?" });
    await expect(asks).toContainText("Its 196 entries go for good after 30 days.");
    await asks.getByRole("button", { name: "Cancel" }).click();
    expect(await sent(page, "removeApp")).toHaveLength(0);
    await more(page, "Workouts", "Delete…");
    await asks.getByRole("button", { name: "Delete" }).click();
    await expect(heading(page, "Apps")).toBeVisible();
    await expect(row(page, "Workouts")).toHaveCount(0);
    await view(page).getByRole("button", { name: "Undo" }).click();
    await expect(row(page, "Workouts")).toBeVisible();
  });

  test("#6634: Unpin takes an app off its place and deletes nothing", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Groceries").click();
    const pin = view(page).getByRole("button", { name: "Pin", exact: true });
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "false");
    expect(await sent(page, "removeApp")).toHaveLength(0);
  });

  test("#6634: Rename gives an app its name, colour and icon in one save", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Groceries").click();
    await more(page, "Groceries", "Rename…");
    const sheet = page.getByTestId("app-look");
    await expect(sheet.getByRole("textbox", { name: "Name" })).toBeFocused();
    await sheet.getByRole("textbox", { name: "Name" }).fill("Shopping");
    await sheet.getByRole("radio", { name: "leaf" }).click();
    await sheet
      .getByRole("radiogroup", { name: "Colour" })
      .getByRole("radio", { checked: true })
      .press("Home");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(heading(page, "Shopping")).toBeVisible();
    expect(await sent(page, "renameApp")).toMatchObject([
      { appId: "app-shopping", name: "Shopping", icon: "leaf", tint: "green" },
    ]);
  });

  test("#6634: Who can use it starts every other bot at Off and keeps a choice", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await more(page, "Workouts", "Who can use it…");
    const sheet = page.getByTestId("app-access");
    await expect(sheet).toContainText("Reads and changes");
    const otto = sheet.getByRole("button", { name: /^Otto/ });
    await expect(otto).toContainText("Off");
    await pickFrom(otto, "Can read");
    await expect(otto).toContainText("Can read");
    expect(await sent(page, "setAppAccess")).toMatchObject([
      { appId: "app-workouts", botId: "otto", level: "read" },
    ]);
  });

  test("#7430: choosing between bots of one name changes only the one picked", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await setState(page, (state) => ({
      ...state,
      bots: state.bots.map((bot) => {
        if (bot.id === "pip") return { ...bot, name: "Reed", theme: "Fitness" };
        if (bot.id === "marlow") return { ...bot, name: "Reed", theme: "Invoices" };
        if (bot.id === "otto") return { ...bot, name: "Reed", theme: "Travel" };
        return bot;
      }),
    }));
    await row(page, "Workouts").click();
    await more(page, "Workouts", "Who can use it…");
    const sheet = page.getByTestId("app-access");
    await expect(sheet.getByText("Reed · Fitness", { exact: true })).toBeVisible();
    await expect(sheet.getByText("Reed · Travel", { exact: true })).toBeVisible();
    await pickFrom(sheet.getByRole("button", { name: "Reed · Travel: Off" }), "Can change");
    await expect(sheet.getByRole("button", { name: "Reed · Invoices: Off" })).toBeVisible();
    expect(await sent(page, "setAppAccess")).toMatchObject([
      { appId: "app-workouts", botId: "otto", level: "change" },
    ]);
  });

  test("#6634: switching access back to Off while the grant is being read revokes it", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await more(page, "Workouts", "Who can use it…");
    const otto = page.getByTestId("app-access").getByRole("button", { name: /^Otto/ });
    await expect(otto).toContainText("Off");
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (command.type !== "readApp") return invoke(command);
        fixture.invoke = invoke;
        return new Promise(() => {});
      };
    });
    await pickFrom(otto, "Can change");
    await pickFrom(otto, "Off");
    expect(await sent(page, "setAppAccess")).toMatchObject([
      { level: "change" },
      { level: "none" },
    ]);
    await expect(otto).toContainText("Off");
  });

  test("#6634: the access sheet reads the levels again after a reconnect", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await more(page, "Workouts", "Who can use it…");
    const sheet = page.getByTestId("app-access");
    const otto = sheet.getByRole("button", { name: /^Otto/ });
    await expect(otto).toContainText("Off");
    const reads = (await sent(page, "readApp")).length;
    await setState(page, (state) => ({
      ...state,
      connection: { ...state.connection, status: "reconnecting" },
    }));
    await expect(sheet).toContainText("Not connected");
    await setState(page, (state) => ({
      ...state,
      connection: { ...state.connection, status: "connected" },
    }));
    await expect(otto).toContainText("Off");
    expect(await sent(page, "readApp")).toHaveLength(reads + 1);
  });

  test("#6634: a new app is asked of the bot chosen, and its chat opens", async ({ page }) => {
    await openFixture(page, "scene=main&apps=none");
    await row(page, "Apps").click();
    await page.getByTestId("new-app").click();
    const sheet = page.getByTestId("new-app-sheet");
    await expect(sheet.getByRole("button", { name: "Start" })).toBeDisabled();
    await sheet.getByRole("button", { name: "Use the Groceries example" }).click();
    const box = sheet.getByRole("textbox", { name: "What should it do?" });
    await expect(box).toHaveValue(/^Keep our grocery list/);
    await expect(box).toBeFocused();
    // Closed, what was typed is still there.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.getByTestId("new-app").click();
    await expect(box).toHaveValue(/^Keep our grocery list/);
    await sheet.getByRole("button", { name: "Start" }).click();
    await expect(view(page)).toHaveCount(0);
    expect(await sent(page, "createTask")).toMatchObject([
      { botId: "otto", text: expect.stringMatching(/^Make me an app: Keep our grocery list/) },
    ]);
  });

  test("#6634: New app waits for a new choice when its bot becomes unavailable", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Apps").click();
    await page.getByTestId("new-app").click();
    const sheet = page.getByTestId("new-app-sheet");
    const picker = sheet.getByRole("button", { name: /^Bot:/ });
    await pickFrom(picker, "Pip");
    await sheet.getByRole("textbox").fill("My lifts");
    await setState(page, (state) => ({
      ...state,
      bots: state.bots.map((bot) => (bot.id === "pip" ? { ...bot, cantChat: true } : bot)),
    }));
    await expect(sheet.getByRole("alert")).toContainText("Choose another bot");
    const start = sheet.getByRole("button", { name: "Start" });
    await expect(start).toBeDisabled();
    await sheet.getByRole("textbox").press("Control+Enter");
    expect(await sent(page, "createTask")).toHaveLength(0);
    await page.keyboard.press("Escape");
    await setState(page, (state) => ({
      ...state,
      bots: state.bots.filter((bot) => bot.id === "otto"),
    }));
    await page.getByTestId("new-app").click();
    await expect(start).toBeDisabled();
    await pickFrom(picker, "Otto");
    await expect(sheet.getByRole("textbox")).toHaveValue("My lifts");
    await start.click();
    expect(await sent(page, "createTask")).toMatchObject([{ botId: "otto" }]);
  });

  test("#6634: with one bot, a new app asks for no bot", async ({ page }) => {
    await openFixture(page, "scene=main&apps=one-bot");
    await row(page, "Apps").click();
    await page.getByTestId("new-app").click();
    const sheet = page.getByTestId("new-app-sheet");
    await expect(sheet.getByRole("textbox")).toBeFocused();
    await expect(sheet.getByRole("button", { name: /^Bot/ })).toHaveCount(0);
  });

  test("#6634: a member can see history and export, and Pin joins them on a phone", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await setState(page, (state) => ({
      ...state,
      connection: { ...state.connection, canManage: false },
    }));
    await row(page, "Workouts").click();
    const button = view(page).getByRole("button", { name: "More for Workouts" });
    await expect(view(page).getByRole("button", { name: "Pin", exact: true })).toBeVisible();
    const reads = ["Designs…", "What changed…", "Export…"];
    await button.click();
    await expect(page.getByRole("menuitem")).toHaveText(reads);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    await button.click();
    await expect(page.getByRole("menuitem")).toHaveText(["Unpin", ...reads]);
  });

  test("#6634: a device that only reads opens an app and changes nothing", async ({ page }) => {
    await openFixture(page, "scene=main&apps=proposed&access=read");
    await row(page, "Workouts").click();
    await expect(view(page).getByRole("button")).toHaveText(["", "", "Preview"]);
    await expect(edit(page)).toHaveCount(0);
    await row(page, "Apps").click();
    await expect(page.getByTestId("new-app")).toHaveCount(0);
    expect(await sent(page, "openedApp")).toHaveLength(0);
  });

  test("#6634: an app deleted elsewhere says so and leads back to the rest", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await setState(page, (state) => ({
      ...state,
      apps: state.apps!.filter((app) => app.id !== "app-workouts"),
    }));
    await expect(heading(page, "This app isn't here")).toBeVisible();
    await view(page).getByRole("button", { name: "Back to apps" }).last().click();
    await expect(heading(page, "Apps")).toBeVisible();
  });

  test("#6634: Back can return to an empty Apps library", async ({ page }) => {
    await openFixture(page, "scene=main&apps=none");
    await row(page, "Apps").click();
    await view(page).getByRole("button", { name: "Back to conversation" }).click();
    await page.keyboard.press(BACK);
    await expect(page.getByTestId("apps-empty")).toBeVisible();
  });

  test("#6634: deleting the ninth app leaves a search that can be cleared", async ({ page }) => {
    await openFixture(page, "scene=main&apps=many");
    await setState(page, (state) => ({ ...state, apps: state.apps!.slice(0, 9) }));
    await row(page, "Apps").click();
    const search = view(page).getByRole("searchbox");
    await search.fill("Grocer");
    await more(page, "Groceries", "Delete…");
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await expect(view(page).getByText("No apps match")).toBeVisible();
    await expect(search).toHaveValue("Grocer");
    await search.press("Escape");
    await expect(view(page).locator("[data-app]")).toHaveCount(8);
  });

  test("#6634: saving a colour keeps a name changed on another device", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Groceries").click();
    await more(page, "Groceries", "Rename…");
    const sheet = page.getByTestId("app-look");
    await sheet
      .getByRole("radiogroup", { name: "Colour" })
      .getByRole("radio", { checked: true })
      .press("Home");
    await setState(page, (state) => ({
      ...state,
      apps: state.apps!.map((app) =>
        app.id === "app-shopping" ? { ...app, name: "Shopping" } : app,
      ),
    }));
    await sheet.getByRole("button", { name: "Save" }).click();
    const [command] = await sent(page, "renameApp");
    expect(command).toMatchObject({ tint: "green" });
    expect(command).not.toHaveProperty("name");
    expect(command).not.toHaveProperty("icon");
    await expect(heading(page, "Shopping")).toBeVisible();
  });

  test("#6634: Escape returns from both sheets to the app's More button", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    for (const label of ["Rename…", "Who can use it…"]) {
      await more(page, "Workouts", label);
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(view(page).getByRole("button", { name: "More for Workouts" })).toBeFocused();
    }
  });

  test("#6634: Back into Apps closes Work", async ({ page }) => {
    await openFixture(page, `scene=main&apps=some&panel=closed&${OTTO_DISK}`);
    await row(page, "Apps").click();
    await page.keyboard.press("ControlOrMeta+1");
    await page.getByRole("button", { name: "Show work panel" }).click();
    await expect(page.getByTestId("work-panel")).toBeVisible();
    await page.keyboard.press(BACK);
    await expect(heading(page, "Apps")).toBeVisible();
    await page.keyboard.press(FORWARD);
    await expect(page.getByRole("button", { name: "Show work panel" })).toBeVisible();
  });

  test("#7404: with an app and its chat, the Work Panel command shows Work beside the chat", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&apps=some&panel=closed&${OTTO_DISK}`);
    await row(page, "Workouts").click();
    await edit(page).click();
    await expect(composer(page)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+\\");
    await expect(page.getByTestId("work-panel")).toBeVisible();
    await expect(composer(page)).toBeVisible();
    await expect(view(page)).toHaveCount(0);
  });

  test("#6634: Rename stays open until its save finishes", async ({ page }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await more(page, "Workouts", "Rename…");
    const sheet = page.getByTestId("app-look");
    await sheet.getByRole("textbox").fill("Training");
    await hold(page, "renameApp");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet.getByRole("button", { name: "Close" })).toBeDisabled();
  });

  test("#6634: an unanswered Start asks the person to check the new task before sending again", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=none");
    await row(page, "Apps").click();
    await page.getByTestId("new-app").click();
    const sheet = page.getByTestId("new-app-sheet");
    await sheet.getByRole("textbox").fill("My lifts");
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) =>
        command.type === "createTask"
          ? Promise.reject(
              Object.assign(new Error("Disconnected"), { unanswered: true, taskMade: true }),
            )
          : invoke(command);
    });
    await sheet.getByRole("button", { name: "Start" }).click();
    await expect(sheet.getByRole("alert")).toContainText(
      "Check the new task before sending again.",
    );
    await expect(sheet.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  test("#6634: a notification leaves the New app draft for its chosen bot", async ({ page }) => {
    await openFixture(page, "scene=main&apps=none&notify=on");
    await row(page, "Apps").click();
    await page.getByTestId("new-app").click();
    const sheet = page.getByTestId("new-app-sheet");
    await pickFrom(sheet.getByRole("button", { name: /^Bot:/ }), "Pip");
    await sheet.getByRole("textbox").fill("My lifts");
    await notification(page);
    await expect(view(page)).toHaveCount(0);
    await row(page, "Apps").click();
    await page.getByTestId("new-app").click();
    await expect(sheet.getByRole("textbox")).toHaveValue("My lifts");
    await expect(sheet.getByRole("button", { name: /^Bot:/ })).toContainText("Pip");
  });

  for (const newer of ["", "Track the garden"])
    test(`#6634: a late refusal after a notification ${newer ? "keeps newer words" : "returns the app description"}`, async ({
      page,
    }) => {
      await openFixture(page, "scene=main&apps=none&notify=on");
      await row(page, "Apps").click();
      await page.getByTestId("new-app").click();
      const sheet = page.getByTestId("new-app-sheet");
      await sheet.getByRole("textbox").fill("My lifts");
      await hold(page, "createTask");
      await sheet.getByRole("button", { name: "Start" }).click();
      await notification(page);
      await expect(view(page)).toHaveCount(0);
      await row(page, "Apps").click();
      await page.getByTestId("new-app").click();
      await expect(sheet.getByRole("textbox")).toHaveValue("");
      if (newer) await sheet.getByRole("textbox").fill(newer);
      await page.evaluate(() => (window as unknown as FixtureWindow).finish(true));
      await expect(sheet.getByRole("textbox")).toHaveValue(newer || "My lifts");
    });

  for (const type of ["createTask", "removeApp"] as const)
    test(`#6634: a late ${type} answer leaves the notification's chat open`, async ({ page }) => {
      await openFixture(page, "scene=main&apps=some&notify=on");
      await row(page, "Apps").click();
      await hold(page, type);
      if (type === "createTask") {
        await page.getByTestId("new-app").click();
        const sheet = page.getByTestId("new-app-sheet");
        await pickFrom(sheet.getByRole("button", { name: /^Bot:/ }), "Pip");
        await sheet.getByRole("textbox").fill("My lifts");
        await sheet.getByRole("button", { name: "Start" }).click();
      } else {
        await more(page, "Workouts", "Delete…");
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
      }
      await notification(page);
      await expect(view(page)).toHaveCount(0);
      await page.evaluate(() => (window as unknown as FixtureWindow).finish());
      await expect.poll(() => sent(page, type)).toHaveLength(1);
      await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Otto\b/);
      await expect(view(page)).toHaveCount(0);
    });

  test("#6634: New app cannot close while Start is waiting for its chat", async ({ page }) => {
    await openFixture(page, "scene=main&apps=none");
    await row(page, "Apps").click();
    await page.getByTestId("new-app").click();
    const sheet = page.getByTestId("new-app-sheet");
    await sheet.getByRole("textbox").fill("My lifts");
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) =>
        command.type === "createTask" ? new Promise(() => {}) : invoke(command);
    });
    await sheet.getByRole("button", { name: "Start" }).click();
    await expect(sheet.getByRole("button", { name: "Starting…" })).toBeDisabled();
    await expect(sheet.getByRole("button", { name: "Close" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeVisible();
  });

  test("#6634: deleting a saved page explains that its settings go with it", async ({ page }) => {
    await openFixture(page, "scene=main&apps=filled");
    await row(page, "Apps").click();
    await more(page, "Garden club budget", "Delete…");
    await expect(page.getByRole("dialog")).toContainText(
      "What you set on this page goes for good after 30 days.",
    );
  });

  for (const answer of ["success", "refusal"]) {
    test(`#6634: a late design ${answer} leaves a newer preview open and focused`, async ({
      page,
    }) => {
      await openFixture(page, "scene=main&apps=proposed");
      await row(page, "Workouts").click();
      await page.evaluate((answer) => {
        const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type === "useAppVersion") {
            await new Promise<void>((resolve) =>
              window.addEventListener("answer-design", () => resolve(), { once: true }),
            );
            if (answer === "refusal") throw new Error("That version isn't waiting for an answer.");
          }
          return invoke(command);
        };
      }, answer);
      const preview = async (earlier: boolean) => {
        if (earlier) await more(page, "Workouts", "Designs…");
        const where = earlier ? page.getByTestId("app-history") : view(page);
        await where.getByRole("button", { name: "Preview" }).click();
      };
      const back = view(page).getByRole("button", { name: "Back to yours" });
      await preview(answer === "success");
      await view(page)
        .getByRole("button", { name: answer === "success" ? "Use this design" : "Use it" })
        .click();
      await back.click();
      await preview(answer === "refusal");
      await expect(back).toBeFocused();
      await page.evaluate(() => window.dispatchEvent(new Event("answer-design")));
      if (answer === "refusal")
        await expect(view(page)).toContainText("That version isn't waiting for an answer.");
      else await expect.poll(() => sent(page, "useAppVersion")).toHaveLength(1);
      await expect(back).toBeFocused();
      await expect(surface(page)).toHaveCount(2);
    });
  }

  test("#6634: a design discarded elsewhere stops being offered on refusal", async ({ page }) => {
    await openFixture(page, "scene=main&apps=proposed");
    await row(page, "Workouts").click();
    await page.evaluate(() => {
      const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) =>
        command.type === "useAppVersion"
          ? Promise.reject(new Error("That version isn't waiting for an answer."))
          : invoke(command);
    });
    await view(page).getByRole("button", { name: "Preview" }).click();
    await view(page).getByRole("button", { name: "Use it" }).click();
    await expect(view(page)).toContainText("That version isn't waiting for an answer.");
    await expect(view(page).getByRole("button", { name: "Use it" })).toHaveCount(0);
    await expect(surface(page)).toHaveCount(1);
    await setState(page, (state) => ({
      ...state,
      apps: state.apps!.map((app) => ({ ...app, proposed: 4 })),
    }));
    await expect(view(page)).toContainText("New design ready");
  });

  test("#6634: the open app takes one row in its chat and the live card keeps an unfinished set", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&apps=chat`);
    const card = page.getByTestId("app-card");
    const weight = card.frameLocator("iframe").getByLabel("Weight, kg", { exact: true });
    await weight.fill("87,5");
    await card.getByRole("button", { name: "Save to Apps" }).click();
    await card.getByRole("button", { name: "Open in Apps" }).click();
    // The card keeps the weight locally, but the set is still unfinished.
    await page
      .getByRole("alertdialog", { name: "Open in Apps?" })
      .getByRole("button", { name: "Open in Apps" })
      .click();
    await edit(page).click();
    await expect(card).toBeVisible();
    await expect(card).toHaveText("Workouts", { useInnerText: true });
    await expect(card.locator("iframe")).not.toBeVisible();
    await expect(view(page).locator("iframe")).toBeVisible();
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(weight).toHaveValue("87,5");
    await weight.fill("92,5");
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(card.locator("iframe")).toBeHidden();
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(weight).toHaveValue("92,5");
    await page.locator(".icon-button[aria-label='Close chat']").click();
    await view(page).getByRole("button", { name: "Back to apps" }).click();
    await view(page).getByRole("button", { name: "Back to conversation" }).click();
    await expect(weight).toHaveValue("92,5");
  });

  test("#6634: at twice the text size nothing leaves the pane", async ({ page }) => {
    await openFixture(page, "scene=main&apps=long");
    await page.evaluate(() => (document.documentElement.style.zoom = "2"));
    await row(page, "Apps").click();
    const wide = () => view(page).evaluate((pane) => pane.scrollWidth - pane.clientWidth);
    expect(await wide()).toBeLessThanOrEqual(0);
    await view(page).locator("[data-app]").first().click();
    await expect(edit(page)).toBeInViewport();
    expect(await wide()).toBeLessThanOrEqual(0);
  });
});

test.describe("apps, 1100", () => {
  test.use(contextFor(size("1100"), "dark"));

  test("#6634: the chat fits beside a 400px app down to 340px, then Escape closes the overlay", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await row(page, "Workouts").click();
    await edit(page).click();
    await expect(composer(page)).toBeFocused();
    const edge = page.getByRole("separator", { name: "Chat width" });
    await edge.press("Home");
    await expect(page.locator(".conversation")).toHaveCSS("width", "340px");
    const rect = (await edge.boundingBox())!;
    await page.mouse.move(rect.x + 4, rect.y + 50);
    await page.mouse.down();
    await page.mouse.move(rect.x - 100, rect.y + 50);
    await page.mouse.up();
    await expect(view(page)).toHaveCSS("width", "400px");
    await expect(page.locator(".drawer-scrim:visible")).toHaveCount(0);
    await surface(page).frameLocator("iframe").getByRole("button", { name: "Log set" }).focus();
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(edge).toHaveCount(0);
    await expect(page.locator(".drawer-scrim:visible")).toBeVisible();
    await expect(composer(page)).toBeFocused();
    await composer(page).dispatchEvent("keydown", { key: "Escape", isComposing: true });
    const dialog = page.getByRole("dialog", { name: "Conversation" });
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    const first = dialog.getByRole("button").first();
    await first.press("Shift+Tab");
    expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Tab");
    await expect(first).toBeFocused();
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(edge).toBeVisible();
    const close = page.locator(".icon-button[aria-label='Close chat']");
    await close.focus();
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(dialog).toBeVisible();
    await expect(close).toBeFocused();
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(edge).toBeVisible();
    await close.blur();
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(dialog).toBeVisible();
    await expect(page.locator("body")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(composer(page)).toHaveCount(0);
    await expect(edit(page)).toBeFocused();
  });
});

test.describe("apps, phone", () => {
  test.use(contextFor(size("phone"), "dark"));

  test("#6634: on a phone an app opens from the list, and Back goes to the apps, then the list", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&apps=some");
    await showList(page);
    await row(page, "Workouts").tap();
    await expect(surface(page)).toBeVisible();
    await edit(page).tap();
    await page.locator(".icon-button[aria-label='Close chat']").tap();
    await expect(surface(page)).toBeVisible();
    await view(page).getByRole("button", { name: "Back to apps" }).tap();
    await view(page).getByRole("button", { name: "Back to bots" }).tap();
    await expect(row(page, "Apps")).toBeVisible();
  });
});
