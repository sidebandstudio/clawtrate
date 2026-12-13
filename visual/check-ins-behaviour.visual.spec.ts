// A bot's check-ins in the Routines view, in the fixture (docs/design/automation.md section 13):
// the chosen bot's block above its routines and each group head's cadence in the list across
// bots. Saves are checked against the engine in packages/core/test/check-ins.test.ts.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import type { ClawtrateBridge } from "../packages/core/src/bridge.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

test.use(contextFor(WIDE, "light"));

const ROUTINES = "scene=main&routines=on&access=admin";
const routinesView = (page: Page) => page.getByTestId("routines-view");

async function openRoutines(page: Page, query: string) {
  await openFixture(page, query, "light");
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(routinesView(page).getByTestId("routine-row").first()).toBeVisible();
}

const group = (page: Page, name: string) =>
  routinesView(page)
    .locator(".r-group")
    .filter({ has: page.getByRole("heading", { name }) })
    .getByTestId("check-in-summary");

test("F-201: in the list across bots, each group head says the bot's check-ins", async ({
  page,
}) => {
  await openRoutines(page, `${ROUTINES}&checkins=daily`);
  await expect(group(page, "Juniper")).toHaveText("Checks in every 30 minutes");
  await expect(group(page, "Marlow")).toHaveText("Checks in daily");
  await expect(group(page, "Otto")).toHaveText("No check-ins");
  await expect(group(page, "Pip")).toHaveText("No check-ins");
  // A bot the client does not hold is named by id, and its check-ins are not claimed.
  await expect(
    routinesView(page)
      .locator(".r-group", { hasText: "ledger" })
      .locator('[data-testid="check-in-summary"]'),
  ).toHaveCount(0);
});

test("F-201: All bots reads a newly discovered bot's check-ins before showing its cadence", async ({
  page,
}) => {
  await openFixture(page, `${ROUTINES}&checkins=daily`, "light");
  type Fixture = {
    clawtrateFixture: ClawtrateBridge & {
      setState(change: (state: ClawtrateState) => ClawtrateState): void;
    };
  };
  const marlow = await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as Fixture;
    const bot = clawtrateFixture.getState().bots.find((bot) => bot.id === "marlow")!;
    clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.filter((each) => each.id !== bot.id),
    }));
    return bot;
  });
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(group(page, "Juniper")).toHaveText("Checks in every 30 minutes");

  const read = Promise.withResolvers<void>();
  await page.exposeFunction("waitForCheckInRead", () => read.promise);
  await page.evaluate((bot) => {
    const { clawtrateFixture, waitForCheckInRead } = window as unknown as Fixture & {
      waitForCheckInRead: () => Promise<void>;
    };
    const { send } = clawtrateFixture;
    clawtrateFixture.send = async (command) => {
      if (command.type === "refreshCheckIns") await waitForCheckInRead();
      return send(command);
    };
    clawtrateFixture.setState((state) => ({ ...state, bots: [...state.bots, bot] }));
  }, marlow);
  await expect(routinesView(page).getByRole("heading", { name: "Marlow" })).toBeVisible();
  await expect(group(page, "Marlow")).toHaveCount(0);
  read.resolve();
  await expect(group(page, "Marlow")).toHaveText("Checks in daily");
});

test("F-201: one bot's routines show its check-ins block first, and with admin Change opens the dialog from Routines", async ({
  page,
}) => {
  await openRoutines(page, `${ROUTINES}&checkins=daily`);
  await routinesView(page).getByRole("combobox", { name: "Bots" }).selectOption({
    label: "Marlow",
  });
  const section = routinesView(page).getByTestId("routines-check-ins");
  // The row above the routines, from the confirmed heartbeat job: how often, at its right.
  const block = section.getByTestId("check-in").filter({ hasText: "Marlow" });
  await expect(block.locator(".ci-state")).toHaveText("Daily");
  // Nothing here changes anything: the cadence is the gateway's job, shown read-only.
  await expect(section.locator("input, textarea, [role='switch']")).toHaveCount(0);
  await section.getByRole("button", { name: "Change Marlow's check-ins" }).click();
  const dialog = page.getByRole("dialog", { name: "Marlow's check-ins" });
  await expect(dialog.getByRole("radio", { name: /^Daily/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("F-201: below admin, one bot's check-ins in Routines are read-only, with no Change", async ({
  page,
}) => {
  await openRoutines(page, "scene=main&routines=on&checkins=daily");
  await routinesView(page).getByRole("combobox", { name: "Bots" }).selectOption({
    label: "Marlow",
  });
  const section = routinesView(page).getByTestId("routines-check-ins");
  const row = section.getByTestId("check-in").filter({ hasText: "Marlow" });
  await expect(row.locator(".ci-state")).toHaveText("Daily");
  await expect(section.getByRole("button", { name: "Change Marlow's check-ins" })).toHaveCount(0);
  // The row opens the same words, with nothing that writes and one button to close them.
  await expect(row.locator(".ci-chevron")).toHaveCount(1);
  await section.getByRole("button", { name: "Marlow's check-ins" }).click();
  const view = page.getByRole("dialog", { name: "Marlow's check-ins" });
  await expect(view.getByTestId("check-in-text")).toContainText("Once a day, Marlow");
  await expect(view.locator("input, textarea, select, [role='radio']")).toHaveCount(0);
  await expect(view.getByRole("button", { name: /^(Save|Cancel)$/ })).toHaveCount(0);
  await view.locator(".b-foot").getByRole("button", { name: "Close" }).click();
  await expect(view).toHaveCount(0);
});

test("F-201: on an OpenClaw that keeps check-ins as routines, no group head claims a bot's check-ins", async ({
  page,
}) => {
  await openRoutines(page, `${ROUTINES}&checkins=routines`);
  await expect(routinesView(page).getByRole("heading", { name: "Marlow" })).toBeVisible();
  await expect(routinesView(page).locator('[data-testid="check-in-summary"]')).toHaveCount(0);
});

test("F-201: in the list across bots, a group head claims no check-ins before they are read", async ({
  page,
}) => {
  await openRoutines(page, `${ROUTINES}&checkins=daily`);
  await expect(group(page, "Marlow")).toHaveText("Checks in daily");
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: Record<string, unknown>) => unknown) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      checkIns: { ...(state.checkIns as object), status: "loading" },
    }));
  });
  await expect(routinesView(page).locator('[data-testid="check-in-summary"]')).toHaveCount(0);
});
