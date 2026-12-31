// The question of an engine that was copied from another Mac (#7319): the card above the chats, dark
// first, at 1440 and at phone width, what stands after each answer, and that a chat stays readable
// and what is typed stays while Send waits. The host is the fixture's; its engine isn't real.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  showList,
  SIZES,
} from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

// Paired phones stay with the original engine, even when it had one.
const MAIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed&paired=none`;
const ASKS = "Clawtrate was copied to this Mac. Should your bots work here now?";

type Fixture = {
  sent: BridgeCommand[];
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  invoke(command: BridgeCommand): Promise<unknown>;
};

type Copied = NonNullable<ClawtrateState["engineCopied"]>;
const ASKING: Copied = { state: "asking", from: "first" };

/** The app on its own engine, which says that it was copied; with null, one that wasn't. */
async function copied(page: Page, engineCopied: Copied | null = ASKING, query = MAIN) {
  await openFixture(page, query);
  await says(page, engineCopied);
}
async function says(page: Page, engineCopied: Copied | null, canManage = true) {
  await page.evaluate(
    ({ engineCopied, canManage }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState(({ engineCopied: _before, ...state }) => ({
        ...state,
        ...(engineCopied && { engineCopied }),
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          canManage,
          scopes: canManage ? ["read", "operate", "manage", "owner"] : ["read", "operate"],
        },
      }));
    },
    { engineCopied, canManage },
  );
}
const card = (page: Page, which: "asks" | "phones" = "asks") =>
  page.getByTestId(`copied-${which}`).filter({ visible: true });
const answers = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap((command) =>
      command.type === "answerCopied" ? [command.here] : [],
    ),
  );

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(size.name, () => {
    test.use(contextFor(size));

    test("#7319: the question stands above the chat, which stays readable", async ({ page }) => {
      await copied(page);
      await expect(card(page)).toBeVisible();
      await expect(card(page)).toContainText(ASKS);
      const transcript = page.getByTestId("transcript");
      await expect(transcript).toBeVisible();
      const [asks, chat] = [await card(page).boundingBox(), await transcript.boundingBox()];
      expect(asks!.y + asks!.height).toBeLessThanOrEqual(chat!.y + 1);
      expect(chat!.height).toBeGreaterThan(size.height / 4);
      await picture(page, `copied-asks-${size.name}.png`);
    });

    test("#7319: a strip above the chat gives way to the question, and is back after the answer", async ({
      page,
    }) => {
      await copied(page, null);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          workMachines: [{ id: "studio", name: "Studio", connected: false, lastSeenAt: 1 }],
          bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, worksOn: "studio" } : bot)),
        }));
      });
      const strip = page.getByTestId("status-strip");
      await expect(strip).toContainText("Studio");
      await says(page, ASKING);
      await expect(card(page)).toBeVisible();
      await expect(strip).toHaveCount(0);
      await card(page).getByRole("button", { name: "Work here", exact: true }).click();
      await expect(page.getByTestId("copied-asks")).toHaveCount(0);
      await expect(strip).toContainText("Studio");
    });

    test("#7319: Routines says that nothing runs there, before the answer and after a no", async ({
      page,
    }) => {
      await copied(page, ASKING, "scene=main&routines=on&access=admin");
      await onEngine(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      await expect(view.getByTestId("routine-row").first()).toBeVisible();
      const line = view.getByTestId("routines-copied");
      await expect(line).toContainText("Nothing runs on this Mac yet.");
      const work = line.getByRole("button", { name: "Work here", exact: true });
      await expect(work).toBeVisible();
      // What is said of a Mac whose routines run isn't said here.
      await expect(view.getByTestId("routines-local")).toHaveCount(0);
      await picture(page, `copied-routines-${size.name}.png`);
      await says(page, { state: "not-here", from: "first" });
      await expect(line).toContainText("Nothing runs on this Mac.");
      await work.click();
      expect(await answers(page)).toEqual([true]);
      await expect(line).toHaveCount(0);
      await expect(view.getByTestId("routines-local")).toBeVisible();
      // A person who cannot answer sees why the schedules are waiting.
      await says(page, ASKING, false);
      await expect(line).toHaveText("Nothing runs on this Mac yet.");
      await expect(work).toHaveCount(0);
    });

    test("#7319: after a yes it says that the phones stayed with the other Mac", async ({
      page,
    }) => {
      await copied(page, { state: "asking", from: "first", phones: true });
      await card(page).getByRole("button", { name: "Work here", exact: true }).click();
      await expect(card(page, "phones")).toBeVisible();
      expect(await answers(page)).toEqual([true]);
      await picture(page, `copied-phones-${size.name}.png`);
      await card(page, "phones").getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByTestId("copied-phones")).toHaveCount(0);
    });

    test("#7319: after a no the question closes and the choice remains in Computers", async ({
      page,
    }) => {
      await copied(page);
      await card(page).getByRole("button", { name: "Not on this Mac", exact: true }).click();
      await expect(page.getByTestId("copied-asks")).toHaveCount(0);
      expect(await answers(page)).toEqual([false]);
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
      const status = settings.getByTestId("gateway-state");
      await expect(status).toHaveText("Paused");
      await expect(status.locator(".status-dot")).toHaveAttribute("data-status", "idle");
      await settings.getByRole("button", { name: /^This Mac/ }).click();
      const row = settings.getByTestId("copied-off");
      await expect(row).toContainText("Your bots don't work on this Mac");
      await expect(row.getByText("Copied from another Mac", { exact: true })).toBeVisible();
      await expect(settings.getByText("Running", { exact: true })).toHaveCount(0);
      await expect(settings.getByText("Paused", { exact: true })).toBeVisible();
      await expect(settings.getByTestId("paired-devices-empty")).toBeVisible();
      await picture(page, `copied-off-${size.name}.png`);
      await row.getByRole("button", { name: "Work here", exact: true }).click();
      await expect(row).toHaveCount(0);
      expect(await answers(page)).toEqual([false, true]);
    });
  });
}

test.describe("phone", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

  test("#7319: in one pane the question is the first thing above the list of bots too", async ({
    page,
  }) => {
    await copied(page);
    await showList(page);
    await expect(card(page)).toBeVisible();
    const bot = page.getByTestId("bot").first();
    await expect(bot).toBeVisible();
    const [asks, first] = [await card(page).boundingBox(), await bot.boundingBox()];
    expect(asks!.y + asks!.height).toBeLessThanOrEqual(first!.y);
    await picture(page, "copied-list-phone.png");
  });
});

test("#8543: after a no, the person who can answer can let the bots work from the chat", async ({
  page,
}) => {
  await copied(page);
  await card(page).getByRole("button", { name: "Not on this Mac" }).click();
  const paused = page.getByTestId("copied-paused").filter({ visible: true });
  await expect(paused).toContainText("Your bots don't work on this Mac");
  await expect(paused.getByRole("button")).toHaveCount(1);
  const off = { state: "not-here" } as const;
  await says(page, off, false);
  await expect(page.getByTestId("copied-paused")).toHaveCount(0);
  await says(page, off);
  await paused.getByRole("button", { name: "Work here" }).click();
  await expect(paused).toHaveCount(0);
  expect(await answers(page)).toEqual([false, true]);
});

test("#7319: the sidebar shows Paused with a grey dot until the copied Mac can work", async ({
  page,
}) => {
  await copied(page);
  const foot = page.getByRole("navigation", { name: "Bots" }).locator(".gateway-pill");
  await expect(foot).toHaveAccessibleName("This Mac, paused.");
  await expect(foot.locator(".status-dot")).toHaveAttribute("data-status", "idle");
  await card(page).getByRole("button", { name: "Not on this Mac" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(foot).toHaveAccessibleName("This Mac, paused.");
  await says(page, { from: "first" });
  await expect(foot).toHaveAccessibleName("This Mac, running.");
  await expect(foot.locator(".status-dot")).toHaveAttribute("data-status", "connected");
});

test("#7319: while it asks, what is typed stays and Send waits, and a yes sets it free", async ({
  page,
}) => {
  await copied(page);
  const field = page.getByTestId("composer-input");
  await field.fill("Water the beds");
  const send = page.getByRole("button", { name: /^Send/ });
  await expect(send).toBeDisabled();
  await expect(send).toHaveAccessibleDescription("Choose above first.");
  await field.press("Enter");
  await expect(field).toHaveText("Water the beds");
  await expect(page.getByText("Choose above first.", { exact: true }).first()).toBeAttached();
  await card(page).getByRole("button", { name: "Work here", exact: true }).click();
  await expect(page.getByTestId("copied-asks")).toHaveCount(0);
  await expect(field).toHaveText("Water the beds");
  await expect(send).toBeEnabled();
});

test("#7319: an answer that wasn't kept says so, and can be given again", async ({ page }) => {
  await copied(page);
  await page.evaluate(() => {
    const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
    const invoke = host.invoke.bind(host);
    let failed = false;
    host.invoke = (command) => {
      if (command.type !== "answerCopied" || failed) return invoke(command);
      failed = true;
      return Promise.reject(new Error("The engine is busy."));
    };
  });
  await card(page).getByRole("button", { name: "Work here", exact: true }).click();
  await expect(card(page).getByRole("alert")).toHaveText("Couldn't save your answer. Try again.");
  await card(page).getByRole("button", { name: "Work here", exact: true }).click();
  await expect(page.getByTestId("copied-asks")).toHaveCount(0);
});

test("#7319: with the connection gone the strip says that, and the card is back with it", async ({
  page,
}) => {
  await copied(page);
  const status = (status: "reconnecting" | "connected") =>
    page.evaluate((status) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, status },
      }));
    }, status);
  await status("reconnecting");
  await expect(page.getByTestId("copied-asks")).toHaveCount(0);
  await expect(page.getByTestId("status-strip")).toBeVisible();
  await status("connected");
  await expect(card(page)).toBeVisible();
});
