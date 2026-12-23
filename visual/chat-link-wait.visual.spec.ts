// A chat link that came before its computer connected, and what the person does meanwhile (#103).
// The page is a real one, with the real message field: what they press and type is what counts.
import { test, type Page } from "@playwright/test";
import type { BotHome, BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { BUDGET } from "../tools/budget-page.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";
import { timesSaid, watchLiveRegions } from "./live-regions.ts";

const STUDIO = "0f1e2d3c-4b5a-4968-8776-655443322110";
const TASK = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
type Window = {
  clawtrateFixture: {
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
    sent: BridgeCommand[];
    openLink(raw: string): void;
  };
  /** Studio or Lab connects, or drops again. */
  machine(id: string, connected: boolean): void;
  clawtrateNotifications: {
    choose(target: {
      gatewayId: string;
      botId: string;
      taskKey: string;
      sessionId: string;
      card: null;
    }): void;
  };
};

/**
 * This Mac in use, with Studio and Lab as the host lists them when the app starts: no engine id
 * and no bots until each connects. Lab is there from the start with `lab`. `more` adds to the
 * fixture's query, and `scene` is the fixture's scene for This Mac.
 */
async function cold(page: Page, lab = false, more = "", scene = "main") {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&engine=on&access=admin${more}`);
  await page.evaluate(
    ({ STUDIO, TASK, lab }) => {
      const at = window as unknown as Window;
      const fixture = at.clawtrateFixture;
      const state = fixture.getState();
      const bots = state.bots.filter((bot) => bot.id === "otto" || bot.id === "pip");
      const tasksByBot = { otto: state.tasksByBot.otto!, pip: state.tasksByBot.pip! };
      const here: BotHome = {
        id: "here",
        name: "This Mac",
        kind: "here",
        current: true,
        connected: true,
        gatewayId: state.connection.gatewayId,
        bots,
        tasksByBot,
      };
      const other = (id: string, name: string, gatewayId: string): BotHome => ({
        ...here,
        id,
        name,
        kind: "code",
        current: false,
        gatewayId,
        tasksByBot: {
          ...tasksByBot,
          otto: tasksByBot.otto.map((task) =>
            task.key.endsWith("disk-space")
              ? { ...task, key: TASK, title: `${name} storage` }
              : task,
          ),
        },
      });
      const others = [
        other("studio", "Studio", STUDIO),
        other("lab", "Lab", "55555555-5555-4555-8555-555555555555"),
      ];
      const away = (home: BotHome): BotHome => ({
        ...home,
        connected: false,
        gatewayId: null,
        bots: [],
        tasksByBot: {},
      });
      fixture.setState((now) => ({
        ...now,
        bots,
        tasksByBot,
        botHomeId: here.id,
        botHomes: [here, ...others.map((home) => (home.id === "lab" && lab ? home : away(home)))],
        connection: { ...now.connection, engine: true, computer: here.name },
      }));
      at.machine = (id, connected) =>
        fixture.setState((now) => ({
          ...now,
          botHomes: now.botHomes!.map((home) => {
            const whole = others.find((each) => each.id === id && home.id === id);
            if (!whole) return home;
            return connected ? { ...whole, current: home.current } : { ...home, connected };
          }),
        }));
      const { invoke } = fixture;
      fixture.invoke = async (command) => {
        if (command.type !== "useBotHome") return invoke(command);
        fixture.sent.push(command);
        const home = fixture.getState().botHomes!.find((each) => each.id === command.homeId);
        if (!home?.connected) return false;
        fixture.setState((now) => {
          const connection = {
            ...now.connection,
            gatewayId: home.gatewayId!,
            computer: home.name,
            status: "connected" as const,
          };
          const { gatewayId, target, connectedAt } = connection;
          const read = { gatewayId, target, connectedAt };
          return {
            ...now,
            connection,
            discovery: { ...now.discovery, botsRead: read, tasksRead: read },
            botHomes: now.botHomes!.map((each) => ({ ...each, current: each.id === home.id })),
            botHomeId: home.id,
            bots: home.bots,
            tasksByBot: home.tasksByBot,
          };
        });
        return true;
      };
    },
    { STUDIO, TASK, lab },
  );
}

const link = (page: Page, text = "Check%20the%20backups") =>
  page.evaluate(
    (raw) => (window as unknown as Window).clawtrateFixture.openLink(raw),
    `clawtrate://chat?bot=otto&gateway=${STUDIO}&task=${TASK}&text=${text}`,
  );
const connects = (page: Page, id: string, afterMs = 0) =>
  page.evaluate(
    ({ id, afterMs }) =>
      void setTimeout(() => (window as unknown as Window).machine(id, true), afterMs),
    { id, afterMs },
  );
const drops = (page: Page, id: string) =>
  page.evaluate((id) => (window as unknown as Window).machine(id, false), id);
/** The computers the window was asked to move to, and what was sent to a bot. */
const asked = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Window).clawtrateFixture.sent.flatMap((command) =>
      command.type === "useBotHome"
        ? [command.homeId]
        : command.type === "sendMessage"
          ? [`${command.key}: ${command.text}`]
          : [],
    ),
  );

const notice = (page: Page) => page.getByTestId("rail-notice");
const openIt = (page: Page) => notice(page).getByRole("button", { name: "Open", exact: true });
const input = (page: Page) => page.locator(".composer-input");
const title = (page: Page) => page.locator(".title-pill");
const row = (page: Page, bot: string, machine: string) =>
  page
    .getByTestId("bot")
    .and(page.getByRole("button", { name: new RegExp(`^${bot}, .*${machine}`) }));
const WAITS = "A link is waiting for its machine.";
const READY = "Open your link's chat on Studio?";

test("#103: a link that waited while nobody touched the window opens by itself, its words unsent", async ({
  page,
}) => {
  await cold(page);
  await input(page).fill("Local draft");
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await connects(page, "studio");
  await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
  await expect(input(page)).toHaveValue("Check the backups");
  await expect(notice(page)).toHaveText(/Link text added to your draft\. Nothing was sent\./);
  expect(await asked(page)).toEqual(["studio"]);
  await row(page, "Otto", "This Mac").click();
  await expect(input(page)).toHaveValue("Local draft");
});

test("#103: a sentence typed while a link waits goes to the bot it was written to", async ({
  page,
}) => {
  const sentence = "Please delete the old logs on this Mac today";
  await cold(page);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  // Studio connects partway through the sentence.
  await connects(page, "studio", 600);
  await input(page).click();
  await input(page).pressSequentially(sentence, { delay: 40 });
  await expect(input(page)).toHaveValue(sentence);
  await expect(notice(page)).toContainText(READY);
  await expect(input(page)).toBeFocused();
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await page.keyboard.press("Enter");
  await expect(input(page)).toHaveValue("");
  expect(await asked(page)).toEqual([`agent:otto:disk-space: ${sentence}`]);

  // Open takes the link's words to its chat, and the keyboard with them. They wait there, unsent.
  await openIt(page).click();
  await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
  await expect(input(page)).toHaveValue("Check the backups");
  await expect(input(page)).toBeFocused();
  await expect(openIt(page)).toHaveCount(0);
  expect(await asked(page)).toEqual([`agent:otto:disk-space: ${sentence}`, "studio"]);
});

test("#103: pressing another bot while a link waits keeps that bot on screen", async ({ page }) => {
  await cold(page);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await row(page, "Pip", "This Mac").click();
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  expect(await asked(page)).toEqual([]);
});

test("#103: pressing another computer's bot while a link waits goes there, and Open still works from it", async ({
  page,
}) => {
  await cold(page, true);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await row(page, "Pip", "Lab").click();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Pip, Lab/);
  expect(await asked(page)).toEqual(["lab"]);
  await openIt(page).click();
  await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
  await expect(input(page)).toHaveValue("Check the backups");
  expect(await asked(page)).toEqual(["lab", "studio"]);
});

test("#103: Open pressed once its computer is gone says so and moves nothing", async ({ page }) => {
  await cold(page);
  await link(page);
  await input(page).fill("Local draft");
  await input(page).press("End");
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await drops(page, "studio");
  await openIt(page).click();
  await expect(notice(page)).toHaveText("Studio isn't connected, so that chat can't open.");
  await connects(page, "studio");
  await expect(row(page, "Otto", "Studio")).toBeEnabled();
  await expect(input(page)).toHaveValue("Local draft");
  expect(await asked(page)).toEqual([]);
});

test("#103: a waiting link's notice leaves another notice and its Undo in place", async ({
  page,
}) => {
  await cold(page);
  await link(page);
  await page.getByRole("button", { name: "Settle Weekly backup check, This Mac" }).click();
  await expect(notice(page).filter({ hasText: "Undo" })).toBeVisible();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  const undo = notice(page).filter({ hasText: "Undo" });
  await expect(undo).toBeVisible();

  // Beside a folded sidebar there is one place for both: Undo keeps it, and Open comes after.
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator('.rail[data-width="pictures"]')).toBeVisible();
  await expect(notice(page)).toHaveCount(1);
  await undo.getByRole("button", { name: "Dismiss notice" }).click();
  await expect(openIt(page)).toBeInViewport({ ratio: 1 });
});

test("#103: a notification chosen while a link waits keeps its chat on screen, and the link is offered", async ({
  page,
}) => {
  await cold(page, false, "&notify=on");
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  // Pressed in the system's notifications: the page itself sees no press.
  await page.evaluate(() => {
    const at = window as unknown as Window;
    const state = at.clawtrateFixture.getState();
    const task = state.tasksByBot.pip![0]!;
    at.clawtrateNotifications.choose({
      gatewayId: state.connection.gatewayId!,
      botId: "pip",
      taskKey: task.key,
      sessionId: task.sessionId!,
      card: null,
    });
  });
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  expect(await asked(page)).toEqual([]);
});

test("#103: a link to what waits that comes while a chat link waits opens what waits, and the chat link never opens", async ({
  page,
}) => {
  await cold(page, false, "&waits=reply");
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await page.evaluate(() =>
    (window as unknown as Window).clawtrateFixture.openLink("clawtrate://open"),
  );
  await expect(notice(page)).toHaveCount(0);
  const card = page.getByTestId("transcript").getByTestId("service-card");
  await expect(card).toBeInViewport();
  await expect(card.locator(":focus")).toHaveCount(1);
  await connects(page, "studio");
  await expect(row(page, "Otto", "Studio")).toBeEnabled();
  await settle(page);
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await expect(notice(page)).toHaveCount(0);
  expect(await asked(page)).toEqual([]);
});

/** The budget page Otto published in the chat on screen, and its switch. */
const budget = (page: Page) =>
  page
    .getByTestId("interactive-page")
    .frameLocator("iframe")
    .getByRole("switch", { name: BUDGET.toggle });

test("#103: a press in a bot's page while a link waits keeps that page on screen, and the link is offered", async ({
  page,
}) => {
  await cold(page, false, "", "page-budget");
  await expect(budget(page)).not.toBeChecked();
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  // The press is in the page's own frame: the window around it sees no press.
  await budget(page).click();
  await expect(budget(page)).toBeChecked();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await expect(budget(page)).toBeChecked();
  expect(await asked(page)).toEqual([]);
});

test("#103: typing in a bot's page that had the keyboard before a link came keeps that page on screen", async ({
  page,
}) => {
  await cold(page, false, "", "page-budget");
  await budget(page).focus();
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await connects(page, "studio", 600);
  await page.keyboard.press("Space");
  await expect(budget(page)).toBeChecked();
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await expect(budget(page)).toBeChecked();
  await expect(budget(page)).toBeFocused();
  expect(await asked(page)).toEqual([]);
});

test("#103: a link's wait and its offer are each said once", async ({ page }) => {
  await cold(page);
  await watchLiveRegions(page);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await input(page).click();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await settle(page);
  expect(await timesSaid(page, WAITS)).toBe(1);
  expect(await timesSaid(page, READY)).toBe(1);
});

test.describe("Beside a Work drawer", () => {
  test.use(contextFor(SIZES.find((size) => size.name === "800")!));

  test("#103: a notification chosen under Settings over the Work drawer closes both, and the waiting link is offered", async ({
    page,
  }) => {
    await cold(page, false, "&notify=on");
    await page.getByRole("button", { name: "Show work panel" }).first().click();
    const work = page.getByRole("dialog", { name: "Work" });
    await expect(work).toBeVisible();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await link(page);
    await expect(notice(page)).toHaveText(WAITS);
    // Pressed in the system's notifications: the page itself sees no press.
    await page.evaluate(() => {
      const at = window as unknown as Window;
      const state = at.clawtrateFixture.getState();
      const task = state.tasksByBot.pip![0]!;
      at.clawtrateNotifications.choose({
        gatewayId: state.connection.gatewayId!,
        botId: "pip",
        taskKey: task.key,
        sessionId: task.sessionId!,
        card: null,
      });
    });
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(title(page)).toHaveAccessibleName(/^Pip/);
    await expect(work).toBeHidden();
    await expect(page.locator("#bots-rail")).not.toHaveAttribute("inert", "");
    await connects(page, "studio");
    await expect(openIt(page)).toBeVisible();
    await settle(page);
    await expect(title(page)).toHaveAccessibleName(/^Pip/);
    await expect(work).toBeHidden();
    expect(await asked(page)).toEqual([]);
  });

  test("#103: a link offered under the Work drawer is said once, as the drawer closes", async ({
    page,
  }) => {
    await cold(page);
    await page.getByRole("button", { name: "Show work panel" }).first().click();
    const work = page.getByRole("dialog", { name: "Work" });
    await expect(work).toBeVisible();
    await watchLiveRegions(page);
    await link(page);
    await expect(notice(page)).toHaveText(WAITS);
    await work.click({ position: { x: 20, y: 120 } });
    await connects(page, "studio");
    await expect(notice(page)).toContainText(READY);
    await settle(page);
    // The sidebar is inert under the drawer: nothing there can be heard.
    expect(await timesSaid(page, WAITS)).toBe(0);
    expect(await timesSaid(page, READY)).toBe(0);
    await work.getByRole("button", { name: "Close work panel" }).click();
    await expect(work).toBeHidden();
    await expect.poll(() => timesSaid(page, READY)).toBe(1);
    await settle(page);
    expect(await timesSaid(page, READY)).toBe(1);
    expect(await asked(page)).toEqual([]);
  });
});

test.describe("In one pane", () => {
  test.use(contextFor(SIZES.find((size) => size.phone)!));

  test("#103: the waiting link and its Open show over a chat, where the sidebar isn't drawn", async ({
    page,
  }) => {
    await cold(page);
    await showList(page);
    await row(page, "Pip", "This Mac").click();
    await expect(input(page)).toBeVisible();
    await link(page);
    await expect(notice(page)).toBeVisible();
    await expect(notice(page)).toHaveText(WAITS);
    await input(page).fill("Hello Pip");
    await input(page).press("End");
    await connects(page, "studio");
    await expect(openIt(page)).toBeInViewport({ ratio: 1 });
    await expect(input(page)).toHaveValue("Hello Pip");
    await openIt(page).click();
    await expect(input(page)).toHaveValue("Check the backups");
    expect(await asked(page)).toEqual(["studio"]);
  });
});
