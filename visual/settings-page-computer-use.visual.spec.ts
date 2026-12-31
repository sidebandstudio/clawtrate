// Settings › Computer use on the engine (#4657): the bots that may use this Mac, each with the switch
// its own settings have, what macOS has given Clawtrate, and how a session is watched, taken over or
// stopped. The bots' access and macOS's answers are made up: the fixture's stand-in answers for
// macOS, and nothing here reads or asks for a real permission.

import { test, type Page } from "@playwright/test";
import { holdFrames, releaseFrames } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";
import { TASK, type Fixture } from "./link-chips-helpers.ts";

/**
 * The page with Otto allowed this Mac, or no bot (`on` null), and the others not, each on View and
 * control. The fixture turns a switch and changes a level as the engine does, or refuses the level
 * while `window.refuses`, and keeps what it was sent in `window.sent`.
 */
async function computerUse(
  page: Page,
  theme: Theme,
  query = "",
  on: string | null = "otto",
  before = async () => {},
) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on${query}`, theme);
  await page.evaluate((on) => {
    type Command = { type: string; botId?: string; on?: boolean; level?: "control" | "view" };
    const shown = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: Command): Promise<unknown> };
      sent: Command[];
      refuses?: boolean;
    };
    const fixture = shown.clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        scopes: ["read", "operate", "manage", "owner"],
        macTaskAccess: true,
      },
      bots: state.bots.map((bot) => ({
        ...bot,
        canUseMac: bot.id === on,
        macLevel: "control" as const,
      })),
    }));
    shown.sent = [];
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type !== "setBotComputer" && command.type !== "setBotMacLevel")
        return invoke(command);
      shown.sent.push(command);
      const { level } = command;
      if (level !== undefined) {
        if (shown.refuses) throw new Error("refused");
        fixture.setState((state) => ({
          ...state,
          bots: state.bots.map((bot) =>
            bot.id !== command.botId
              ? bot
              : { ...bot, macLevel: level, ...(level === "control" && { canUseMac: false }) },
          ),
        }));
        return;
      }
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) =>
          bot.id === command.botId ? { ...bot, canUseMac: command.on === true } : bot,
        ),
      }));
    };
  }, on);
  await before();
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Computer use" }).click();
  const section = page.getByTestId("computer-use");
  await expect(section).toBeVisible();
  return section;
}

const TRY_WORDS = "Take a screenshot and tell me what you see.";
const field = (page: Page) => page.getByTestId("composer-input");
/** Every message the fixture was asked to send. */
const sends = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
      .map((each) => each.type)
      .filter((type) => type.startsWith("send")),
  );

/**
 * The setup card open with no permission given and every bot asking. Otto's chat, its main one here,
 * is open under Settings; `before` is what is done in it first.
 */
async function setUp(page: Page, theme: Theme, query = "", before = async () => {}) {
  const section = await computerUse(page, theme, `&mac-permissions=${query}`, null, async () => {
    await page.evaluate((task) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((each) => ({ ...each, isMain: each.key === task })),
        },
      }));
    }, TASK);
    await before();
  });
  await section.getByRole("button", { name: "Get started" }).click();
  return page.getByRole("dialog", { name: "Set up this Mac" });
}

/** Both permissions given in the stand-in for macOS, and the window come back to. */
const give = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { macPermissions: { read(): Promise<unknown> } };
    };
    clawtrateFixture.macPermissions.read = async () => ({ recording: true, accessibility: true });
    window.dispatchEvent(new Event("focus"));
  });

/** This Mac's own engine, which offers its Mac, has given its bots: none, or none any more. */
const noBots = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, macComputer: true },
      bots: [],
      tasksByBot: {},
    }));
  });

/**
 * One of Otto's chats that isn't the one open under Settings has this Mac, or none has it any more
 * (`running` false). Stop frees it, as the engine does, and its screen is a plain picture.
 */
const session = (page: Page, running: boolean | "recording" = true) =>
  page.evaluate(
    ({ task, running }) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: Fixture & { invoke(command: { type: string }): Promise<unknown> };
      };
      const use = (on: boolean) =>
        fixture.setState((state) => {
          const other = state.tasksByBot.otto!.find((each) => each.key !== task)!.key;
          return {
            ...state,
            tasksByBot: {
              ...state.tasksByBot,
              otto: state.tasksByBot.otto!.map(
                ({ usesMac: _, sawMac: _saw, macNeeds: _needs, ...each }) =>
                  on && each.key === other
                    ? {
                        ...each,
                        usesMac: true as const,
                        ...(running === "recording"
                          ? { macNeeds: "recording" as const }
                          : { sawMac: true as const }),
                      }
                    : each,
              ),
            },
          };
        });
      use(Boolean(running));
      if (!running) return;
      const jpeg = document.createElement("canvas").toDataURL("image/jpeg").split(",")[1];
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "viewMac")
          return { status: "frame", working: true, control: false, jpeg };
        if (command.type !== "stopMac") return invoke(command);
        use(false);
        return true;
      };
    },
    { task: TASK, running },
  );

/**
 * Two of Otto's chats have a yes of their own to this Mac, and `settled` more with the first one's
 * title. The fixture ends one as the engine does, and refuses while it is offline.
 */
const allowTasks = (page: Page, settled = 0) =>
  page.evaluate((settled) => {
    type Ends = { type: string; key?: string };
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: Ends): Promise<unknown> };
    };
    const own = (on: (key: string, index: number) => boolean) =>
      fixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map(({ mayUseMac: _, ...each }, index) =>
            on(each.key, index)
              ? { ...each, mayUseMac: true as const, createdAt: Date.UTC(2026, 11, 19, 9) }
              : each,
          ),
        },
        bots: state.bots.map((bot) => {
          const kept = bot.settledMac?.filter(({ key }) => on(key, 0));
          return bot.id === "otto" && kept ? { ...bot, settledMac: kept } : bot;
        }),
      }));
    const allowed = new Set<string>();
    if (settled > 0)
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) =>
          bot.id === "otto"
            ? {
                ...bot,
                settledMac: Array.from({ length: settled }, (_, n) => ({
                  key: `settled-${n}`,
                  title: state.tasksByBot.otto![0]!.title,
                  createdAt: Date.UTC(2026, 11, 20 + n, 9),
                })),
              }
            : bot,
        ),
      }));
    own((key, index) => index < 2 && allowed.add(key).has(key));
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type !== "endTaskMac") return invoke(command);
      if (fixture.getState().connection.status !== "connected") throw new Error("offline");
      allowed.delete(command.key!);
      own((key) => allowed.has(key));
    };
  }, settled);

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`Settings › Computer use ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) =>
        `settings-page-computer-use-${state}-${theme}-${size.name}.png`;

      if (theme === "dark")
        test("#6670: dismissing the example leaves the original draft ready and unsent", async ({
          page,
        }) => {
          const words = "Keep this note for the morning.";
          const card = await setUp(page, theme, "", () => field(page).fill(words));
          await give(page);
          await card.getByRole("button", { name: "Try it" }).click();
          await expect(settingsPage(page)).toHaveCount(0);
          const notice = page.getByTestId("left-out");
          await expect(notice.getByRole("button", { name: "Use it in a new task" })).toBeVisible();
          await expect(field(page)).toHaveValue(words);
          await picture(page.getByTestId("composer"), name("draft-kept"));
          await notice.getByRole("button", { name: "Dismiss" }).click();
          await expect(notice).toHaveCount(0);
          await expect(field(page)).toHaveValue(words);
          expect(await sends(page)).toEqual([]);
        });

      test("#4657: lists each bot of this Mac with its switch, and how a session is watched or stopped", async ({
        page,
      }) => {
        const section = await computerUse(page, theme);
        await expect(section.getByRole("heading", { name: "Let bots use this Mac" })).toBeVisible();
        await expect(
          section
            .getByRole("group", { name: "Bots on this Mac" })
            .getByRole("switch", { name: "Otto" }),
        ).toHaveAttribute("aria-checked", "true");
        // Only Otto's is on: the others' are drawn off, each in the bots' own group.
        await expect(
          section
            .getByRole("group", { name: "Bots on this Mac" })
            .locator('[role="switch"][aria-checked="true"]'),
        ).toHaveCount(1);
        await expect(section.getByTestId("computer-use-session")).toContainText(
          "Watch, take over or stop",
        );
        await picture(page, name("bots"));
      });

      test("#6463: names each task allowed on its own, and Remove takes back that one alone", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "", null, () => allowTasks(page));
        const bots = section.getByRole("group", { name: "Bots on this Mac" });
        await expect(bots.getByRole("switch", { name: "Otto" })).toHaveAttribute(
          "aria-checked",
          "false",
        );
        await expect(bots.getByText("Asks, except in 2 tasks", { exact: true })).toBeVisible();
        const tasks = section.getByRole("group", { name: "Tasks allowed without asking" });
        const remove = tasks.getByRole("button", { name: /^Remove access from /u });
        await expect(remove).toHaveCount(2);
        await tasks.scrollIntoViewIfNeeded();
        await picture(page, name("tasks"));
        await remove.first().click();
        await expect(remove).toHaveCount(1);
        await expect(bots.getByText("Asks, except in 1 task", { exact: true })).toBeVisible();
        await remove.click();
        await expect(tasks).toHaveCount(0);
        await expect(bots.getByRole("heading", { name: "Bots on this Mac" })).toBeFocused();
        await expect(bots.locator('[role="switch"][aria-checked="true"]')).toHaveCount(0);
        expect(
          await page.evaluate(() =>
            (window as unknown as { sent: { type: string }[] }).sent.map((each) => each.type),
          ),
        ).toEqual([]);
      });

      test("#6608: a settled task's access is told from others of its name, and removed by key without reopening it", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "", null, () => allowTasks(page, 2));
        await expect(section.getByText("Asks, except in 4 tasks", { exact: true })).toBeVisible();
        const tasks = section.getByRole("group", { name: "Tasks allowed without asking" });
        const remove = tasks.getByRole("button", { name: /^Remove access from /u });
        await expect(remove).toHaveCount(4);
        const row = (n: number) => section.getByTestId(`computer-use-task-settled-${n}`);
        for (const n of [0, 1]) {
          await expect(row(n)).toContainText(
            "Otto may use this Mac in this settled task, started ",
          );
          await expect(row(n).getByRole("button")).toHaveText(["Remove"]);
        }
        const names = await remove.evaluateAll((all) =>
          all.map((each) => each.getAttribute("aria-label")),
        );
        expect(new Set(names).size).toBe(4);
        await tasks.scrollIntoViewIfNeeded();
        await picture(page, name("settled-tasks"));
        const online = (status: "connected" | "reconnecting") =>
          page.evaluate((status) => {
            const { clawtrateFixture: fixture } = window as unknown as {
              clawtrateFixture: Fixture;
            };
            fixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, status },
            }));
          }, status);
        // Offline nothing goes, and it says so. Back online the same press takes that one alone.
        await online("reconnecting");
        await row(0).getByRole("button").press("Enter");
        await expect(row(0)).toContainText("Couldn’t change Mac access. Started ");
        await expect(remove).toHaveCount(4);
        await online("connected");
        await row(0).getByRole("button").press("Enter");
        await expect(row(0)).toHaveCount(0);
        await expect(row(1)).toBeVisible();
        await expect(remove).toHaveCount(3);
        expect(
          await page.evaluate(() =>
            (window as unknown as { sent: { type: string }[] }).sent.map((each) => each.type),
          ),
        ).toEqual([]);
      });

      test("#4657: shows which Mac permissions are on, and a press opens only that one's page", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=recording");
        const group = section.getByRole("group", { name: "Mac permissions" });
        await expect(group.getByRole("button", { name: /^Screen Recording/u })).toContainText("On");
        await expect(group.getByRole("button", { name: /^Accessibility/u })).toContainText("Off");
        const opened = () =>
          page.evaluate(
            () => (window as unknown as { clawtratePanesOpened: string[] }).clawtratePanesOpened,
          );
        expect(await opened()).toEqual([]);
        // The page's lower half, down to its last row.
        await section.getByTestId("computer-use-session").scrollIntoViewIfNeeded();
        await picture(page, name("permissions"));
        await group.getByRole("button", { name: /^Accessibility/u }).click();
        expect(await opened()).toEqual(["accessibility"]);
      });

      test("#5506: Mac permissions stand above the bots, with their guide beside the heading", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=");
        await expect(section.getByRole("group").getByRole("heading")).toHaveText([
          "Mac permissions",
          "Bots on this Mac",
          "During a session",
        ]);
        await expect(section.getByTestId("computer-use-set-up")).toHaveCSS("height", "36px");
      });

      for (const [said, answer] of [
        ["on", { recording: true, accessibility: true }],
        ["off", { recording: false, accessibility: false }],
      ] as const)
        test(`#5506: the permissions stand there before macOS answers, and the bots stay in place when it says ${said}`, async ({
          page,
        }) => {
          const section = await computerUse(page, theme, "&mac-permissions=", "otto", () =>
            page.evaluate(() => {
              const waits = window as unknown as {
                clawtrateFixture: { macPermissions: { read(): Promise<unknown> } };
                answer: (given: unknown) => void;
              };
              waits.clawtrateFixture.macPermissions.read = () =>
                new Promise((resolve) => (waits.answer = resolve));
            }),
          );
          const rows = section.getByTestId("computer-use-permissions").getByRole("button");
          await expect(rows).toHaveText([/^Screen Recording/u, /^Accessibility/u]);
          await expect(rows.filter({ hasText: /\b(On|Off)$/u })).toHaveCount(0);
          const bots = section.getByRole("group", { name: "Bots on this Mac" });
          const before = (await bots.boundingBox())!.y;
          await page.evaluate(
            (given) => (window as unknown as { answer(given: unknown): void }).answer(given),
            answer,
          );
          await expect(rows.filter({ hasText: new RegExp(`${said}$`, "iu") })).toHaveCount(2);
          expect((await bots.boundingBox())!.y).toBeCloseTo(before, 0);
        });

      if (theme === "dark")
        test("#8694: Computer use shows an unanswered screen check beside the known answer and checks again without opening a pane", async ({
          page,
        }) => {
          const section = await computerUse(
            page,
            theme,
            "&mac-permissions=accessibility",
            "otto",
            () =>
              page.evaluate(() => {
                const win = window as unknown as {
                  clawtrateFixture: { macPermissions: { read(): Promise<unknown> } };
                  reply: (answer: unknown) => void;
                };
                win.clawtrateFixture.macPermissions.read = () =>
                  new Promise((resolve) => (win.reply = resolve));
              }),
          );
          const group = section.getByRole("group", { name: "Mac permissions" });
          const recording = section.getByTestId("computer-use-recording");
          const answer = (recording: boolean | null) =>
            page.evaluate(
              (recording) =>
                (window as unknown as { reply(answer: unknown): void }).reply({
                  recording,
                  accessibility: true,
                }),
              recording,
            );
          await expect(recording).toHaveAccessibleName("Screen Recording Checking…");
          await expect(recording).toBeDisabled();
          await picture(group, name("checking"));
          await answer(null);
          await expect(recording).toHaveAccessibleName("Screen Recording Couldn't check");
          await expect(recording).toBeDisabled();
          await expect(section.getByTestId("computer-use-accessibility")).toHaveAccessibleName(
            "Accessibility On",
          );
          await expect(section.getByTestId("computer-use-set-up")).toHaveCount(0);
          await picture(group, name("unanswered"));
          await group.getByRole("button", { name: "Check again" }).click();
          await expect(recording).toHaveAccessibleName("Screen Recording Checking…");
          await answer(true);
          await expect(recording).toHaveAccessibleName("Screen Recording On");
          await expect(group.getByRole("button", { name: "Check again" })).toHaveCount(0);
          expect(
            await page.evaluate(
              () => (window as unknown as { clawtratePanesOpened: string[] }).clawtratePanesOpened,
            ),
          ).toEqual([]);
        });

      test("#5649: when macOS can't be asked, the two rows and the bots under them stay in place, without On or Off", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=recording,accessibility");
        const rows = section.getByTestId("computer-use-permissions").getByRole("button");
        await expect(rows.filter({ hasText: /On$/u })).toHaveCount(2);
        const bots = section.getByRole("group", { name: "Bots on this Mac" });
        const before = (await bots.boundingBox())!.y;
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { macPermissions: { read(): Promise<unknown> } };
          };
          clawtrateFixture.macPermissions.read = () => Promise.reject(new Error("failed"));
          window.dispatchEvent(new Event("focus"));
        });
        await expect(rows.filter({ hasText: /\b(On|Off)$/u })).toHaveCount(0);
        for (const [index, name] of ["Screen Recording", "Accessibility"].entries())
          await expect(rows.nth(index)).toHaveAccessibleName(`${name} Couldn't check`);
        expect((await bots.boundingBox())!.y).toBeCloseTo(before, 0);
      });

      test("#5506: How it works says the three steps in a sheet, with the guide at its end, from the card and beside Mac permissions", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=");
        const sheet = page.getByRole("dialog", { name: "Computer use" });
        for (const name of ["How Mac permissions work", "How it works"]) {
          const opener = section.getByRole("button", { name, exact: true });
          await opener.click();
          await expect(sheet.locator(".sp-title")).toHaveText([
            "1. Choose what a bot may do",
            "2. Set up the Mac",
            "3. Approve access",
          ]);
          await expect(sheet.getByRole("link", { name: "Read the guide" })).toHaveAttribute(
            "href",
            "https://clawtrate.dev/docs/#watch-a-bot-s-computer",
          );
          if (name === "How it works")
            await picture(page, `settings-computer-use-how-${theme}-${size.name}.png`);
          await sheet.getByRole("button", { name: "Done" }).click();
          await expect(sheet).toHaveCount(0);
          await expect(opener).toBeFocused();
        }
      });

      test("#6463: How it works says the same of an engine from before the yes for one run, and names no option", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=");
        for (const macTaskAccess of [true, false]) {
          await page.evaluate((macTaskAccess) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, macTaskAccess },
            }));
          }, macTaskAccess);
          await section.getByRole("button", { name: "How it works", exact: true }).click();
          const sheet = page.getByRole("dialog", { name: "Computer use" });
          await expect(
            sheet.getByText(
              "Choose how long to allow access from the options shown. You can watch, take control or stop.",
              { exact: true },
            ),
          ).toBeVisible();
          await expect(sheet).not.toContainText(/one run|whole task|always/iu);
          await sheet.getByRole("button", { name: "Done" }).click();
        }
      });

      test("#4657: a bot's switch here turns its Mac access on, as its own settings do", async ({
        page,
      }) => {
        const section = await computerUse(page, theme);
        const pip = section
          .getByRole("group", { name: "Bots on this Mac" })
          .getByRole("switch", { name: "Pip" });
        await expect(pip).toHaveAttribute("aria-checked", "false");
        await pip.click();
        await expect(pip).toHaveAttribute("aria-checked", "true");
        expect(
          await page.evaluate(() =>
            (
              window as unknown as { sent: { type: string; botId: string; on: boolean }[] }
            ).sent.map((each) => [each.type, each.botId, each.on]),
          ),
        ).toEqual([["setBotComputer", "pip", true]]);
      });

      test("#4657: one bot on View only and the others not, with the sentence on commands once below them", async ({
        page,
      }) => {
        const section = await computerUse(page, theme);
        const bots = section.getByRole("group", { name: "Bots on this Mac" });
        const pip = bots.getByRole("radiogroup", { name: "What Pip may do on this Mac" });
        const note = bots.getByText("View only covers the screen.");
        await expect(note).toHaveCount(0);
        await pip.getByRole("radio", { name: "View only" }).click();
        await expect(pip.getByRole("radio", { name: "View only" })).toBeChecked();
        await expect(bots.getByRole("radio", { name: "View only", checked: true })).toHaveCount(1);
        await expect(note).toHaveCount(1);
        // The choice is the row's own: beside its switch, or on phone width under the bot's name.
        const row = (await pip.boundingBox())!;
        const toggle = (await bots.getByRole("switch", { name: "Pip" }).boundingBox())!;
        if (size.phone) expect(row.y).toBeGreaterThanOrEqual(toggle.y + toggle.height / 2);
        else expect(row.x + row.width).toBeLessThanOrEqual(toggle.x);
        expect(row.x + row.width).toBeLessThanOrEqual(size.width);
        await note.scrollIntoViewIfNeeded();
        await picture(page, name("view-only"));
      });

      if (theme === "dark")
        test("#6666: before the first picture Settings names Screen Recording and keeps Watch and Stop visible", async ({
          page,
        }) => {
          const section = await computerUse(page, theme);
          await session(page, "recording");
          const row = section.getByTestId("computer-use-running");
          await expect(row).toContainText("Otto is waiting for Screen Recording on this Mac");
          await row.scrollIntoViewIfNeeded();
          for (const label of ["Watch", "Stop"]) {
            await expect(row.getByRole("button", { name: label })).toBeInViewport({ ratio: 0.99 });
          }
          await picture(row, name("waiting-recording"));
        });

      test("#4657: while a bot uses this Mac, During a session starts with which bot, its chat, Watch and Stop", async ({
        page,
      }) => {
        const section = await computerUse(page, theme);
        const group = section.getByRole("group", { name: "During a session" });
        const row = group.getByTestId("computer-use-running");
        await expect(row).toHaveCount(0);
        await session(page);
        await expect(row).toContainText("Otto is using this Mac");
        const buttons = [
          row.getByRole("button", { name: "Watch" }),
          row.getByRole("button", { name: "Stop" }),
        ];
        for (const button of buttons) {
          const box = (await button.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        }
        await group.getByTestId("computer-use-session").scrollIntoViewIfNeeded();
        await picture(page, name("running"));
      });

      test("#4657: while a permission is missing the first card offers to set this Mac up, and Get started opens the steps", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=", null);
        await expect(section.getByRole("heading", { name: "Set up this Mac" })).toBeVisible();
        await picture(page, name("not-ready"));
        const start = section.getByRole("button", { name: "Get started" });
        await start.focus();
        await page.keyboard.press("Enter");
        const card = page.getByRole("dialog", { name: "Set up this Mac" });
        await expect(card.getByRole("button", { name: "Try it" })).toBeDisabled();
        await expect(card.getByRole("switch", { name: "Otto" })).toHaveAttribute(
          "aria-checked",
          "false",
        );
        await picture(page, name("setup"));
        // Escape closes the card alone, and the keyboard is back on the button.
        await page.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
        await expect(start).toBeFocused();
      });

      test("#4657: with no bot yet the page is in the menu and says so, with the first card and the permissions as with bots", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=recording", null, () =>
          noBots(page),
        );
        const bots = section.getByRole("group", { name: "Bots on this Mac" });
        await expect(bots.getByText("No bots yet.", { exact: true })).toBeVisible();
        await expect(section.getByRole("switch")).toHaveCount(0);
        await expect(section.getByRole("button", { name: "Continue setup" })).toBeVisible();
        await expect(
          section
            .getByRole("group", { name: "Mac permissions" })
            .getByRole("button", { name: /^Accessibility/u }),
        ).toContainText("Off");
        await picture(page, name("no-bot"));
      });

      test("#4657: with no bot yet the setup card gives the permissions, and says to make a bot before trying it", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=", null, () =>
          noBots(page),
        );
        await section.getByRole("button", { name: "Get started" }).click();
        const card = page.getByRole("dialog", { name: "Set up this Mac" });
        await expect(
          card.getByRole("button", { name: "Open System Settings for Accessibility" }),
        ).toBeVisible();
        await expect(card.getByText("Make a bot first, then try it here.")).toBeVisible();
        await expect(card.getByText("Let a bot go ahead without asking")).toHaveCount(0);
        await picture(page, name("setup-no-bot"));
        await give(page);
        await expect(card.getByText("Turn on Clawtrate in the list that opens.")).toHaveCount(0);
        await expect(card.getByRole("button", { name: "Try it" })).toBeDisabled();
      });

      test("#6668: with a bot on View only, setup says that Accessibility is needed for it too and what it still can't do", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=recording", null);
        const why = "Clawtrate needs it for View only bots too. They still can’t click or type.";
        await expect(section.getByText(why)).toHaveCount(0);
        await section
          .getByRole("radiogroup", { name: "What Pip may do on this Mac" })
          .getByRole("radio", { name: "View only" })
          .click();
        await expect(section.getByTestId("computer-use-accessibility")).toContainText(why);
        await section.getByRole("button", { name: "Continue setup" }).click();
        const card = page.getByRole("dialog", { name: "Set up this Mac" });
        await expect(card.getByTestId("computer-use-setup-accessibility")).toContainText(why);
        await expect(card.getByRole("button", { name: "Try it" })).toBeDisabled();
        await picture(page, name("setup-view-only"));
      });

      test("#4657: with both permissions on and every bot asking, Try it opens the chat used last with the words in its message field, unsent", async ({
        page,
      }) => {
        const card = await setUp(page, theme);
        await give(page);
        await expect(
          card.getByText(
            "Opens Otto’s main chat with an example. Otto asks before it uses this Mac.",
          ),
        ).toBeVisible();
        await expect(card.getByText("Turn on Clawtrate in the list that opens.")).toHaveCount(0);
        await picture(page, name("setup-done"));
        await card.getByRole("button", { name: "Try it" }).click();
        await expect(settingsPage(page)).toHaveCount(0);
        await expect(field(page)).toHaveValue(TRY_WORDS);
        await expect(field(page)).toBeFocused();
        expect(await sends(page)).toEqual([]);
      });

      test("#4657: the last step lets a bot go ahead without asking, and Try it is then for that bot", async ({
        page,
      }) => {
        const card = await setUp(page, theme);
        await give(page);
        const pip = card.getByRole("switch", { name: "Pip" });
        await pip.focus();
        await page.keyboard.press("Space");
        await expect(pip).toHaveAttribute("aria-checked", "true");
        await expect(pip).toBeFocused();
        await expect(
          card.getByText(
            "Opens Pip’s main chat with an example. Nothing is sent until you press Send.",
          ),
        ).toBeVisible();
        await picture(page, name("setup-allowed"));
      });

      test("#6671: Continue setup says how many tasks go ahead and where to remove them, and that every bot asks once none does", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=accessibility", null, () =>
          allowTasks(page),
        );
        const open = section.getByRole("button", { name: "Continue setup" });
        const card = page.getByRole("dialog", { name: "Set up this Mac" });
        const step = card.getByTestId("computer-use-setup-bots");
        const every = "Bots ask before they use this Mac, unless you turn one on here.";
        const tasks = section.getByRole("group", { name: "Tasks allowed without asking" });
        const remove = tasks.getByRole("button", { name: /^Remove access from /u });
        await open.click();
        await expect(step).toContainText(
          "Bots with their switch off ask in each run, except in 2 tasks you allowed. Turn a bot on for all its tasks, or close this to review or remove the exceptions under “Tasks allowed without asking”.",
        );
        await expect(step).not.toContainText(every);
        await expect(step.getByText("Asks, except in 2 tasks", { exact: true })).toBeVisible();
        // Another bot on for all its tasks changes nothing for those with their switch off.
        await step.getByRole("switch", { name: "Pip" }).click();
        await expect(step).toContainText("except in 2 tasks you allowed.");
        await step.getByRole("heading").scrollIntoViewIfNeeded();
        await picture(page, name("setup-exceptions"));
        // The section it names is on the page under the card, and each Remove there counts here.
        await page.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
        await remove.first().click();
        await expect(remove).toHaveCount(1);
        await open.click();
        await expect(step).toContainText("except in 1 task you allowed.");
        await page.keyboard.press("Escape");
        await remove.click();
        await expect(tasks).toHaveCount(0);
        await open.click();
        await expect(step).toContainText(every);
        await expect(step).not.toContainText("except in");
      });
    });
  }
}

test.describe("#4657: View only and the keyboard", () => {
  test.use({ ...contextFor(SIZES[0]!), reducedMotion: "reduce" });

  test("#4657: the arrows choose, and to View and control the switch goes off and its row says why", async ({
    page,
  }) => {
    const section = await computerUse(page, "dark");
    const row = section.getByRole("group", { name: "Bots on this Mac" });
    const otto = row.getByRole("radiogroup", { name: "What Otto may do on this Mac" });
    const toggle = row.getByRole("switch", { name: "Otto" });
    await otto.getByRole("radio", { name: "View and control" }).focus();
    await page.keyboard.press("ArrowRight");
    const only = otto.getByRole("radio", { name: "View only" });
    await expect(only).toBeChecked();
    await expect(only).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(otto.getByRole("radio", { name: "View and control" })).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(row.getByText("Asks again before it controls this Mac.")).toHaveCount(1);
  });

  test("#4657: a refused choice says so in the row and keeps the keyboard on it", async ({
    page,
  }) => {
    const section = await computerUse(page, "dark");
    await page.evaluate(() => void Object.assign(window, { refuses: true }));
    const row = section.getByRole("group", { name: "Bots on this Mac" });
    const otto = row.getByRole("radiogroup", { name: "What Otto may do on this Mac" });
    const only = otto.getByRole("radio", { name: "View only" });
    await only.focus();
    await page.keyboard.press("Space");
    await expect(row.getByText("Couldn’t change Mac access.")).toHaveCount(1);
    await expect(only).toBeFocused();
    await expect(otto.getByRole("radio", { name: "View and control" })).toBeChecked();
  });
});

for (const size of [SIZES[0]!, SIZES.find((each) => each.phone)!])
  test.describe(`#4657: Watch, ${size.name}`, () => {
    test.use({ ...contextFor(size), reducedMotion: "reduce" });

    test("#4657: Watch closes Settings and opens that bot's chat with its Computer tab, on the keyboard", async ({
      page,
    }) => {
      const section = await computerUse(page, "dark");
      await session(page);
      const title = await section
        .getByTestId("computer-use-running")
        .locator(".sp-line")
        .textContent();
      await section.getByRole("button", { name: "Watch" }).focus();
      await holdFrames(page);
      await page.keyboard.press("Enter");
      await releaseFrames(page);
      await expect(settingsPage(page)).toHaveCount(0);
      const tab = page.getByRole("tab", { name: "Computer" });
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(tab).toBeFocused();
      await expect(tab).toBeInViewport();
      // The list of chats is beside it on the desktop alone.
      if (!size.phone)
        await expect(page.locator('[data-testid="task"][aria-current="true"]')).toContainText(
          title!,
        );
    });

    test("#531: after Watch opens Computer, Tab into its panel keeps focus there through the next frame", async ({
      page,
    }) => {
      const section = await computerUse(page, "dark");
      await session(page);
      await section.getByRole("button", { name: "Watch" }).focus();
      await holdFrames(page);
      await page.keyboard.press("Enter");
      const tab = page.getByRole("tab", { name: "Computer" });
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await tab.focus();
      await page.keyboard.press("Tab");
      const panel = page.getByRole("tabpanel", { name: "Computer" });
      await expect(panel).toBeFocused();
      await releaseFrames(page);
      await expect(panel).toBeFocused();
    });
  });

test.describe("#4657: the session that runs and the keyboard", () => {
  test.use({ ...contextFor(SIZES[0]!), reducedMotion: "reduce" });

  for (const how of ["Stop", "the bot itself"])
    test(`#4657: when ${how} ends the session, the keyboard stays in the group`, async ({
      page,
    }) => {
      const section = await computerUse(page, "dark");
      await session(page);
      const row = section.getByTestId("computer-use-running");
      await row.getByRole("button", { name: "Stop" }).focus();
      if (how === "Stop") await page.keyboard.press("Enter");
      else await session(page, false);
      await expect(row).toHaveCount(0);
      await expect(section.getByRole("heading", { name: "During a session" })).toBeFocused();
    });

  test("#4657: a session that ends leaves the keyboard where it is, off the row", async ({
    page,
  }) => {
    const section = await computerUse(page, "dark");
    await session(page);
    const otto = section.getByRole("switch", { name: "Otto" });
    await otto.focus();
    await session(page, false);
    await expect(section.getByTestId("computer-use-running")).toHaveCount(0);
    await expect(otto).toBeFocused();
  });
});

test.describe("#4657: the setup card and the keyboard", () => {
  test.use({ ...contextFor(SIZES[0]!), reducedMotion: "reduce" });

  test("#4657: as a permission's button goes, the keyboard moves to its step's heading", async ({
    page,
  }) => {
    const card = await setUp(page, "dark");
    const open = card.getByRole("button", { name: "Open System Settings for Accessibility" });
    await open.focus();
    await give(page);
    await expect(open).toHaveCount(0);
    const step = card.getByRole("heading", { name: "Give two macOS permissions" });
    await expect(step).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(card.getByRole("button", { name: "Try it" })).toBeFocused();
  });

  test("#4657: as the last bot is deleted, the page stays in the menu and says so, and in the setup card the keyboard moves to the step left", async ({
    page,
  }) => {
    const card = await setUp(page, "dark");
    await card.getByRole("switch", { name: "Pip" }).focus();
    await noBots(page);
    await expect(card.getByText("Make a bot first, then try it here.")).toBeVisible();
    await expect(card.getByRole("switch")).toHaveCount(0);
    await expect(card.getByRole("heading", { name: "Try it" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    const section = page.getByTestId("computer-use");
    await expect(section.getByText("No bots yet.", { exact: true })).toBeVisible();
    await expect(settingsPage(page).getByRole("button", { name: "Computer use" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("#4657: closed once both permissions are on, the setup card leaves the keyboard on How it works", async ({
    page,
  }) => {
    const card = await setUp(page, "dark");
    await give(page);
    await expect(card.getByRole("button", { name: "Try it" })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    const section = page.getByTestId("computer-use");
    await expect(section.getByRole("heading", { name: "Let bots use this Mac" })).toBeVisible();
    await expect(section.getByRole("button", { name: "How it works" })).toBeFocused();
  });
});

test.describe("#6669: setup for a task that waits for this Mac", () => {
  test.use({ ...contextFor(SIZES[0]!), reducedMotion: "reduce" });

  test("#6669: the setup card leads back to the task that waited once it no longer does, and puts no words there", async ({
    page,
  }) => {
    /** Another of Otto's chats than the one open under Settings waits for macOS, or no longer does. */
    const waits = (on: boolean) =>
      page.evaluate(
        ({ task, on }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          const other = clawtrateFixture
            .getState()
            .tasksByBot.otto!.find((each) => each.key !== task)!;
          clawtrateFixture.setState((state) => ({
            ...state,
            tasksByBot: {
              ...state.tasksByBot,
              otto: state.tasksByBot.otto!.map(({ asking: _, ...each }) =>
                on && each.key === other.key
                  ? {
                      ...each,
                      asking: {
                        requestId: "mac",
                        kind: "approval" as const,
                        prompt: "Allow Screen Recording for Clawtrate",
                        createdAt: Date.now(),
                        action: { kind: "access" as const, computer: "recording" as const },
                      },
                    }
                  : each,
              ),
            },
          }));
          return other.title;
        },
        { task: TASK, on },
      );
    const card = await setUp(page, "dark");
    await expect(card.getByRole("button", { name: "Try it" })).toBeVisible();
    const title = await waits(true);
    await expect(card.getByRole("heading", { name: "Go back to the task" })).toBeVisible();
    await give(page);
    await waits(false);
    await expect(card.getByText(`Otto asked to use this Mac in “${title}”.`)).toBeVisible();
    await expect(card.getByRole("button", { name: "Try it" })).toHaveCount(0);
    await card.getByRole("button", { name: "Open task" }).click();
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(page.locator('[data-testid="task"][aria-current="true"]')).toContainText(title);
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("");
    expect(await sends(page)).toEqual([]);
  });
});

test.describe("#4657: Try it and a draft", () => {
  test.use({ ...contextFor(SIZES[0]!), reducedMotion: "reduce" });

  const composer = (page: Page) => page.getByTestId("composer");
  /** What Otto's chat holds as Settings opens over it, and how it looks once Try it is pressed. */
  const held: Record<
    string,
    {
      query?: string;
      hold(page: Page): Promise<void>;
      still(page: Page): Promise<void>;
      words?: string;
    }
  > = {
    "its words": {
      hold: (page) => field(page).fill("My own words"),
      still: async () => {},
      words: "My own words",
    },
    "a file": {
      hold: async (page) => {
        await page.locator('.composer input[type="file"]').setInputFiles({
          name: "timing.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Animation"),
        });
        await expect(page.locator(".attachments")).toContainText("timing.txt");
      },
      still: (page) => expect(page.locator(".attachments")).toContainText("timing.txt"),
    },
    "a skill's chip": {
      hold: async (page) => {
        await page.evaluate(() => {
          const { clawtrateFixture: fixture } = window as unknown as {
            clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
          };
          const invoke = fixture.invoke.bind(fixture);
          const row = {
            kind: "skill",
            name: "plan",
            description: "Plan the work first",
            insert: "/plan",
            source: "agent",
          };
          fixture.invoke = async (command) =>
            command.type === "readComposerMenu" ? [row] : invoke(command);
        });
        await field(page).click();
        await page.keyboard.type("/");
        await page.getByRole("option", { name: /plan/u }).click();
        await expect(page.getByTestId("token-chip")).toHaveCount(1);
      },
      still: (page) => expect(page.getByTestId("token-chip")).toHaveCount(1),
    },
    "a quoted passage": {
      hold: async (page) => {
        await page.evaluate((task) => {
          const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
          fixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, replyQuotes: true },
            transcripts: {
              ...state.transcripts,
              [task]: {
                ...state.transcripts[task]!,
                runs: [],
                items: [
                  {
                    id: "first",
                    messageId: "first",
                    role: "assistant",
                    timestamp: Date.now(),
                    model: null,
                    blocks: [{ kind: "text", text: "The disk is full.", messageId: "first" }],
                  },
                ],
              },
            },
          }));
        }, TASK);
        await page.locator('[data-message="first"] .md').evaluate((reply) => {
          const range = document.createRange();
          range.selectNodeContents(reply.querySelector("p")!);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        });
        await page.getByRole("button", { name: "Quote", exact: true }).click();
        await page.getByPlaceholder("Add an optional comment…").press("Enter");
        await expect(page.locator(".composer .quoted-passage")).toHaveCount(1);
      },
      still: (page) => expect(page.locator(".composer .quoted-passage")).toHaveCount(1),
    },
    "a linked task": {
      // Kept with the draft before the page opens, as "@" leaves one.
      hold: (page) => expect(composer(page).getByTestId("thread-chip")).toHaveCount(1),
      still: (page) => expect(composer(page).getByTestId("thread-chip")).toHaveCount(1),
    },
    "Dictate listening": {
      query: "&speech=words&speechstep=1",
      hold: async (page) => {
        await composer(page).getByRole("button", { name: "Dictate", exact: true }).click();
        await expect(composer(page).getByRole("group", { name: "Dictation" })).toBeVisible();
      },
      still: async (page) => {
        const bar = composer(page).getByRole("group", { name: "Dictation" });
        await expect(bar).toBeVisible();
        await bar.getByRole("button", { name: "Discard", exact: true }).click();
        await expect(bar).toHaveCount(0);
      },
    },
  };

  for (const [what, { query = "", hold, still, words = "" }] of Object.entries(held))
    test(`#4657: Try it adds nothing to a chat that holds ${what}, says so, and sends nothing`, async ({
      page,
    }) => {
      if (what === "a linked task") {
        await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on`);
        await page.evaluate((task) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          const { connection, tasksByBot } = clawtrateFixture.getState();
          const other = tasksByBot.otto!.find((each) => each.key !== task)!.key;
          const draft = `engine:${connection.gatewayId}|${task}`;
          localStorage.setItem(`clawtrate.draft-tasks.${draft}`, JSON.stringify([other]));
        }, TASK);
      }
      const card = await setUp(page, "dark", query, () => hold(page));
      await give(page);
      await card.getByRole("button", { name: "Try it" }).click();
      await expect(settingsPage(page)).toHaveCount(0);
      await settle(page);
      await expect(composer(page).getByTestId("left-out")).toContainText(
        "Your draft is still here. The example wasn't added to it.",
      );
      await still(page);
      await expect(field(page)).toHaveValue(words);
      expect(await sends(page)).toEqual([]);
    });
});
