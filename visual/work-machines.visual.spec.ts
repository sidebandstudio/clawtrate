// Settings › Computers on this Mac's engine with two computers that run its bots: the list, each
// with its bots and its state; Add a computer with a work code made; a computer's page, connected
// and away; and Remove, whose bots need a subscription chosen here, then the line once it is gone;
// and the list, the page and Remove where two computers have connected as each, and that page in the
// Windows app.
// And the same on an engine that runs no bots on another computer: it offers none, and a computer
// that joined stays listed and can be removed.
// The engine's shell and answers are the test's; every name, address and code is made up.
import { test, type Page } from "@playwright/test";
import type {
  Bot,
  BridgeCommand,
  ClawtrateState,
  LocalWorkRequest,
  LocalWorkResult,
  WorkMachine,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  type Theme,
} from "./fixture.ts";

type Host = {
  clawtrateFixture: {
    localWork?(request: LocalWorkRequest): Promise<LocalWorkResult>;
    invoke(command: BridgeCommand): Promise<unknown>;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
  };
  workCalls: BridgeCommand[];
};

/** MacBook Pro, connected, and MacBook Air, away for 71 minutes. */
const MACHINES: WorkMachine[] = [
  {
    id: "machine-pro",
    name: "MacBook Pro",
    lastSeenAt: NOW.getTime(),
    connected: true,
  },
  {
    id: "machine-air",
    name: "MacBook Air",
    lastSeenAt: NOW.getTime() - 71 * 60_000,
    connected: false,
  },
];

/** The first of them as a PC, for the Windows app. */
const PCS = MACHINES.map((each, index) => (index === 0 ? { ...each, name: "Office PC" } : each));

/** How each bot works, and how many of its routines are on, as the engine's shell says them. */
const HAS: Record<string, Pick<Bot, "permissions" | "routinesOn">> = {
  pip: { permissions: "ask", routinesOn: 2 },
  marlow: { permissions: "full" },
  "clawtrate-main-bot": { permissions: "full", routinesOn: 1 },
  otto: { permissions: "ask" },
};

/** The machine each bot works on. */
const WORKS_ON: Record<string, string> = {
  pip: "machine-pro",
  marlow: "machine-pro",
  "clawtrate-main-bot": "machine-air",
  otto: "machine-air",
};

const CODE = {
  kind: "made",
  code: "PICTURESONLYABCDEFGH",
  expiresAt: NOW.getTime() + 5 * 60_000,
  host: "mac-mini.example.invalid",
  key: "PicturesOnlyPicturesOnlyPicturesOnlyPicturE",
  engineId: "12345678-1234-4567-8901-123456789abc",
};

/**
 * This Mac's engine with the computers above in its shell, each bot working on its own, and the
 * commands answered here; Settings opens on Computers. Without `owner`, the
 * engine is another computer's, which the app joined with a code. `pc`: the Windows app, on its PC.
 */
async function open(
  page: Page,
  theme: Theme,
  code: object = CODE,
  owner = true,
  pc = false,
  joined = false,
) {
  const host = pc ? "&host=windows" : "";
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin${host}`,
    theme,
  );
  await page.evaluate(
    ({ machines, code, on, has, owner, pc, joined }) => {
      const host = window as unknown as Host;
      const fixture = host.clawtrateFixture;
      host.workCalls = [];
      if (joined) {
        const home = { id: "studio", name: "Studio" };
        let left = false;
        fixture.localWork = async (request) => {
          if (
            request.kind === "leave" &&
            request.home.id === home.id &&
            request.home.name === home.name
          )
            left = true;
          return left ? null : home;
        };
      }
      const { invoke } = fixture;
      fixture.invoke = async (command) => {
        // One its SSH settings name, so Add computer goes to that name first (#5715).
        if (command.type === "machinesFound")
          return [{ name: "attic", names: ["attic"], from: ["ssh"], windows: false, online: null }];
        if (command.type === "workCode") return code;
        if (command.type !== "workMachineRemove") return invoke(command);
        host.workCalls.push(command);
        // As the engine's next shell says it: the machine gone, its bots back here, none chosen.
        const { machineId } = command;
        fixture.setState((state) => ({
          ...state,
          workMachines: state.workMachines!.filter((each) => each.id !== machineId),
          bots: state.bots.map(({ worksOn, ...bot }) =>
            worksOn === machineId
              ? { ...bot, needsSubscription: true as const }
              : { ...bot, ...(worksOn && { worksOn }) },
          ),
        }));
        return { kind: "removed" };
      };
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: !owner ? "Mac mini" : pc ? "this PC" : "this Mac",
          scopes: owner
            ? [...state.connection.scopes, "owner"]
            : state.connection.scopes.filter((scope) => scope !== "owner"),
        },
        workMachines: machines,
        bots: state.bots.map((bot) =>
          on[bot.id] ? { ...bot, ...has[bot.id], worksOn: on[bot.id]! } : bot,
        ),
      }));
    },
    { machines: pc ? PCS : MACHINES, code, on: WORKS_ON, has: HAS, owner, pc, joined },
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await expect(settings.getByRole("heading", { name: "Computers" })).toBeVisible();
  return settings;
}

/** The engine's next shell: two computers have connected as each of these, connected now or not. */
const twoConnected = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Host).clawtrateFixture.setState((state) => ({
      ...state,
      workMachines: state.workMachines!.map((each) => ({ ...each, twoConnected: true as const })),
    })),
  );

/** The engine's next shell: each of these bots has a run in progress on that computer, and no other has. */
const runsOn = (page: Page, on: Record<string, string>) =>
  page.evaluate(
    (on) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: Object.fromEntries(
          Object.entries(state.tasksByBot).map(([botId, tasks]) => [
            botId,
            tasks.map(({ runningOn: _was, ...task }, index) =>
              index === 0 && on[botId]
                ? { ...task, status: "running" as const, runningOn: on[botId] }
                : { ...task, status: "idle" as const },
            ),
          ]),
        ),
      })),
    on,
  );

const workRow = (settings: ReturnType<Page["getByRole"]>, name: string) =>
  settings.locator('[data-machine="work"]').filter({ hasText: name });

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `work-machines-${scene}-${theme}-${size.name}.png`;

    test.describe(`Settings › Computers, the computers that run your bots, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      if (theme === "dark")
        test("#8679: on the Mac that joined, Leave names the computer and Stop ends its access", async ({
          page,
        }) => {
          const settings = await open(page, theme, CODE, true, false, true);
          const leave = settings.getByRole("button", { name: "Leave", exact: true });
          await expect(leave).toBeVisible();
          await picture(page, name("joined"));
          await leave.click();
          const question = page.getByRole("alertdialog", {
            name: "Stop letting bots from Studio work on this Mac?",
          });
          await expect(question).toBeVisible();
          await picture(page, name("leave"));
          await question.getByRole("button", { name: "Cancel" }).click();
          await expect(leave).toBeFocused();
          await leave.click();
          await question.getByRole("button", { name: "Stop", exact: true }).click();
          await expect(leave).toHaveCount(0);
          await expect(question).toHaveCount(0);
          await expect(
            settings.getByRole("heading", { name: "Computers", exact: true }),
          ).toBeFocused();
          expect(await page.evaluate(() => (window as unknown as Host).workCalls)).toEqual([]);
        });

      test("F-710 the list: where your bots live, then each computer that runs them, with its bots and its state", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await expect(settings.locator('[data-machine="here"]')).toContainText(
          "This MacYour botsThis device",
        );
        const rows = settings.locator('[data-machine="work"]');
        await expect(rows).toHaveCount(2);
        await expect(rows.first()).toContainText("MacBook ProMarlow and Pip work here");
        await expect(rows.first()).toContainText("Connected");
        await expect(rows.last()).toContainText("MacBook AirJuniper and Otto work here");
        await expect(rows.last()).toContainText("Last seen today 4:29 PM");
        // Apart from the phones and apps that share the bots.
        await expect(settings.getByTestId("settings-your-phone")).toBeVisible();
        await picture(page, name("list"));
      });

      test("F-710 Add a computer: copy a work invitation, good once, without a command", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        const add = settings.getByTestId("add-computer");
        await expect(add).toContainText("Run your bots on another computer");
        await expect(add.getByRole("button", { name: /^Set up over SSH/ })).toBeVisible();
        await add.getByRole("button", { name: "Make a code" }).click();
        await expect(add.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(add).toContainText("Good once, until 5:45 PM.");
        await expect(add).toContainText(
          "Whoever controls this Mac can then do anything on the other computer that you can.",
        );
        await expect(add).toContainText("Setup code field");
        await expect(add).not.toContainText(CODE.code);
        await expect(add.locator("code")).toHaveCount(0);
        await picture(page, name("add"));
        await page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: async (value: string) => {
                (window as unknown as { copiedWork: string }).copiedWork = value;
              },
            },
          });
        });
        await add.getByRole("button", { name: "Copy code" }).click();
        expect(
          await page.evaluate(() => (window as unknown as { copiedWork: string }).copiedWork),
        ).toBe(
          ["Clawtrate-work-1", CODE.host, CODE.engineId, "key", CODE.key, CODE.code].join("|"),
        );
      });

      test("F-272 a computer's page, connected: the bots that work there, and Remove", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await workRow(settings, "MacBook Pro").locator(".mh-open").click();
        const shown = settings.getByTestId("work-machine-page");
        await expect(shown).toContainText("Connected");
        await expect(shown.getByRole("heading", { name: "Bots that work here" })).toBeVisible();
        const bots = shown.getByTestId("work-machine-bots").getByRole("button");
        await expect(bots).toHaveText([
          "MarlowWorks without asking",
          "PipAsks before changes · 2 routines on",
        ]);
        await expect(
          shown.getByRole("button", { name: "Remove MacBook Pro from this Mac…" }),
        ).toBeVisible();
        await picture(page, name("page"));
      });

      test("#2531: a bot's name on its computer's page leaves Settings for that bot's own", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await workRow(settings, "MacBook Pro").locator(".mh-open").click();
        await settings
          .getByTestId("work-machine-bots")
          .getByRole("button", { name: /^Pip/ })
          .click();
        await expect(settings).toHaveCount(0);
        await expect(page.getByTestId("bot-settings")).toContainText("Pip");
      });

      test("F-710 a computer that is away: not connected, and when This Mac last heard from it", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await workRow(settings, "MacBook Air").locator(".mh-open").click();
        const shown = settings.getByTestId("work-machine-page");
        await expect(shown).toContainText("Not connected");
        await expect(shown).toContainText("Last seen today 4:29 PM");
        await picture(page, name("away"));
      });

      test("F-710 Remove while it is away: the bots that need a subscription here, then gone at once", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await workRow(settings, "MacBook Air").locator(".mh-open").click();
        await settings.getByRole("button", { name: "Remove MacBook Air from this Mac…" }).click();
        const sheet = page.getByTestId("work-machine-remove");
        await expect(
          sheet.getByRole("heading", { name: "Remove MacBook Air from this Mac?" }),
        ).toBeVisible();
        await expect(sheet).toContainText(
          "Juniper and Otto need a subscription on this Mac before they can work there. Their working folders stay on MacBook Air.",
        );
        const bots = sheet.getByTestId("work-remove-bots");
        await expect(bots).toContainText("JuniperNo subscription chosen");
        await expect(bots).toContainText("OttoNo subscription chosen");
        await picture(page, name("remove"));
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet).toHaveCount(0);
        expect(await page.evaluate(() => (window as unknown as Host).workCalls)).toEqual([
          { type: "workMachineRemove", machineId: "machine-air" },
        ]);
        await expect(settings.getByTestId("machine-removed")).toContainText(
          "Removed MacBook Air from this Mac.",
        );
        await expect(settings.locator('[data-machine="work"]')).toHaveCount(1);
        await picture(page, name("removed"));
      });

      test("#6469: Remove while a bot's run is in progress there: the run comes first, and Cancel leaves it be", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await runsOn(page, { marlow: "machine-air", pip: "machine-pro" });
        await workRow(settings, "MacBook Pro").locator(".mh-open").click();
        await settings.getByRole("button", { name: "Remove MacBook Pro from this Mac…" }).click();
        const sheet = page.getByTestId("work-machine-remove");
        // Marlow works there from its next task: the run it has now is on the other computer.
        await expect(sheet.getByRole("paragraph")).toHaveText([
          "Pip has a run in progress on MacBook Pro. Removing that computer can interrupt it.",
          "Marlow and Pip need a subscription on this Mac before they can work there. Their working folders stay on MacBook Pro.",
        ]);
        await expect(sheet).toHaveAccessibleDescription(/^Pip has a run in progress .* Marlow and/);
        await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("remove-running"));

        // The run ends while the question is open, and another begins.
        await runsOn(page, {});
        await expect(sheet.getByRole("paragraph")).toHaveCount(1);
        await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
        await runsOn(page, { pip: "machine-pro" });
        await expect(sheet.getByRole("alert")).toHaveText(/^Pip has a run in progress/);
        await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();

        await page.keyboard.press("Enter");
        await expect(sheet).toHaveCount(0);
        expect(await page.evaluate(() => (window as unknown as Host).workCalls)).toEqual([]);
        await expect(settings.getByTestId("work-machine-page")).toBeVisible();
      });

      test("#2531: two computers have connected as one: its row, its page and Remove's question say so, connected or not", async ({
        page,
      }) => {
        const settings = await open(page, theme);
        await twoConnected(page);
        const rows = settings.locator('[data-machine="work"]');
        const shown = settings.getByTestId("work-machine-page");
        for (const [index, computer] of ["MacBook Pro", "MacBook Air"].entries()) {
          const state = rows.nth(index).locator(".mh-sub-word");
          await expect(state).toHaveText(
            new RegExp(`Two computers have connected as ${computer}\\.$`),
          );
          // The whole sentence is seen: it ends before the row's chevron.
          const said = (await state.boundingBox())!;
          const chevron = (await rows.nth(index).locator(".mh-chev").boundingBox())!;
          expect(said.x + said.width).toBeLessThanOrEqual(chevron.x);
          await expect(state.locator(".settings-card-dot")).not.toHaveAttribute("data-tone");
          await expect(rows.nth(index)).not.toContainText(/^Connected|Last seen/);
        }
        await picture(page, name("two-list"));

        await workRow(settings, "MacBook Pro").first().locator(".mh-open").click();
        await expect(shown.locator(".settings-card-row").first()).toHaveText(
          "Two computers have connected as MacBook Pro.That can happen after a Mac is copied to a new one. Remove MacBook Pro here, then connect the one you want to keep.",
        );
        await picture(page, name("two-page"));

        await settings.getByRole("button", { name: "Remove MacBook Pro from this Mac…" }).click();
        await expect(page.getByTestId("work-machine-remove").getByRole("paragraph")).toHaveText(
          "Marlow and Pip need a subscription on this Mac before they can work there. Their working folders stay on both computers, and each may hold work the other doesn't. Check both before you erase one.",
        );
        await picture(page, name("two-remove"));
      });
    });
  }
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`#5661: two computers have connected as one, in the Windows app, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5661: its page says that can happen after a PC is copied to a new one", async ({
      page,
    }) => {
      const settings = await open(page, "dark", CODE, true, true);
      await twoConnected(page);
      await workRow(settings, "Office PC").locator(".mh-open").click();
      await expect(
        settings.getByTestId("work-machine-page").locator(".settings-card-row").first(),
      ).toHaveText(
        "Two computers have connected as Office PC.That can happen after a PC is copied to a new one. Remove Office PC here, then connect the one you want to keep.",
      );
      await picture(page, `work-machines-two-page-windows-dark-${size.name}.png`);
    });
  });

/** The engine's next shell: it says nothing of bots on another computer, and Pip and Marlow are back. */
const runsNoneElsewhere = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Host).clawtrateFixture.setState(({ botsElsewhere: _was, ...state }) => ({
      ...state,
      bots: state.bots.map(({ worksOn, ...bot }) =>
        worksOn === "machine-air" ? { ...bot, worksOn } : bot,
      ),
    })),
  );

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`#2535: an engine that runs no bots on another computer, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    const name = (scene: string) => `work-machines-off-${scene}-dark-${size.name}.png`;

    test("#2535: Add computer opens SSH and a setup code at once, with no code to run bots elsewhere", async ({
      page,
    }) => {
      const settings = await open(page, "dark");
      await runsNoneElsewhere(page);
      await settings.getByRole("button", { name: /^Add computer/ }).click();
      const add = page.getByTestId("add-machine");
      await expect(add.getByRole("button", { name: /^Have a setup code/ })).toBeVisible();
      await expect(page.getByText("Run your bots on another computer")).toHaveCount(0);
      await picture(page, name("add"));
      await add.getByRole("button", { name: "Close" }).click();
      await expect(settings.getByRole("button", { name: /^Add computer/ })).toBeFocused();
      // Nor does this Mac's page offer to bring bots over from one that joined.
      await settings.locator('[data-machine="here"] .mh-open').click();
      await expect(settings.getByTestId("machine-page")).toBeVisible();
      await expect(
        settings.getByRole("button", { name: /^Let a computer bring its bots/ }),
      ).toHaveCount(0);
    });

    test("#2535: a computer that joined stays listed with its own state, and can be removed", async ({
      page,
    }) => {
      const settings = await open(page, "dark");
      await runsNoneElsewhere(page);
      const pro = workRow(settings, "MacBook Pro");
      await expect(pro).toContainText("Connected");
      await expect(pro).not.toContainText("here");
      await expect(workRow(settings, "MacBook Air")).toContainText("Juniper and Otto work here");
      await picture(page, name("list"));
      await pro.locator(".mh-open").click();
      const shown = settings.getByTestId("work-machine-page");
      await expect(shown).toHaveText("ConnectedRemove MacBook Pro from this Mac…");
      await picture(page, name("page"));
      await shown.getByRole("button", { name: /^Remove MacBook Pro/ }).click();
      const sheet = page.getByTestId("work-machine-remove");
      await expect(sheet.getByRole("paragraph")).toHaveCount(0);
      await sheet.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(settings.getByTestId("machine-removed")).toContainText(
        "Removed MacBook Pro from this Mac.",
      );
      await expect(pro).toHaveCount(0);
    });
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`#4551: Add a computer while the engine's key is gone or can't be read, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    const add = async (page: Page, owner: boolean, why: "gone" | "unreadable" = "gone") => {
      const settings = await open(page, "dark", { kind: "no-key", why }, owner);
      await settings.getByRole("button", { name: /^Add computer/ }).click();
      const card = settings.getByTestId("work-code");
      await card.getByRole("button", { name: "Make a code" }).click();
      return card;
    };

    test("#4551: on this Mac's own engine it says so, with Make a new key", async ({ page }) => {
      const card = await add(page, true);
      await expect(card.getByRole("alert")).toContainText("This computer lost the key");
      await expect(card.getByRole("button", { name: "Make a new key" })).toBeVisible();
      await picture(page, `work-machines-no-key-dark-${size.name}.png`);
    });

    test("#5752: a key that can't be read has Try again as the main button, and Make a new key under it", async ({
      page,
    }) => {
      const card = await add(page, true, "unreadable");
      await expect(card.getByRole("button")).toHaveText(["Try again", "Make a new key"]);
      await picture(page, `work-machines-key-unreadable-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Try again" }).click();
      await expect(card.getByRole("alert")).toContainText("Tried again, with the same result.");
      await expect(card.getByRole("button", { name: "Try again" })).toBeFocused();
      await card.getByRole("button", { name: "Make a new key" }).click();
      await expect(page.getByTestId("new-key").getByRole("heading")).toHaveText("Make a new key?");
    });

    test("#4551: on another computer's engine it names that computer, and how a key is made there", async ({
      page,
    }) => {
      const card = await add(page, false);
      await expect(card.getByRole("alert")).toContainText(
        "Mac mini lost the key your devices check",
      );
      await expect(card.getByRole("alert")).toContainText("make a new key there");
      await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `work-machines-no-key-there-dark-${size.name}.png`);
    });
  });
