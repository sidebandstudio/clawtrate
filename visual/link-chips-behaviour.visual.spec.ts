// What a message on the engine links is exactly what its text shows: a send while the connection is
// away, when the chips' links can't be built, sends nothing and keeps the chips; once connected the
// message links each chip, shows each as a link, and only then clears it. The fixture's connection
// is made the engine's as its client folds it (packages/engine-client/src/fold/connection.ts).
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { expect, openFixture, OTTO_DISK } from "./fixture.ts";

const TASK = "agent:otto:disk-space";
const OPEN = `scene=main&${OTTO_DISK}&access=admin`;

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  getState(): ClawtrateState;
  sent: BridgeCommand[];
};

/** The messages the composer sent, and the engine's id. */
const sends = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    return {
      gateway: clawtrateFixture.getState().connection.gatewayId,
      sent: clawtrateFixture.sent.filter(
        (command): command is Extract<BridgeCommand, { type: "sendMessage" }> =>
          command.type === "sendMessage",
      ),
    };
  });

/** The engine's connection, `status` as given. */
const engineAt = (page: Page, status: "connected" | "reconnecting") =>
  page.evaluate((status) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac", status },
    }));
  }, status);

test("a send while the engine is away links nothing it doesn't show, and keeps its chip", async ({
  page,
}) => {
  await openFixture(page, OPEN);
  // Another of the bot's tasks, kept as a chip in the draft, as "@" leaves one.
  const other = await page.evaluate((task) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    const state = clawtrateFixture.getState();
    const key = state.tasksByBot.otto!.find((each) => each.key !== task)!.key;
    const draft = `${state.connection.gatewayUrl ?? ""}|${task}`;
    localStorage.setItem(`clawtrate.draft-tasks.${draft}`, JSON.stringify([key]));
    return key;
  }, TASK);
  await openFixture(page, OPEN);
  await engineAt(page, "reconnecting");
  const field = page.getByTestId("composer-input");
  const chip = page.locator(".composer").getByTestId("thread-chip");
  await expect(chip).toHaveCount(1);
  await field.fill("Compare it with this one");
  await field.press("Enter");
  await expect(page.getByRole("group", { name: "Notifications" })).toContainText(
    "Its tasks couldn't be read. Send it again.",
  );
  await expect(chip).toHaveCount(1);
  await expect(field).toHaveValue("Compare it with this one");
  expect((await sends(page)).sent).toEqual([]);

  await engineAt(page, "connected");
  await field.press("Enter");
  await expect(chip).toHaveCount(0);
  const {
    sent: [sent],
    gateway,
  } = await sends(page);
  expect(sent!.linkKeys).toEqual([other]);
  expect(sent!.text).toContain(`clawtrate://thread/${gateway}/${other})`);
});
