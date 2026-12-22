// F-522: a full pairing the gateway granted less asks for nothing more (docs/design/setup-effortless.md
// §2, §8).
import { test } from "@playwright/test";
import { COMPUTER } from "./computer-helpers.ts";
import { expect, openFixture, OTTO_DISK, settingsPage } from "./fixture.ts";

test("F-522: a full pairing granted read, write, approvals and questions is offered admin and device access nowhere", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=access-narrowed&${OTTO_DISK}&access=write&panel=open&tab=settings`,
    "dark",
  );
  // A bot's settings ask for nothing (the engine gives a device its access when it is let in).
  await expect(
    page.getByTestId("bot-settings").getByRole("button", { name: /Request/ }),
  ).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  // Nor does Accounts.
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(settings.getByRole("button", { name: /Request/ })).toHaveCount(0);
});

// Each place a read-only connection is offered "Request access", opened as a full pairing (`full=1`).
const ASKS: Array<[string, string, string]> = [
  ["an approval card", "scene=approval-readonly", "approval-card"],
  ["a question card", "scene=question-readonly", "question-card"],
  [
    "the transcript's waiting note",
    `gateway=on&scene=read-wait&${OTTO_DISK}&panel=closed`,
    "read-only-wait",
  ],
  ["the Computer tab", `${COMPUTER}&computer=watching&access=read`, "computer-readonly"],
];
for (const [where, query, testId] of ASKS) {
  test(`F-522: a full pairing the gateway granted less is offered no request for more in ${where}`, async ({
    page,
  }) => {
    await openFixture(page, `${query}&full=1`, "light");
    await expect(page.getByTestId(testId)).toBeVisible();
    await expect(page.getByRole("button", { name: "Request access" })).toHaveCount(0);
  });
}
