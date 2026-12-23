// Send email on an account's page in Settings › Connections (#4244): Off or Ask, never Allow, in
// the fixture's stand-in accounts (apps/desktop/src/fixture/connections.ts). What each choice says,
// where it can't be made and why, and the question before Save drafts takes sending with it. Wide
// and at phone width, dark and light. The choice on an engine is in
// e2e-engine/gmail-send-choice.spec.ts.

import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

type Fixture = {
  clawtrateFixture: {
    sent: BridgeCommand[];
    setState: (change: (state: ClawtrateState) => ClawtrateState) => void;
  };
};

/** The account's page on the bot's tab, in the scene's accounts. */
async function account(
  page: Page,
  scene: string,
  {
    choice = "on",
    bot = "Pip",
    address = "desk@example.com",
    theme = "dark" as "dark" | "light",
  } = {},
) {
  const send = choice === "none" ? "" : `&sendchoice=${choice}`;
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=${scene}${send}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await page.getByTestId("connections").getByRole("button").filter({ hasText: address }).click();
  const shown = page.getByTestId("connections-account");
  await shown.getByRole("tab", { name: bot }).click();
  return {
    shown,
    send: shown.getByRole("combobox", { name: "Send email", exact: true }),
    drafts: shown.getByRole("switch", { name: "Save drafts", exact: true }),
  };
}

/** What the app asked the engine to change, oldest first. */
const changes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent
      .filter(({ type }) => type.startsWith("setGoogle"))
      .map(({ stamp: _stamp, ...command }: BridgeCommand & { stamp?: unknown }) => command),
  );

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  for (const theme of ["dark", "light"] as const)
    test.describe(`Send email ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `connections-send-${state}-${theme}-${size.name}.png`;

      test("#4244: Send email starts Off, is Off or Ask alone, and says what each does", async ({
        page,
      }) => {
        const { shown, send, drafts } = await account(page, "on", { theme });
        await expect(send).toHaveValue("off");
        await expect(send.getByRole("option")).toHaveText(["Off", "Ask"]);
        await expect(send).toHaveAccessibleDescription("Requires your approval every time.");
        await expect(
          shown.getByText(
            "Only the person who connected this account can approve an email. Every send needs a separate review.",
          ),
        ).toBeVisible();
        await picture(page, name("off"));

        await send.selectOption("ask");
        await expect(send).toHaveValue("ask");
        await expect(send).toHaveAccessibleDescription("Requires your approval every time.");
        // Ask asks nothing, and leaves Save drafts as it was.
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await expect(drafts).toHaveAttribute("aria-checked", "false");
        await picture(page, name("ask"));
      });

      test("#4244: turning off Save drafts while Send email is Ask asks first", async ({
        page,
      }) => {
        const { drafts } = await account(page, "asking", { theme });
        await drafts.click();
        await expect(page.getByRole("alertdialog")).toHaveAccessibleName(
          "Turn off drafts and sending?",
        );
        await picture(page, name("drafts-off"));
      });

      test("#4244: an Ask from before the bot's setup changed shows Off and how to turn it on again", async ({
        page,
      }) => {
        const { shown, send } = await account(page, "asked", { theme });
        await expect(send).toHaveValue("off");
        await expect(
          shown.getByText("Turned off when Pip's setup changed. Choose Ask to turn it on again."),
        ).toBeVisible();
        await picture(page, name("renew"));
        await send.selectOption("ask");
        await expect(send).toHaveValue("ask");
      });
    });

test("#4244: the choice goes once, to the bot and account on screen, and is never Allow", async ({
  page,
}) => {
  const { shown, send } = await account(page, "on");
  await send.selectOption("ask");
  await expect(send).toHaveValue("ask");
  await shown.getByRole("tab", { name: "Otto" }).click();
  await expect(send).toHaveValue("off");
  await shown.getByRole("tab", { name: "Pip" }).click();
  await expect(send).not.toHaveAttribute("aria-busy");
  await send.selectOption("off");
  await expect(send).toHaveValue("off");
  // Nothing is left of it: no access to remove.
  await expect(shown.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
  const at = { type: "setGoogleSend", connectionId: "account-desk", botId: "pip" };
  expect(await changes(page)).toEqual([
    { ...at, mode: "ask", reviewed: 1 },
    { ...at, mode: "off", reviewed: 2 },
  ]);
});

test("#4244: a choice from a menu opened before the account changed goes with what the owner saw", async ({
  page,
}) => {
  const { send } = await account(page, "on");
  await send.dispatchEvent("pointerdown");
  await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      connections: { ...state.connections!, reviewed: 9 },
    })),
  );
  await send.selectOption("ask");
  await expect.poll(() => changes(page)).toMatchObject([{ mode: "ask", reviewed: 1 }]);
});

test("#4244: a menu left without a choice keeps nothing of what the owner saw then", async ({
  page,
}) => {
  const { send } = await account(page, "on");
  await send.focus();
  await send.dispatchEvent("pointerdown");
  await send.blur();
  await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      connections: { ...state.connections!, reviewed: 9 },
    })),
  );
  await send.selectOption("ask");
  await expect.poll(() => changes(page)).toMatchObject([{ mode: "ask", reviewed: 9 }]);
});

test("#4244: Cancel keeps drafts and sending, and Turn off both turns off both in one change", async ({
  page,
}) => {
  const { send, drafts } = await account(page, "asking");
  const question = page.getByRole("alertdialog", { name: "Turn off drafts and sending?" });
  await drafts.click();
  await expect(question).toContainText(
    "Turning off Save drafts turns off Send email too. Pip can't do either from desk@example.com, and an email still waiting for you won't be sent.",
  );
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(drafts).toBeFocused();
  await expect(drafts).toHaveAttribute("aria-checked", "true");
  await expect(send).toHaveValue("ask");
  expect(await changes(page)).toEqual([]);

  await drafts.click();
  await question.getByRole("button", { name: "Turn off both" }).click();
  await expect(drafts).toHaveAttribute("aria-checked", "false");
  await expect(send).toHaveValue("off");
  expect(await changes(page)).toEqual([
    {
      type: "setGoogleAccess",
      connectionId: "account-desk",
      botId: "pip",
      abilities: ["draft"],
      mode: "off",
      reviewed: 1,
    },
  ]);
});

test("#4244: the question about drafts goes, changing nothing, once sending is off by itself", async ({
  page,
}) => {
  const { drafts } = await account(page, "asking");
  await drafts.click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      connections: {
        reviewed: 2,
        accounts: state.connections!.accounts.map((each) => ({
          ...each,
          bots: each.bots.map(({ send: _send, ...rest }) => rest),
        })),
      },
    })),
  );
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(drafts).toHaveAttribute("aria-checked", "true");
  expect(await changes(page)).toEqual([]);
});

test("#4244: a refused choice says why and leaves Send email as it was", async ({ page }) => {
  const { shown, send } = await account(page, "failing");
  await send.selectOption("ask");
  await expect(shown.getByRole("alert")).toHaveText("The bot or account has changed.");
  await expect(send).toHaveValue("off");
});

test("#4244: where Ask can't be set the row is Off and says why, a recorded Ask can still go off, and the choice stays out until it is offered", async ({
  page,
}) => {
  const approve = /Only the person who connected this account can approve/;
  // The sign-in can't send.
  const calendar = await account(page, "calendar", { address: "club@example.com", bot: "Otto" });
  await expect(calendar.shown.getByTestId("access-send")).toHaveText("Off");
  await expect(calendar.send).toHaveCount(0);
  await expect(calendar.shown.getByText("This account doesn't give this permission.")).toHaveCount(
    3,
  );
  await expect(calendar.shown.getByText(approve)).toHaveCount(0);

  // The engine doesn't offer it to this app.
  const elsewhere = await account(page, "on", { choice: "elsewhere" });
  await expect(elsewhere.shown.getByTestId("access-send")).toHaveText("Off");
  await expect(elsewhere.send).toHaveCount(0);
  await expect(elsewhere.shown.getByText("This can't be turned on from here.")).toBeVisible();

  // Recorded already: shown as it is, and taking it away still goes.
  const recorded = await account(page, "asking", { choice: "elsewhere" });
  await expect(recorded.send).toHaveValue("ask");
  await recorded.send.focus();
  await recorded.send.selectOption("off");
  await expect(recorded.send).toHaveCount(0);
  await expect(recorded.shown.getByTestId("access-send")).toHaveText("Off");
  // The menu went with it: the keyboard is on the bot's tab.
  await expect(recorded.shown.getByRole("tab", { name: "Pip" })).toBeFocused();

  // The app doesn't offer it yet.
  const without = await account(page, "on", { choice: "none" });
  await expect(without.send).toHaveCount(0);
  await expect(without.shown.getByText("Not available yet.")).toBeVisible();
  await expect(without.shown.getByText(approve)).toHaveCount(0);

  // Nor there, with one recorded: it only shows, and Save drafts still asks before both go off.
  const shows = await account(page, "asking", { choice: "none" });
  await expect(shows.send).toHaveCount(0);
  await expect(shows.shown.getByTestId("access-send")).toHaveText("Ask");
  await shows.drafts.click();
  const question = page.getByRole("alertdialog", { name: "Turn off drafts and sending?" });
  await expect(question).toBeVisible();
  expect(await changes(page)).toEqual([]);
  await question.getByRole("button", { name: "Turn off both" }).click();
  await expect(shows.shown.getByTestId("access-send")).toHaveText("Off");
});
