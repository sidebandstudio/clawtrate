// The Computer tab on the engine, against approved baselines, dark, at 1440 and at phone width: its
// first row names the computer the bot works on and says whether it's connected, from what the
// engine recorded, with no screen to show. This Mac, another computer that is connected, and one
// that isn't, with when it was last seen. The machines are made up, as the engine's client folds
// them (packages/engine-client/src/fold/shell.ts).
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
const onEngine = (page: Page, worksOn?: string, machines: WorkMachine[] | null = MACHINES) =>
  page.evaluate(
    ({ machines, worksOn }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState(({ workMachines: _told, ...state }) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        ...(machines && { workMachines: machines }),
        bots: state.bots.map((bot) => (bot.id === "otto" && worksOn ? { ...bot, worksOn } : bot)),
      }));
    },
    { machines, worksOn },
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

    test("#4316: a bot on this Mac has a Computer tab that names it and says it's connected, with no screen to show", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      // A connection the engine names no machines to isn't told where bots work: no tab says so.
      await onEngine(page, undefined, null);
      await expect(page.getByRole("tab", { name: "Computer" })).toHaveCount(0);
      await onEngine(page);
      const row = await computerTab(page);
      await expect(row).toHaveText("This MacConnected");
      await expect(row.locator(".settings-card-dot")).toHaveAttribute("data-tone", "ok");
      await picture(page, `computer-place-here-dark-${size.name}.png`);
    });

    test("#4316: a bot on another computer that is connected has a row that names that computer", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      await onEngine(page, "m-air");
      const row = await computerTab(page);
      await expect(row).toHaveText("MacBook AirConnected");
      await picture(page, `computer-place-connected-dark-${size.name}.png`);
    });

    test("#4316: a bot on another computer that isn't connected has a row that says so, with when it was last seen", async ({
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
  });
}
