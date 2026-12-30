// The rail's task actions and arrangement, as baselines at every width in both
// themes: the task menu, rename in place, the Settled group, the delete and
// Stop and settle confirmations, pins and sections, unread, the waiting rows
// and the "+" menu. Each is on the engine (`rail-engine.ts`) but the pins and
// sections the gateway keeps for its user, which the engine doesn't keep.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, showList, SIZES, THEMES } from "./fixture.ts";
import { railOnEngine } from "./rail-engine.ts";

const OTTO = "bot=otto&task=agent:otto:disk-space";

/** A task row in the rail, by its title. */
const taskRow = (page: Page, title: string) =>
  page.getByTestId("task").filter({ hasText: title }).first();

/** Reveal older tasks beyond the first four rows. */
async function reach(page: Page, title: string) {
  if (await taskRow(page, title).isVisible()) return;
  await page
    .getByRole("button", { name: /^Show \d+ more$/ })
    .first()
    .click();
}

/** Open a task's menu from the keyboard, as on every width. */
async function taskMenu(page: Page, title: string) {
  await reach(page, title);
  await taskRow(page, title).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
}

type Scene = {
  name: string;
  rows: string;
  query: string;
  prepare: (page: Page) => Promise<void>;
  /** Recorded in the dark theme alone. */
  darkOnly?: true;
  /** On the gateway, whose arrangement it shows. */
  gateway?: true;
};

export const RAIL_TASK_SCENES: Scene[] = [
  {
    name: "rail-task-menu",
    rows: "F-025 F-056 F-277 F-278",
    query: `scene=rail-synced&${OTTO}`,
    prepare: async (page) => {
      await showList(page);
      await taskMenu(page, "Certificate renewal");
    },
  },
  {
    name: "rail-rename",
    rows: "F-056",
    query: `scene=rail-synced&${OTTO}`,
    prepare: async (page) => {
      await showList(page);
      await reach(page, "Certificate renewal");
      await taskRow(page, "Certificate renewal").focus();
      await page.keyboard.press("F2");
      await expect(page.getByTestId("task-rename")).toBeVisible();
    },
  },
  {
    // "Regenerate name" on its way, on a task Clawtrate made: the row's title breathes until the
    // answer comes (#1673).
    name: "rail-regenerating",
    rows: "F-056",
    query: `scene=rail-write&${OTTO}`,
    darkOnly: true,
    prepare: async (page) => {
      await showList(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { holdRail(type: string): void };
        };
        clawtrateFixture.holdRail("regenerateTaskName");
      });
      await page.getByRole("button", { name: "New task with Otto" }).click();
      await expect(page.locator(".title-pill-task")).toHaveText("New task");
      // A phone shows the new task's chat: back to the list.
      await showList(page);
      await taskMenu(page, "New task");
      await page.getByRole("menuitem", { name: "Regenerate name" }).click();
      await page.mouse.move(0, 0);
      await expect(taskRow(page, "New task")).toHaveAttribute("aria-busy", "true");
    },
  },
  {
    name: "rail-archived",
    rows: "F-277",
    query: `scene=rail-synced&${OTTO}`,
    prepare: async (page) => {
      await showList(page);
      await page.getByRole("button", { name: "Settled" }).first().click();
      await expect(page.getByTestId("archived-task")).toHaveCount(2);
    },
  },
  {
    name: "rail-only-task-archived",
    rows: "F-277",
    query: "scene=rail-write&bot=marlow",
    darkOnly: true,
    prepare: async (page) => {
      await showList(page);
      await page.evaluate(() => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: {
              setState(change: (state: Record<string, unknown>) => Record<string, unknown>): void;
            };
          }
        ).clawtrateFixture;
        fixture.setState((state) => {
          const tasksByBot = state.tasksByBot as Record<string, Array<Record<string, unknown>>>;
          const transcripts = state.transcripts as Record<string, Record<string, unknown>>;
          const main = tasksByBot.marlow![0]!;
          const extra = {
            ...main,
            key: "agent:marlow:extra",
            sessionId: "marlow-extra",
            title: "Extra notes",
            isMain: undefined,
            updatedAt: (main.updatedAt as number) + 60_000,
          };
          return {
            ...state,
            tasksByBot: { ...tasksByBot, marlow: [extra, main] },
            transcripts: {
              ...transcripts,
              "agent:marlow:extra": {
                ...transcripts["agent:marlow:main"],
                sessionKey: "agent:marlow:extra",
              },
            },
          };
        });
      });
      await taskMenu(page, "Extra notes");
      await page.getByRole("menuitem", { name: "Settle" }).click();
      await expect(taskRow(page, "Extra notes")).toHaveCount(0);
      await expect(
        page.getByRole("list", { name: "Marlow's tasks" }).getByRole("button", { name: "Settled" }),
      ).toHaveAttribute("aria-expanded", "false");
      // The settle's notice, dismissed, and the transient 2 s screen-reader announcement cleared,
      // so the record never races either timer.
      await page.getByTestId("rail-notice").getByRole("button", { name: "Dismiss" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "Settled “Extra notes”" }),
      ).toHaveCount(0);
    },
  },
  {
    name: "rail-delete-confirm",
    rows: "F-278",
    query: `scene=rail-synced&${OTTO}`,
    prepare: async (page) => {
      await showList(page);
      await taskMenu(page, "Certificate renewal");
      await page.getByRole("menuitem", { name: "Delete…" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  {
    name: "rail-stop-archive",
    rows: "F-277",
    query: `scene=rail-synced&${OTTO}`,
    prepare: async (page) => {
      await showList(page);
      await taskMenu(page, "Rotate the logs");
      await page.getByRole("menuitem", { name: "Stop and settle…" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  {
    name: "rail-pins-sections",
    rows: "F-014 F-016",
    query: `gateway=on&scene=rail-synced&${OTTO}`,
    gateway: true,
    prepare: showList,
  },
  {
    name: "rail-unread",
    rows: "F-022",
    query: `scene=rail-write&${OTTO}`,
    prepare: async (page) => {
      await showList(page);
      await taskMenu(page, "Certificate renewal");
      await page.getByRole("menuitem", { name: "Mark as unread" }).click();
      await expect(taskRow(page, "Certificate renewal").locator(".unread-dot")).toHaveCount(1);
      // The pointer leaves the row the menu closed over, and that row's tooltip goes with it. On a
      // wide window the marked row keeps focus; focus the app put back after a click shows no tip.
      await page.mouse.move(0, 0);
      await expect(
        page.getByTestId("rail-tooltip").filter({ hasNotText: "Certificate renewal warning" }),
      ).toHaveCount(0);
    },
  },
  {
    name: "rail-waiting",
    rows: "F-021 F-057",
    query: `scene=rail-waiting&${OTTO}`,
    prepare: showList,
  },
  {
    // Every bot, filtered by name or role: the list takes the rail and the tasks step aside. Nine
    // bots, more than fit, so All N bots is there to press.
    name: "rail-all-bots",
    rows: "F-012",
    query: `scene=rail-bots-9&${OTTO}`,
    prepare: async (page) => {
      await showList(page);
      await page.getByRole("button", { name: /^Show all \d+ bots$/ }).click();
      await page.getByRole("searchbox", { name: "Filter bots" }).fill("mar");
      await expect(page.locator(".rail-roster").getByTestId("bot")).toHaveCount(1);
    },
  },
];

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      if (theme === "dark" && (size.name === "1440" || size.phone))
        test("#6649: Stop and settle explains where waiting messages go beside another bot's draft", async ({
          page,
        }) => {
          await openFixture(page, `scene=rail-synced&${OTTO}`, theme);
          await railOnEngine(page);
          await settle(page);
          await showList(page);
          await page.evaluate(() => {
            type Call = { type: string; key: string; stamp: { gatewayId: string } };
            const { clawtrateFixture: fixture } = window as unknown as {
              clawtrateFixture: { invoke(command: Call): Promise<unknown> };
            };
            const invoke = fixture.invoke.bind(fixture);
            fixture.invoke = async (command) => {
              if (command.type !== "waitingToSettle") return invoke(command);
              localStorage.setItem(
                `clawtrate.draft-hand-to.engine:${command.stamp.gatewayId}|${command.key}`,
                JSON.stringify({ botId: "juniper", name: "Juniper", insert: "@Juniper" }),
              );
              return { count: 2, last: "second" };
            };
          });
          await taskMenu(page, "Rotate the logs");
          await page.getByRole("menuitem", { name: "Stop and settle…" }).click();
          const dialog = page.getByRole("dialog", { name: /Stop and settle/ });
          await expect(dialog).toContainText(
            "Your draft stays in the message box. Your 2 waiting messages appear above it.",
          );
          await expect(dialog).toHaveScreenshot(`rail-settle-beside-draft-dark-${size.name}.png`);
        });
      if (theme === "dark" && (size.name === "1440" || size.phone))
        test("#5911: the question before a chat's delete comes again when the chat has new messages", async ({
          page,
        }) => {
          await openFixture(page, `scene=rail-synced&${OTTO}`, theme);
          await railOnEngine(page);
          await settle(page);
          await showList(page);
          // The engine's refusal, twice: someone wrote there while the question stood.
          await page.evaluate(() => {
            type Call = { type: string };
            const { clawtrateFixture: fixture } = window as unknown as {
              clawtrateFixture: { invoke(command: Call): Promise<unknown> };
            };
            const invoke = fixture.invoke.bind(fixture);
            let refused = 0;
            fixture.invoke = async (command) => {
              if (command.type !== "deleteTask" || refused === 2) return invoke(command);
              refused += 1;
              const words = "This chat has new messages.";
              throw Object.assign(new Error(words), { kind: "new-messages" });
            };
          });
          await taskMenu(page, "Certificate renewal");
          await page.getByRole("menuitem", { name: "Delete…" }).click();
          const dialog = page.getByRole("dialog", { name: /^Delete “Certificate renewal/ });
          const button = dialog.getByRole("button", { name: "Delete" });
          const cancel = dialog.getByRole("button", { name: "Cancel" });
          const line = dialog.getByRole("alert");
          // Enter still held as the question comes again presses nothing.
          await button.focus();
          await page.keyboard.down("Enter");
          await expect(line).toHaveText("This chat has new messages.");
          await expect(cancel).toBeFocused();
          await page.keyboard.down("Enter");
          await page.keyboard.up("Enter");
          await expect(line).toHaveText("This chat has new messages.");
          // Nor does the second click of a double-click.
          await button.hover();
          await page.mouse.down({ clickCount: 1 });
          await page.mouse.up({ clickCount: 1 });
          await expect(cancel).toBeFocused();
          await page.mouse.down({ clickCount: 2 });
          await page.mouse.up({ clickCount: 2 });
          await expect(line).toHaveText("This chat has new messages.");
          await settle(page);
          await expect(dialog).toHaveScreenshot(`rail-delete-new-messages-dark-${size.name}.png`);
          await dialog.getByRole("button", { name: "Delete" }).click();
          await expect(dialog).toHaveCount(0);
          await expect(taskRow(page, "Certificate renewal")).toHaveCount(0);
        });

      if (theme === "dark" && (size.name === "1440" || size.phone))
        test("#6634: the question before a delete says that an app nobody saved goes with the chat", async ({
          page,
        }) => {
          await openFixture(page, `scene=rail-synced&${OTTO}`, theme);
          await railOnEngine(page);
          await settle(page);
          await showList(page);
          await page.evaluate(() => {
            type Call = { type: string };
            const { clawtrateFixture: fixture } = window as unknown as {
              clawtrateFixture: { invoke(command: Call): Promise<unknown> };
            };
            const invoke = fixture.invoke.bind(fixture);
            fixture.invoke = async (command) =>
              command.type === "waitingToSettle"
                ? { count: 0, last: null, unsavedApps: 1 }
                : invoke(command);
          });
          await taskMenu(page, "Certificate renewal");
          await page.getByRole("menuitem", { name: "Delete…" }).click();
          const dialog = page.getByRole("dialog", { name: /^Delete/ });
          await expect(dialog).toContainText(
            "1 app made here that you haven't saved goes too, with everything kept in it. Saved apps stay in Apps.",
          );
          await expect(dialog).toHaveScreenshot(`rail-delete-app-dark-${size.name}.png`);
        });

      for (const scene of RAIL_TASK_SCENES) {
        if (scene.darkOnly && theme !== "dark") continue;
        test(`${scene.rows}: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          if (!scene.gateway) await railOnEngine(page);
          await settle(page);
          await scene.prepare(page);
          await settle(page);
          await expect(page).toHaveScreenshot(`${scene.name}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}
