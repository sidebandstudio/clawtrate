// Delete bot… (docs/parity.md F-050, F-276, F-464) in the fixture mode: the
// dialog's list of what goes and what stays, the workspace folder box and its
// shared-folder rule, a read-only connection, a partial cleanup that sends nothing more,
// and the Main Bot, which has no Delete. The fixture's gateway answers the
// delete; bot-delete.ts in the fixture lists its states.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, hold, openFixture, release, settle, SIZES } from "./fixture.ts";

// The gateway's delete, with its workspace folder box (`gateway=on`).
const PIP = "gateway=on&scene=main&bot=pip&panel=open&tab=settings";

const sentDeletes = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
    ).clawtrateFixture.sent.filter((command) => command.type === "deleteBot"),
  );

/** Change the fixture's connection, as another gateway or access would. */
const setConnection = (page: Page, change: Record<string, unknown>) =>
  page.evaluate(
    (patch) =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(next: (state: { connection: Record<string, unknown> }) => unknown): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, ...patch },
      })),
    change,
  );

async function openDelete(page: Page, query: string) {
  await openFixture(page, `${PIP}&${query}`, "light");
  await page.getByRole("button", { name: "Delete bot…" }).click();
  const dialog = page.getByTestId("delete-bot");
  await expect(dialog.getByRole("heading", { name: "Delete Pip?" })).toBeVisible();
  return dialog;
}

for (const size of SIZES) {
  const wide = size.name === "1440" || size.phone === true;
  test.describe(size.name, () => {
    test.use(contextFor(size, "light"));

    test("F-050: the delete dialog names the bot, lists what goes and what stays, and asks first", async ({
      page,
    }) => {
      const dialog = await openDelete(page, "access=admin");
      await expect(page.getByRole("alertdialog", { name: "Delete Pip?" })).toBeVisible();
      await expect(dialog.getByText("Deleting Pip can't be undone.")).toBeVisible();
      await expect(dialog.getByTestId("delete-goes")).toContainText(
        "Pip, with its settings and its place in your sidebar",
      );
      await expect(dialog.getByTestId("delete-stays")).toContainText(
        "Its workspace folder, with its files and memory",
      );
      const box = dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" });
      await expect(box).not.toBeChecked();
      // The name to type is the first thing focused; Delete waits for it.
      await expect(dialog.getByTestId("delete-type")).toBeFocused();
      await expect(dialog.getByRole("button", { name: "Delete Pip" })).toBeDisabled();
      await expect(dialog.getByTestId("delete-final")).toHaveText(
        "Pip and its tasks won't come back.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-confirm-${size.name}.png`);
    });

    test("F-050: a partial cleanup says what is left, that the gateway's machine is where it is handled, and offers nothing that sends", async ({
      page,
    }) => {
      const dialog = await openDelete(page, "access=admin&delresult=partial");
      await dialog
        .getByRole("checkbox", { name: "Also remove this bot's workspace folder" })
        .check();
      await dialog.getByTestId("delete-type").fill("Pip");
      await dialog.getByRole("button", { name: "Delete Pip" }).click();
      await expect(
        dialog.getByRole("heading", { name: "Pip was deleted, but some of it is left" }),
      ).toBeVisible();
      await expect(dialog.getByTestId("delete-result")).toContainText(
        "Couldn't move to the Trash: /srv/clawtrate/agents/pip. Operation not permitted",
      );
      await expect(dialog.getByTestId("delete-result")).toContainText(
        "What is left has to be handled on the gateway's machine.",
      );
      // The dialog's own close and Close: nothing that sends.
      await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await expect(dialog.getByRole("button")).toHaveCount(2);
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-partial-${size.name}.png`);
    });

    if (!wide) return;

    test("F-276: ticked, the workspace folder moves to what goes, with its path, if no other bot uses it", async ({
      page,
    }) => {
      const dialog = await openDelete(page, "access=admin");
      await dialog
        .getByRole("checkbox", { name: "Also remove this bot's workspace folder" })
        .check();
      await expect(dialog.getByTestId("delete-goes")).toContainText(
        "Its workspace folder, with its files and memory, if no other bot uses it: /srv/clawtrate/workspaces/pip",
      );
      await expect(dialog.getByTestId("delete-stays")).not.toContainText("Its workspace folder");
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-folder-${size.name}.png`);
    });

    test("F-464: a folder another bot uses can't be removed, and says who uses it", async ({
      page,
    }) => {
      const dialog = await openDelete(page, "access=admin&delshared=1");
      const box = dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" });
      await expect(box).toBeDisabled();
      await expect(box).not.toBeChecked();
      await expect(dialog.getByText("Also used by Marlow", { exact: true })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-shared-${size.name}.png`);
    });

    test("F-050: a read-only connection sees the list and no Delete", async ({ page }) => {
      const dialog = await openDelete(page, "access=read");
      await expect(dialog.getByTestId("delete-goes")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Delete Pip" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-read-only-${size.name}.png`);
    });
  });
}

const STOPS =
  "Clawtrate will cancel this bot's queued work and ask it to stop any work in progress. Other bots can keep working.";

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  for (const theme of ["dark", "light"] as const)
    test.describe(`on the engine ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("F-050: on the engine, the delete dialog says ahead what happens to the bot's work, for either folder choice, and nothing goes until it is confirmed", async ({
        page,
      }) => {
        await openFixture(page, `${PIP}&access=admin`, theme);
        await setConnection(page, {
          engine: true,
          computer: "this Mac",
          gatewayRequestedScopes: [],
        });
        await page.getByRole("button", { name: "Delete bot…" }).click();
        const dialog = page.getByTestId("delete-bot");
        const alert = page.getByRole("alertdialog", { name: "Delete Pip?" });
        await expect(alert).toBeVisible();
        // Beside what doesn't come back, ahead of the name entry, and announced with the dialog.
        const stops = dialog.getByTestId("delete-stops");
        await expect(stops).toHaveText(STOPS);
        await expect(alert).toHaveAccessibleDescription(
          new RegExp(`${STOPS.replace(/[.?]/g, "\\$&")}$`),
        );
        const final = dialog.getByTestId("delete-final");
        const field = dialog.getByRole("textbox");
        expect(
          await stops.evaluate(
            (el, [final, field]) =>
              Boolean(
                final!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING &&
                el.compareDocumentPosition(field!) & Node.DOCUMENT_POSITION_FOLLOWING,
              ),
            [await final.elementHandle(), await field.elementHandle()],
          ),
        ).toBe(true);
        // Only what doesn't come back is red: what happens to the work is in the dialog's own grey.
        const color = (el: Element) => getComputedStyle(el).color;
        expect(await final.evaluate(color)).not.toBe(await stops.evaluate(color));
        expect(await stops.evaluate(color)).toBe(
          await dialog
            .getByText("You can undo this for a few seconds after you delete Pip.")
            .evaluate(color),
        );
        // Kept on disk, and gone for the app once Undo is: the lists agree with the red line.
        await expect(dialog.getByTestId("delete-stays")).toContainText(
          "Its tasks, with the files sent in them, and its routines",
        );
        // One or the other, never both.
        await expect(dialog).not.toContainText("can't be undone");
        // This device isn't told of accounts or links here, so both are named.
        await expect(dialog.getByTestId("delete-goes")).toContainText(
          "Any access to your accounts, any Slack or Discord link, and work queued or in progress; Undo doesn't bring these back",
        );
        await expect(final).toHaveText(
          "Once Undo is gone, the app can't bring Pip and its tasks back.",
        );
        await settle(page);
        await expect(page).toHaveScreenshot(`delete-bot-engine-${theme}-${size.name}.png`);
        // The same with the folder box ticked; nothing about work in progress now, and no count.
        const box = dialog.getByRole("checkbox", { name: "Also remove this bot's folder" });
        await box.check();
        await expect(stops).toHaveText(STOPS);
        await expect(dialog.getByTestId("delete-goes")).toContainText(
          "Its tasks, with the files sent in them",
        );
        // With its folder the bot goes for good: no Undo, and the dialog says so.
        await expect(dialog.getByText("Deleting Pip can't be undone.")).toBeVisible();
        await expect(dialog).not.toContainText("You can undo this");
        await expect(final).toHaveText("Pip and its tasks won't come back.");
        await settle(page);
        await expect(page).toHaveScreenshot(`delete-bot-engine-folder-${theme}-${size.name}.png`);
        await expect(dialog).not.toContainText(
          /working now|is working|\d+ (?:task|turn|run)s? (?:running|queued)/i,
        );
        await box.uncheck();
        // Nothing of any kind is sent until the name is typed and Delete is pressed.
        expect(await sentDeletes(page)).toEqual([]);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        expect(await sentDeletes(page)).toEqual([]);
      });
    });

const SAVED_APPS = "Your 2 saved apps stay in Apps (Workouts, Shopping list).";

for (const size of [
  { name: "1024", width: 1024, height: 768 },
  ...SIZES.filter((each) => each.phone),
])
  test.describe(`saved apps before scrolling ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#8093: Delete bot shows which saved apps stay without scrolling past routines", async ({
      page,
    }) => {
      await openFixture(
        page,
        `${PIP}&access=admin&delapps=1&delroutines=team&delwaiting=team`,
        "dark",
      );
      await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
      await page.getByRole("button", { name: "Delete bot…" }).click();
      const dialog = page.getByRole("alertdialog", { name: "Delete Pip?" });
      await expect(dialog.getByTestId("delete-teams")).toContainText("Marlow is waiting");
      await expect(dialog.getByTestId("delete-routines")).toContainText("Stock check");
      await expect(dialog.getByText(SAVED_APPS)).toBeInViewport({ ratio: 1 });
      await expect(dialog).toHaveAccessibleDescription(/Your 2 saved apps stay in Apps/);
    });
  });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(`a bot with apps ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#7785: deleting a bot names its saved apps among what stays, with its folder kept or not", async ({
      page,
    }) => {
      await openFixture(page, `${PIP}&access=admin&delapps=1`, "dark");
      await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
      await page.getByRole("button", { name: "Delete bot…" }).click();
      const dialog = page.getByTestId("delete-bot");
      const goes = dialog.getByTestId("delete-goes").getByRole("listitem");
      const kept = dialog.getByText(SAVED_APPS);
      await expect(kept).toBeInViewport({ ratio: 1 });
      await expect(goes).toHaveText([
        "Pip, with its settings and its place in your sidebar",
        /Undo doesn't bring these back$/,
      ]);
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-engine-apps-dark-${size.name}.png`);
      await dialog.getByRole("checkbox", { name: "Also remove this bot's folder" }).check();
      await expect(kept).toBeVisible();
      await expect(goes).toHaveText([
        "Pip, with its settings and its place in your sidebar",
        "Its tasks, with the files sent in them",
        "Its routines",
        "Its folder, with its job, instructions, memory, skills and files",
      ]);
    });
  });

const sentRestores = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((command) => command.type === "restoreBot").length,
  );

const sentMessages = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((command) => command.type === "sendMessage").length,
  );

/** Pip deleted on the engine with its folder kept: the notice that says so, with Undo. */
async function deletedOnEngine(page: Page, theme: "dark" | "light", query = "") {
  await openFixture(page, `${PIP}&access=admin${query}`, theme);
  await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
  await page.getByRole("button", { name: "Delete bot…" }).click();
  const dialog = page.getByTestId("delete-bot");
  await dialog.getByTestId("delete-type").fill("Pip");
  await dialog.getByRole("button", { name: "Delete Pip" }).click();
  const notice = page.getByTestId("rail-notice");
  await expect(notice).toContainText("Pip was deleted");
  await expect(dialog).toHaveCount(0);
  // Held while the pointer is on it.
  await notice.hover();
  return notice;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  for (const theme of ["dark", "light"] as const)
    test.describe(`Undo ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#4726: a deleted bot is said gone with Undo, which is sent once and puts the bot back", async ({
        page,
      }) => {
        const notice = await deletedOnEngine(page, theme);
        await settle(page);
        await expect(page).toHaveScreenshot(`delete-bot-undo-${theme}-${size.name}.png`);
        await notice.getByRole("button", { name: "Undo" }).click();
        await expect(page.getByText("Pip is back", { exact: true })).toBeAttached();
        await expect(notice).toHaveCount(0);
        expect(await sentRestores(page)).toBe(1);
      });

      test("#4726: an Undo that can't bring the bot back says why and isn't offered again", async ({
        page,
      }) => {
        const notice = await deletedOnEngine(page, theme, "&delresult=undofails");
        await notice.getByRole("button", { name: "Undo" }).click();
        await expect(notice).toContainText("Couldn't bring Pip back. Its folder is gone.");
        await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(0);
        await notice.hover();
        await settle(page);
        await expect(page).toHaveScreenshot(`delete-bot-undo-failed-${theme}-${size.name}.png`);
      });
    });

/** Whether the middle of `target` is on screen with nothing drawn over it. */
const uncovered = (target: Locator) =>
  target.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(`a team helper ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test("#6783: deleting a team's helper names the lead whose report pauses, Cancel sends nothing, and Undo says when it runs next", async ({
      page,
    }) => {
      const notice = page.getByTestId("rail-notice");
      const dialog = page.getByTestId("delete-bot");
      await openFixture(page, `${PIP}&access=admin&delroutines=team`, "light");
      await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
      await page.getByRole("button", { name: "Delete bot…" }).click();
      const routines = dialog.getByTestId("delete-routines");
      await expect(routines.getByRole("listitem")).toHaveText([
        "Marlow’s team routine Weekly totals, due tomorrow at 8:15 AM",
        "Stock check, due tomorrow at 8:30 AM",
      ]);
      const check = routines.getByText("Team routines pause until you check the team.");
      await check.scrollIntoViewIfNeeded();
      expect(await uncovered(check)).toBe(true);
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-team-routine-${size.name}.png`);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      expect(await sentDeletes(page)).toEqual([]);

      await page.getByRole("button", { name: "Delete bot…" }).click();
      await dialog.getByTestId("delete-type").fill("Pip");
      await dialog.getByRole("button", { name: "Delete Pip" }).click();
      await expect(notice).toContainText("Pip was deleted");
      await expect(dialog).toHaveCount(0);
      const undo = notice.getByRole("button", { name: "Undo" });
      expect(await uncovered(undo)).toBe(true);
      await undo.click();
      const back = notice.getByText(
        "Pip is back. Marlow’s team routine Weekly totals is due tomorrow at 8:15 AM.",
      );
      await expect(back).toBeVisible();
      expect(await uncovered(back)).toBe(true);
      expect(await sentRestores(page)).toBe(1);
    });
  });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(`a helper being waited for ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test("#6680: deleting a helper names the lead that waits and its team before anything is sent, Cancel leaves the wait, and Undo asks nothing again", async ({
      page,
    }) => {
      const dialog = page.getByTestId("delete-bot");
      const waits = dialog.getByTestId("delete-teams").getByRole("paragraph");
      const line = "Marlow is waiting for Pip's answer in the team Homes, and won't get it.";
      await openFixture(page, `${PIP}&access=admin&delwaiting=team`, "light");
      await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
      await page.getByRole("button", { name: "Delete bot…" }).click();
      await expect(waits).toHaveText([line]);
      expect(await uncovered(waits)).toBe(true);
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-waited-for-${size.name}.png`);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      expect(await sentDeletes(page)).toEqual([]);

      await page.getByRole("button", { name: "Delete bot…" }).click();
      await expect(waits).toHaveText([line]);
      await dialog.getByTestId("delete-type").fill("Pip");
      await dialog.getByRole("button", { name: "Delete Pip" }).click();
      const notice = page.getByTestId("rail-notice");
      await expect(notice).toContainText("Pip was deleted");
      await notice.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByText("Pip is back", { exact: true })).toBeAttached();
      expect(await sentRestores(page)).toBe(1);
      expect(await sentMessages(page)).toBe(0);
    });
  });

test.describe("dark", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#4726: with no account access and no link, the dialog says only that the bot's work ends", async ({
    page,
  }) => {
    await openFixture(page, `${PIP}&access=admin`, "dark");
    await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: { setState(next: (state: object) => unknown): void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connections: { reviewed: 1, accounts: [] },
      })),
    );
    await page.getByRole("button", { name: "Delete bot…" }).click();
    await expect(page.getByTestId("delete-goes").getByRole("listitem")).toHaveText([
      "Pip, with its settings and its place in your sidebar",
      "Work queued or in progress; Undo doesn't bring it back",
    ]);
  });

  /** Pip as the only bot of an engine whose owner sees the first run once it has none. */
  async function onlyBot(page: Page) {
    await openFixture(page, `${PIP}&access=admin`, "dark");
    await page.evaluate(() => {
      const host = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        firstRunSeen: boolean;
      };
      host.clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          scopes: ["read", "operate", "manage", "owner"],
        },
        bots: state.bots.filter((bot) => bot.id === "pip"),
        engineAgents: [
          {
            agent: "codex",
            state: "ready",
            canInstall: true,
            canSignIn: true,
            installCommand: "",
            installing: false,
            installUnfinished: false,
            signingIn: false,
            lastSignIn: null,
          },
        ],
      }));
      host.firstRunSeen = false;
      new MutationObserver(() => {
        host.firstRunSeen ||= document.querySelector('[data-testid="first-run"]') !== null;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.getByRole("button", { name: "Delete bot…" }).click();
    const dialog = page.getByTestId("delete-bot");
    await dialog.getByTestId("delete-type").fill("Pip");
    return dialog;
  }
  /** Whether the first run was on screen at any moment since. */
  const firstRunSeen = (page: Page) =>
    page.evaluate(() => (window as unknown as { firstRunSeen: boolean }).firstRunSeen);

  test("#8424: deleting the only bot closes the Work drawer and puts focus on Undo", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    const dialog = await onlyBot(page);
    await dialog.getByRole("button", { name: "Delete Pip" }).press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Work" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
  });

  test("#4726: deleting the only bot leaves its Undo in reach: the first run never opens over it", async ({
    page,
  }) => {
    const dialog = await onlyBot(page);
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText("Pip was deleted");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Set up your first bot" })).toBeVisible();
    expect(await firstRunSeen(page)).toBe(false);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByText("Pip is back", { exact: true })).toBeAttached();
    await expect(notice).toHaveCount(0);
    expect(await sentRestores(page)).toBe(1);
    expect(await firstRunSeen(page)).toBe(false);
  });

  test("#4726: the only bot deleted with its folder opens the first run once its result is closed", async ({
    page,
  }) => {
    const dialog = await onlyBot(page);
    await dialog.getByRole("checkbox", { name: "Also remove this bot's folder" }).check();
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    // Its list is empty here: the fixture's engine says nothing of a folder.
    await expect(dialog.getByTestId("delete-result")).toBeAttached();
    expect(await firstRunSeen(page)).toBe(false);
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(page.getByTestId("first-run")).toBeVisible();
  });

  test("#4726: a delete whose answer was lost offers Undo once Check again finds the bot gone", async ({
    page,
  }) => {
    await openFixture(page, `${PIP}&access=admin&delresult=lost`, "dark");
    await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
    await page.getByRole("button", { name: "Delete bot…" }).click();
    const dialog = page.getByTestId("delete-bot");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog).toHaveCount(0);
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText("Pip was deleted");
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Pip is back", { exact: true })).toBeAttached();
    expect(await sentRestores(page)).toBe(1);
  });

  test("#4726: an Undo whose answer was lost says so and can be pressed again", async ({
    page,
  }) => {
    const notice = await deletedOnEngine(page, "dark", "&delresult=undolost");
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(notice).toContainText(
      "Couldn't bring Pip back. The connection dropped before the answer came.",
    );
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(notice).toHaveCount(0);
    expect(await sentRestores(page)).toBe(2);
  });

  test("F-050: the delete dialog in the dark theme", async ({ page }) => {
    await openFixture(page, `${PIP}&access=admin`, "dark");
    await page.getByRole("button", { name: "Delete bot…" }).click();
    await expect(page.getByRole("heading", { name: "Delete Pip?" })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot("delete-bot-confirm-dark-1440.png");
  });
});

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "light"));

  test("F-050: the Main Bot's settings offer no Delete and say why", async ({ page }) => {
    // The gateway's own bot, which the app still calls the Main Bot, shown by the switch.
    await openFixture(
      page,
      "gateway=on&scene=main&bot=main&panel=open&tab=settings&access=admin&gatewaybot=on",
      "light",
    );
    await expect(page.getByTestId("delete-main-note")).toHaveText(
      "main is your Main Bot, so it can't be deleted.",
    );
    await expect(page.getByRole("button", { name: "Delete bot…" })).toHaveCount(0);
  });

  test("#3889: search and New bot open nothing over Delete bot", async ({ page }) => {
    const dialog = await openDelete(page, "access=admin");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ControlOrMeta+K");
    await page.keyboard.press("ControlOrMeta+N");
    await settle(page);
    await expect(page.getByRole("dialog", { name: /search/i })).toHaveCount(0);
    await expect(page.getByTestId("new-bot")).toHaveCount(0);
    await expect(dialog.first()).toBeVisible();
    // With the dialog closed, the same access opens New bot: the dialog alone kept it away.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+N");
    await expect(page.getByTestId("new-bot")).toBeVisible();
  });

  test("F-050: deleting waits for the gateway, then the bot leaves the sidebar and the app lands on the Main Bot", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    await hold(page);
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    // Busy: Escape and Close do nothing until the gateway answers.
    await expect(dialog.getByRole("button", { name: "Deleting Pip…" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await release(page);
    await expect(dialog.getByRole("heading", { name: "Pip was deleted" })).toBeVisible();
    await expect(dialog.getByTestId("delete-result")).toContainText(
      "Clawtrate asked the gateway to keep its folders.",
    );
    await expect(page.locator('button.bot[data-bot="pip"]')).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
    // The Main Bot's task is the one open.
    await expect(page.locator('[data-testid="task"][aria-current="true"]')).toHaveAttribute(
      "data-key",
      /^agent:clawtrate-main-bot:/,
    );
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((command) => command.type === "deleteBot"),
    );
    expect(sent).toEqual([
      {
        type: "deleteBot",
        botId: "pip",
        stamp: { gatewayId: expect.any(String), target: expect.any(Number) },
        deleteFiles: false,
        typed: "Pip",
        reviewed: {
          nameDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
          createdAt: expect.any(Number),
          workspace: "/srv/clawtrate/workspaces/pip",
          folder: "own",
          sharedWith: [],
          sharedOmitted: 0,
        },
      },
    ]);
  });

  test("F-050: a bot replaced since the dialog opened is not sent for deletion", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=replaced");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog.getByTestId("delete-note")).toContainText(
      "The bot you reviewed has changed on the gateway. Nothing was sent.",
    );
    await expect(page.locator('button.bot[data-bot="pip"]')).toHaveCount(1);
  });

  test("F-276: a bot with no creation record has no folder box, says why, and is deleted with its folder kept", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delrecord=none");
    await expect(
      dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" }),
    ).toHaveCount(0);
    await expect(dialog.getByText(/keeps no creation record for Pip/)).toBeVisible();
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog.getByRole("heading", { name: "Pip was deleted" })).toBeVisible();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((command) => command.type === "deleteBot"),
    );
    expect(sent).toMatchObject([{ deleteFiles: false, reviewed: { createdAt: null } }]);
  });

  test("F-276: a folder moved since the dialog opened sends nothing and clears the box; the new folder can then be removed", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=moved");
    const box = dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" });
    await box.check();
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog.getByTestId("delete-note")).toContainText(
      "Pip's workspace folder has changed on the gateway. Nothing was sent, and the folder box is cleared.",
    );
    await expect(box).not.toBeChecked();
    await expect(dialog.getByTestId("delete-stays")).toContainText("Its workspace folder");
    // A fresh confirmation of the folder as it is now goes on.
    await box.check();
    await expect(dialog.getByTestId("delete-goes")).toContainText("/srv/clawtrate/moved/pip");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog.getByRole("heading", { name: "Pip was deleted" })).toBeVisible();
    const sent = await sentDeletes(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      deleteFiles: true,
      reviewed: { workspace: "/srv/clawtrate/moved/pip" },
    });
  });

  test("F-276: the folder box is asked for again after a read before the delete that decided nothing", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=stale");
    const box = dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" });
    await box.check();
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await dialog.getByRole("button", { name: "Read again" }).click();
    await expect(dialog.getByTestId("delete-goes")).toBeVisible();
    await expect(box).not.toBeChecked();
  });

  test("F-050: a partial cleanup whose list read failed keeps what is left on Check again, and sends nothing more", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=unread");
    await dialog.getByRole("checkbox", { name: "Also remove this bot's workspace folder" }).check();
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    const result = dialog.getByTestId("delete-result");
    await expect(result).toContainText("Clawtrate couldn't read the gateway's bot list to check.");
    await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(
      dialog.getByRole("heading", { name: "Pip was deleted, but some of it is left" }),
    ).toBeVisible();
    await expect(result).toContainText(
      "Couldn't move to the Trash: /srv/clawtrate/agents/pip. Operation not permitted",
    );
    await expect(dialog.getByRole("button", { name: "Check again" })).toHaveCount(0);
    expect(await sentDeletes(page)).toHaveLength(1);
  });

  test("F-050: the dialog offers nothing more once another gateway is connected", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(change: (state: { connection: Record<string, unknown> }) => unknown): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: "another-gateway" },
      })),
    );
    await expect(dialog.getByTestId("delete-elsewhere")).toContainText(
      "Clawtrate is now connected to another gateway",
    );
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('button.bot[data-bot="pip"]')).toHaveCount(1);
  });

  test("F-050: the dialog offers nothing more once the host is pointed at the gateway anew", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    await dialog.getByTestId("delete-type").fill("Pip");
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toBeEnabled();
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(
              change: (state: {
                connection: { target: number } & Record<string, unknown>;
              }) => unknown,
            ): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, target: state.connection.target + 1 },
      })),
    );
    await expect(dialog.getByTestId("delete-elsewhere")).toContainText(
      "The connection to the gateway changed since this dialog opened",
    );
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toHaveCount(0);
    expect(await sentDeletes(page)).toEqual([]);
  });

  test("F-050: closing a delete lands in the composer of a Main Bot with no tasks, its main conversation", async ({
    page,
  }) => {
    // The app lands on the gateway's default bot when the rail lists it.
    const dialog = await openDelete(page, "access=admin&gatewaybot=on");
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(next: (state: { tasksByBot: Record<string, unknown[]> }) => unknown): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: { ...state.tasksByBot, main: [] },
      })),
    );
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
    // Its main conversation opens, empty, and is somewhere to write (docs/design/bot-opens-main.md).
    await expect(page.locator(".title-pill")).toHaveAccessibleName("main. Show details.");
    await expect(page.getByTestId("composer-input")).toBeFocused();
  });

  test("F-050: when the connection drops, focus moves to Close as the field goes", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    await expect(dialog.getByTestId("delete-type")).toBeFocused();
    await setConnection(page, { status: "reconnecting" });
    await expect(dialog.getByTestId("delete-type")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Close" }).last()).toBeFocused();
  });

  test("F-050: Check again that finds the bot is now the Main Bot says so, not to delete again", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=noanswer");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(
      dialog.getByRole("heading", { name: "The gateway didn't confirm the delete" }),
    ).toBeVisible();
    // Meanwhile Pip became the gateway's default bot.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(
              next: (state: { bots: Array<{ id: string; isDefault: boolean }> }) => unknown,
            ): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => ({ ...bot, isDefault: bot.id === "pip" })),
      })),
    );
    await dialog.getByRole("button", { name: "Check again" }).click();
    const note = dialog.getByTestId("delete-note");
    await expect(note).toContainText("Pip is your Main Bot, so it can't be deleted.");
    await expect(note).not.toContainText("delete again");
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toHaveCount(0);
  });

  test("F-050: when another gateway connects, focus moves to Close as the field goes", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    await expect(dialog.getByTestId("delete-type")).toBeFocused();
    await setConnection(page, { gatewayId: "another-gateway" });
    await expect(dialog.getByTestId("delete-elsewhere")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close" }).last()).toBeFocused();
  });

  test("F-050: Enter that commits an input method's text sends nothing; Enter after it does", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    const field = dialog.getByTestId("delete-type");
    await field.fill("Pip");
    await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    await page.waitForTimeout(300);
    expect(await sentDeletes(page)).toEqual([]);
    await field.press("Enter");
    await expect(dialog.getByRole("heading", { name: "Pip was deleted" })).toBeVisible();
    expect(await sentDeletes(page)).toHaveLength(1);
  });

  test("F-050: while a delete is under way, a change of access offers nothing on the dialog", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    await dialog.getByTestId("delete-type").fill("Pip");
    // The gateway's answer is held until the checks are done.
    await hold(page);
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog.getByRole("button", { name: "Deleting Pip…" })).toBeVisible();
    await setConnection(page, { canManage: false });
    // The change is drawn before anything is checked.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(dialog.getByRole("button", { name: "Deleting Pip…" })).toBeVisible();
    expect(await dialog.getByRole("button", { name: "Request admin access" }).count()).toBe(0);
    await release(page);
    await expect(dialog.getByRole("heading", { name: "Pip was deleted" })).toBeVisible();
  });

  for (const [result, now] of [
    ["renamed", "Pip II"],
    ["replaced", "Quill"],
  ] as const)
    test(`F-050: after a ${result} bot, the second confirmation names and sends the bot the gateway has now`, async ({
      page,
    }) => {
      const dialog = await openDelete(page, `access=admin&delresult=${result}`);
      await dialog.getByTestId("delete-type").fill("Pip");
      await dialog.getByRole("button", { name: "Delete Pip" }).click();
      await expect(dialog.getByTestId("delete-note")).toContainText("Nothing was sent.");
      // A new name: what was typed is cleared, and the new name is the one to type.
      await expect(dialog.getByTestId("delete-type")).toHaveValue("");
      await expect(dialog.getByRole("button", { name: `Delete ${now}` })).toBeDisabled();
      await dialog.getByTestId("delete-type").fill("Pip");
      await expect(dialog.getByRole("button", { name: `Delete ${now}` })).toBeDisabled();
      await expect(dialog.getByRole("heading", { name: `Delete ${now}?` })).toBeVisible();
      await expect(dialog.getByTestId("delete-goes")).toContainText(
        `${now}, with its settings and its place in your sidebar`,
      );
      await dialog.getByTestId("delete-type").fill(now);
      await dialog.getByRole("button", { name: `Delete ${now}` }).click();
      await expect(dialog.getByTestId("delete-result")).toBeVisible();
      const sent = await sentDeletes(page);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({ typed: now });
      // The second confirmation sends the bot as the gateway has it now, not the first review.
      const reviews = sent.map(
        (each) =>
          (each as unknown as { reviewed: { nameDigest: string; createdAt: number } }).reviewed,
      );
      expect(reviews[1]!.nameDigest).not.toBe(reviews[0]!.nameDigest);
      if (result === "replaced") expect(reviews[1]!.createdAt).not.toBe(reviews[0]!.createdAt);
    });

  test("F-276: the dialog asks the gateway to keep the folder, and says so first when it moved one anyway", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=kept-moved");
    await expect(
      dialog.getByRole("heading", { name: "Clawtrate asks the gateway to keep" }),
    ).toBeVisible();
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    const first = dialog.getByTestId("delete-result").locator("li").first();
    await expect(first).toHaveText(
      "Clawtrate asked the gateway to keep Pip's folders, but it moved one to the Trash on its machine. It is in the Trash there, not gone.",
    );
    await expect(dialog.getByTestId("delete-result")).toContainText(
      "Moved to the Trash: /srv/clawtrate/workspaces/pip",
    );
  });

  test("F-050: a lost answer with Pip no longer listed never says deleted", async ({ page }) => {
    const dialog = await openDelete(page, "access=admin&delresult=unconfirmed");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(
      dialog.getByRole("heading", { name: "Pip is no longer listed on this gateway" }),
    ).toBeVisible();
    await expect(dialog.getByTestId("delete-result")).toContainText(
      "What became of Pip's folder is the gateway's to say.",
    );
    await expect(dialog.getByTestId("delete-result")).not.toContainText("deleted");
    // Only reading the list follows, and it can be read again.
    await expect(dialog.getByRole("button", { name: "Check again" })).toBeVisible();
  });

  test("F-050: a lost answer offers Check again, which only reads: while the gateway still lists Pip, a fresh confirmation", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=noanswer");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(
      dialog.getByRole("heading", { name: "The gateway didn't confirm the delete" }),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog.getByTestId("delete-note")).toContainText(
      "The gateway didn't confirm the last delete, and it still lists Pip.",
    );
    // A fresh confirmation: what was typed before doesn't carry over, though the text is the same.
    await expect(dialog.getByTestId("delete-type")).toHaveValue("");
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toBeDisabled();
    expect(await sentDeletes(page)).toHaveLength(1);
  });

  test("F-050: a bot replaced by one with the same name asks for the name to be typed again", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=recreated");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog.getByTestId("delete-note")).toContainText("Nothing was sent.");
    await expect(dialog.getByTestId("delete-type")).toHaveValue("");
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toBeDisabled();
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog.getByTestId("delete-result")).toBeVisible();
    const sent = await sentDeletes(page);
    expect(sent).toHaveLength(2);
    // Same name, another bot: the second review carries the new creation record.
    const reviews = sent.map(
      (each) => (each as unknown as { reviewed: { createdAt: number } }).reviewed,
    );
    expect(reviews[1]!.createdAt).not.toBe(reviews[0]!.createdAt);
  });

  test("F-050: the name to type is shown with its spaces as they are, and typing what is shown matches", async ({
    page,
  }) => {
    await openFixture(
      page,
      `${PIP}&access=admin&delname=${encodeURIComponent("Pip  Smith")}`,
      "light",
    );
    await page.getByRole("button", { name: "Delete bot…" }).click();
    const dialog = page.getByTestId("delete-bot");
    const label = dialog.locator(".b-delete-label");
    await expect(label).toBeVisible();
    // What the page draws, as a person reads it off the screen.
    const shown = (await label.evaluate((element) => (element as HTMLElement).innerText)).split(
      ": ",
    )[1]!;
    expect(shown).toBe("Pip  Smith");
    await dialog.getByTestId("delete-type").fill(shown);
    await expect(dialog.getByRole("button", { name: /^Delete Pip/ })).toBeEnabled();
  });

  test("F-050: a reply lost between the host and this window is unconfirmed, with only Check again", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=lost");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(
      dialog.getByRole("heading", { name: "The gateway didn't confirm the delete" }),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toHaveCount(0);
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(
      dialog.getByRole("heading", { name: "Pip is no longer listed on this gateway" }),
    ).toBeVisible();
    expect(await sentDeletes(page)).toHaveLength(1);
  });

  test("F-050: a list superseded before the delete hands back no facts: the dialog offers Read again", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin&delresult=stale");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await expect(dialog).toContainText("The bot list changed while Clawtrate read it.");
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Read again" }).click();
    await expect(dialog.getByRole("button", { name: "Delete Pip" })).toBeVisible();
  });

  test("F-050: Delete waits for the bot's name typed exactly; Enter does nothing until it matches", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    const field = dialog.getByTestId("delete-type");
    const button = dialog.getByRole("button", { name: "Delete Pip" });
    await expect(dialog.getByText("To confirm, type the bot's name: Pip")).toBeVisible();
    await expect(button).toBeDisabled();
    for (const wrong of ["Pi", "pip", "PIP", "Pip!"]) {
      await field.fill(wrong);
      await expect(button).toBeDisabled();
      await field.press("Enter");
    }
    expect(await sentDeletes(page)).toEqual([]);
    // Spaces around it don't count; case does.
    await field.fill("  Pip ");
    await expect(button).toBeEnabled();
    await field.press("Enter");
    await expect(dialog.getByRole("heading", { name: "Pip was deleted" })).toBeVisible();
    expect(await sentDeletes(page)).toHaveLength(1);
  });

  test("F-050: a bot with no name is confirmed by typing its id, and the label says so", async ({
    page,
  }) => {
    await openFixture(page, `${PIP}&access=admin&delnoname=1`, "light");
    await page.getByRole("button", { name: "Delete bot…" }).click();
    const dialog = page.getByTestId("delete-bot");
    await expect(
      dialog.getByText("This bot has no name. To confirm, type its id: pip"),
    ).toBeVisible();
    await dialog.getByTestId("delete-type").fill("pip");
    await expect(dialog.getByRole("button", { name: "Delete pip" })).toBeEnabled();
  });
});

test.describe("Work as a drawer", () => {
  test.use(contextFor(SIZES[2]!, "light"));

  test("F-050: from Cancel, Tab reaches Delete and Shift+Tab the name field: the drawer leaves the dialog's keys alone", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    const field = dialog.getByTestId("delete-type");
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    const button = dialog.getByRole("button", { name: "Delete Pip" });
    await field.fill("Pip");
    await cancel.focus();
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(field).toBeFocused();
    // Escape is the dialog's: it closes, and the drawer stays open behind it.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete bot…" })).toBeVisible();
  });

  test("F-050: after a delete from the drawer, the drawer closes and the Main Bot's conversation takes focus", async ({
    page,
  }) => {
    const dialog = await openDelete(page, "access=admin");
    await dialog.getByTestId("delete-type").fill("Pip");
    await dialog.getByRole("button", { name: "Delete Pip" }).click();
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete bot…" })).toHaveCount(0);
    await expect(page.locator(".composer-input")).toBeFocused();
  });
});

// A delete whose cleanup the gateway couldn't finish (#1648). Dark, at desktop and phone width.
for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`unfinished removal ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    const deleted = async (page: Page, result: string) => {
      await openFixture(page, `${PIP}&access=admin&delresult=${result}`, "dark");
      await page.getByRole("button", { name: "Delete bot…" }).click();
      const dialog = page.getByTestId("delete-bot");
      await dialog.getByTestId("delete-type").fill("Pip");
      await dialog.getByRole("button", { name: "Delete Pip" }).click();
      await expect(dialog.getByRole("heading", { name: "Pip was deleted" })).toBeVisible();
      return dialog;
    };

    test("#1648: the bot is deleted, its stored conversations are left, Finish removing is offered once, the gateway's words behind the i", async ({
      page,
    }) => {
      const dialog = await deleted(page, "pending");
      await expect(dialog.getByTestId("delete-result")).toContainText(
        "The gateway couldn't finish removing Pip's stored conversations.",
      );
      await expect(dialog.getByTestId("delete-result")).toContainText(
        "Finish removing asks the gateway to try once more.",
      );
      // The gateway's message only behind the "i", its home folder shortened.
      // (Its text is in the page for a screen reader, hidden until the "i" opens it.)
      await expect(dialog.locator("#b-delete-detail")).toBeHidden();
      await expect(
        dialog.getByTestId("delete-result").getByRole("listitem").first(),
      ).not.toContainText("deletion cleanup");
      await dialog.getByRole("button", { name: "About the gateway's message" }).click();
      await expect(dialog.locator("#b-delete-detail")).toContainText("~/.openclaw/agents/pip");
      await page.mouse.move(0, 0);
      await page.keyboard.press("Escape");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect(dialog.getByRole("button", { name: "Finish removing" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`delete-bot-unfinished-dark-${size.name}.png`);
      // Refused the same way: only a restart of OpenClaw ends it, and nothing to press for it.
      await dialog.getByRole("button", { name: "Finish removing" }).click();
      await expect(dialog.getByTestId("delete-result")).toContainText(
        "OpenClaw has to restart to finish removing Pip. Restart OpenClaw on the gateway's machine; it finishes removing Pip as it starts.",
      );
      await expect(dialog.getByRole("button", { name: "Finish removing" })).toHaveCount(0);
    });

    test("#1648: Finish removing that works says so", async ({ page }) => {
      const dialog = await deleted(page, "pendingonce");
      await dialog.getByRole("button", { name: "Finish removing" }).click();
      await expect(dialog.getByTestId("delete-result")).toHaveText(
        "The gateway removed what was left of Pip.",
      );
    });
  });
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(`a bot with new messages ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5911: the question before a bot's delete comes again when the bot has new messages", async ({
      page,
    }) => {
      await openFixture(page, `${PIP}&access=admin`, "dark");
      await setConnection(page, { engine: true, computer: "this Mac", gatewayRequestedScopes: [] });
      // The host's answer to the engine's refusal, once: someone wrote to it since the dialog read it.
      await page.evaluate(() => {
        type Call = { type: string; botId: string };
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { invoke(command: Call): Promise<unknown> };
        };
        const invoke = fixture.invoke.bind(fixture);
        let refused = false;
        fixture.invoke = async (command) => {
          if (command.type !== "deleteBot" || refused) return invoke(command);
          refused = true;
          const read = await invoke({ type: "readBotDelete", botId: command.botId });
          return { kind: "changed", reason: "messages", read };
        };
      });
      await page.getByRole("button", { name: "Delete bot…" }).click();
      const dialog = page.getByRole("alertdialog", { name: "Delete Pip?" });
      await dialog.getByTestId("delete-type").fill("Pip");
      await dialog.getByRole("button", { name: "Delete Pip" }).click();
      await expect(dialog.getByTestId("delete-note")).toHaveText("This bot has new messages.");
      // Its name is typed again.
      await expect(dialog.getByTestId("delete-type")).toHaveValue("");
      await expect(dialog.getByRole("button", { name: "Delete Pip" })).toBeDisabled();
      await settle(page);
      await expect(dialog).toHaveScreenshot(`delete-bot-new-messages-dark-${size.name}.png`);
    });
  });
