// The Computer tab on the engine, against approved baselines, dark, at 1440 and at phone width. It is
// there only while it tells something: a screen, or another computer the bot works on. Its first
// row names that computer and says whether it's connected, from what the engine recorded: one that
// is connected, one that isn't, with when it was last seen, and one two have connected as. The
// machines are made up, as the engine's client folds them (packages/engine-client/src/fold/shell.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, WorkMachine } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const OPEN = `scene=main&${OTTO_DISK}&access=admin&panel=open`;

const MACHINES: WorkMachine[] = [
  { id: "m-air", name: "MacBook Air", connected: true, lastSeenAt: NOW.getTime() },
  { id: "m-spare", name: "Spare laptop", connected: false, lastSeenAt: NOW.getTime() - 9 * 60_000 },
];

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

/** The engine as a connection that manages it has it: its machines, and Otto on `worksOn`. */
const onEngine = (page: Page, worksOn?: string) =>
  page.evaluate(
    ({ machines, worksOn }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        workMachines: machines,
        bots: state.bots.map((bot) => (bot.id === "otto" && worksOn ? { ...bot, worksOn } : bot)),
      }));
    },
    { machines: MACHINES, worksOn },
  );

async function computerTab(page: Page) {
  await page.getByRole("tab", { name: "Computer" }).click();
  const row = page.getByTestId("computer-place");
  await expect(row).toBeVisible();
  return row;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The Computer tab's first row, on the engine, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-148 #4316: a bot on this Mac has no Computer tab without a screen; with one, the tab starts with a row that names this Mac", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      const tabs = page.getByRole("tablist", { name: "Work" }).getByRole("tab");
      await expect(tabs).toHaveText(["Library", "Details"]);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
          bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, canUseMac: true } : bot)),
        }));
      });
      await expect(tabs).toHaveText(["Library", "Details", "Computer"]);
      const row = await computerTab(page);
      await expect(row).toHaveText("This MacConnected");
      await expect(row.locator(".settings-card-dot")).toHaveAttribute("data-tone", "ok");
    });

    test("F-148 #4316: a bot on another computer that is connected has a Computer tab whose row names that computer", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      await onEngine(page, "m-air");
      const row = await computerTab(page);
      await expect(row).toHaveText("MacBook AirConnected");
      await picture(page, `computer-place-connected-dark-${size.name}.png`);
    });

    test("F-148 #4316: a bot on another computer that isn't connected has a Computer tab whose row says so, with when it was last seen", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      await onEngine(page, "m-spare");
      const row = await computerTab(page);
      await expect(row.locator(".settings-card-title")).toHaveText("Spare laptop");
      await expect(row.locator("small")).toHaveText("Last seen 5:31 PM");
      await expect(row.locator(".settings-card-state")).toHaveText("Not connected");
      await expect(row.locator(".settings-card-dot")).toHaveAttribute("data-tone", "danger");
      await picture(page, `computer-place-away-dark-${size.name}.png`);
    });

    test("#2531: a bot on a computer two have connected as has a Computer tab whose row says so", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      await onEngine(page, "m-air");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          workMachines: state.workMachines!.map((each) => ({ ...each, twoConnected: true })),
        }));
      });
      const row = await computerTab(page);
      await expect(row).toHaveText("MacBook AirTwo computers have connected as MacBook AirWaiting");
      await expect(row.locator(".settings-card-dot")).toHaveAttribute("data-tone", "danger");
      await picture(page, `computer-place-two-dark-${size.name}.png`);
    });
  });
}
