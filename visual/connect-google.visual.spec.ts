// Connecting a Google account in Settings › Connections and taking it away (#4249), on the
// fixture's stand-in accounts and answers (apps/desktop/src/fixture/connections.ts): no account,
// Add an app, Connect Google and each way a sign-in ends, adding a permission, "…", and
// Disconnect with what became of it. Wide and at phone width, dark and light.

import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const title = (page: Page) => page.locator("#b-section-title");
const card = (page: Page) => page.getByTestId("connections-sign-in");
const google = (page: Page) => page.getByRole("button", { name: "Continue with Google" });

/** Settings › Connections open on its list, with Google offered unless `google` says otherwise. */
async function connections(
  page: Page,
  scene: string,
  theme: "dark" | "light" = "dark",
  more = "",
  google = "mail,calendar",
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=${scene}&google=${google}${more}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await expect(page.getByTestId("connections")).toBeVisible();
}

/** An account's page, opened from its row. */
async function account(page: Page, address = "desk@example.com") {
  await page.getByTestId("connections").getByRole("button").filter({ hasText: address }).click();
  const shown = page.getByTestId("connections-account");
  await expect(shown.getByTestId("access-address")).toHaveText(address);
  return shown;
}

/** Connect Google, opened from Add app. */
async function connect(page: Page) {
  await page.getByRole("button", { name: "Add app", exact: true }).click();
  await page
    .getByTestId("connections-add")
    .getByRole("button", { name: /^Google/ })
    .click();
  await expect(card(page).getByRole("heading")).toHaveText("Connect Google");
}

/** The question before Disconnect, from "…". */
async function disconnect(page: Page) {
  await page.getByRole("button", { name: "Manage Google" }).click();
  await page
    .getByTestId("connections-more")
    .getByRole("button", { name: /^Disconnect Google/ })
    .click();
  const ask = page.getByTestId("connections-disconnect");
  await expect(ask).toBeVisible();
  return ask;
}

test("#8427: Escape from Connect Google returns the keyboard to Add app", async ({ page }) => {
  await connections(page, "on");
  await connect(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Add app", exact: true })).toBeFocused();
});

test.describe("Google on a phone in landscape", () => {
  test.use(contextFor({ name: "landscape", width: 844, height: 390, phone: true }));

  // Only a swipe proves a finger can reach the row. A click can scroll hidden overflow.
  async function swipe(page: Page, from: number, to: number) {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: y === undefined ? [] : [{ x: 422, y }],
      });
    await touch("touchStart", from);
    for (let step = 1; step <= 5; step++) {
      await touch("touchMove", from + ((to - from) * step) / 5);
    }
    await touch("touchEnd");
    await cdp.detach();
  }

  test("#5506: scrolling Connect Google reaches the Calendar choice", async ({ page }) => {
    await connections(page, "on");
    await connect(page);
    const choices = card(page).getByRole("group", { name: "What to connect" });
    await expect(card(page)).toBeInViewport({ ratio: 1 });
    await swipe(page, 335, 55);
    await expect(google(page)).toBeInViewport({ ratio: 1 });
    await swipe(page, 55, 335);
    await expect(choices.locator("label").last()).toBeInViewport({ ratio: 1 });
    const calendar = choices.getByRole("checkbox", { name: "Calendar" });
    await calendar.tap();
    await expect(calendar).toBeChecked();
  });

  test("#5506: scrolling Manage Google reaches the last account choice and the last access action", async ({
    page,
  }) => {
    await connections(page, "granted");
    await page.evaluate(() => {
      type Fixture = { setState: (change: (state: ClawtrateState) => ClawtrateState) => void };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const connections = state.connections!;
        const extra = ["three", "four", "five", "six"].map((id) => ({
          ...connections.accounts[0]!,
          id,
          address: `${id}@example.com`,
        }));
        return {
          ...state,
          connections: { ...connections, accounts: [...connections.accounts, ...extra] },
        };
      });
    });
    const shown = await account(page);
    await shown.getByRole("button", { name: "Switch, desk@example.com" }).tap();
    const lastAccount = page.getByTestId("connections-accounts").getByRole("button").last();
    await expect(lastAccount).toHaveText("six@example.com");
    await expect(page.getByTestId("connections-accounts")).toBeInViewport({ ratio: 1 });
    await expect(lastAccount).not.toBeInViewport();
    await swipe(page, 335, 55);
    await expect(lastAccount).toBeInViewport({ ratio: 1 });
    await lastAccount.tap();
    await expect(shown.getByTestId("access-address")).toHaveText("six@example.com");

    await page.getByRole("button", { name: "Manage Google" }).tap();
    const more = page.getByTestId("connections-more");
    await expect(more).toBeInViewport({ ratio: 1 });
    await expect(more.getByRole("button", { name: /^Disconnect Google/ })).not.toBeInViewport();
    for (let i = 0; i < 3; i++) await swipe(page, 335, 55);
    for (const name of ["Add another account", /^Disconnect Google/]) {
      const last = more.getByRole("button", { name });
      await expect(last).toBeInViewport({ ratio: 1 });
    }
  });
});

/** The engine offers just these to connect from now on. */
const offers = (page: Page, groups: ("mail" | "calendar")[]) =>
  page.evaluate((groups) => {
    type Fixture = { setState: (change: (state: ClawtrateState) => ClawtrateState) => void };
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, google: { groups, disconnect: true } },
    }));
  }, groups);

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(`What can be connected changes at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("#6515: Gmail chosen and gone leaves Calendar to choose, says so, and a sign-in starts only on a press", async ({
      page,
    }) => {
      await connections(page, "on", "dark", "&ends=timed-out");
      await connect(page);
      await card(page).getByRole("checkbox", { name: "Gmail" }).check();
      await offers(page, ["calendar"]);
      const calendar = card(page).getByRole("checkbox", { name: "Calendar" });
      await expect(card(page).getByRole("alert")).toHaveText(
        "Gmail can't be connected here now. Check your choice.",
      );
      await expect(card(page).getByRole("checkbox")).toHaveCount(1);
      await expect(calendar).not.toBeChecked();
      await expect(google(page)).toHaveAttribute("aria-disabled", "true");
      await pictureOnly(page).toHaveScreenshot(`connect-google-changed-dark-${size.name}.png`);
      await calendar.check();
      await google(page).click();
      await expect(page.getByTestId("sign-in-ended")).toHaveText("Sign-in timed out. Try again.");
      await offers(page, ["mail", "calendar"]);
      await expect(page.getByTestId("sign-in-ended")).toHaveText("Sign-in timed out.");
      await expect(card(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
      const review = card(page).getByRole("button", { name: "Review choices" });
      await expect(review).toBeFocused();
      await pictureOnly(page).toHaveScreenshot(`connect-google-review-dark-${size.name}.png`);
      await review.click();
      await expect(calendar).toBeChecked();
      await expect(card(page).getByRole("checkbox", { name: "Gmail" })).not.toBeChecked();
      await offers(page, []);
      await expect(card(page).getByRole("alert")).toHaveText("Google can't be connected here now.");
      await expect(google(page)).toHaveCount(0);
      await pictureOnly(page).toHaveScreenshot(`connect-google-none-dark-${size.name}.png`);
      await card(page).locator(".cx-foot").getByRole("button", { name: "Close" }).click();
      await expect(card(page)).toHaveCount(0);
      await expect(title(page)).toHaveText("Connections");
    });
  });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`Connecting Google ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `connect-google-${state}-${theme}-${size.name}.png`;

      test("#4249: with no account yet, Connections says so and offers to add an app", async ({
        page,
      }) => {
        await connections(page, "none", theme);
        await expect(page.getByTestId("connections")).toContainText("No connections yet");
        await picture(page, name("empty"));
        await page.getByRole("button", { name: "Add an app", exact: true }).click();
        const add = page.getByTestId("connections-add");
        await expect(add.getByRole("button", { name: "Google Connect" })).toBeVisible();
        await expect(add).toContainText("Gmail and Google Calendar");
        await picture(page, name("add-app"));
      });

      test("#4249: Connect Google says what Google is asked for, waits for a choice, then for the browser", async ({
        page,
      }) => {
        await connections(page, "on", theme, "&ends=waiting");
        // Add app is the one filled button; Activity beside it is only words and its icon.
        const bare = "rgba(0, 0, 0, 0)";
        const activity = page.getByRole("button", { name: "Activity", exact: true });
        await expect(activity).toHaveCSS("background-color", bare);
        await expect(page.getByRole("button", { name: "Add app", exact: true })).not.toHaveCSS(
          "background-color",
          bare,
        );
        await picture(page, name("list"));
        await connect(page);
        await expect(card(page)).toContainText(
          "What a bot uses from your mail or calendar goes to its AI provider, such as Anthropic or OpenAI. No Clawtrate server gets your Google sign-in.",
        );
        await expect(card(page)).not.toContainText("Clawtrate's server");
        for (const [setting, address] of [
          ["Claude settings", "https://claude.ai/settings/data-privacy-controls"],
          ["ChatGPT settings", "https://chatgpt.com/#settings/DataControls"],
        ] as const)
          await expect(card(page).getByRole("link", { name: setting })).toHaveAttribute(
            "href",
            address,
          );
        await expect(google(page)).toHaveAttribute("aria-disabled", "true");
        await picture(page, name("choose"));
        await card(page).getByRole("checkbox", { name: "Gmail" }).check();
        await card(page).getByRole("checkbox", { name: "Calendar" }).check();
        await expect(google(page)).not.toHaveAttribute("aria-disabled");
        await picture(page, name("chosen"));
        await google(page).click();
        await expect(card(page)).toContainText("Finish signing in with Google in your browser.");
        await expect(card(page).getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("waiting"));
      });

      test("#5314: with only Calendar on offer, Connect Google speaks of the calendar alone", async ({
        page,
      }) => {
        await connections(page, "none", theme, "", "calendar");
        await connect(page);
        await expect(card(page)).toContainText("What a bot uses from your calendar goes to");
        await picture(page, name("calendar-only"));
      });

      test("#5701: with only Calendar on offer, a calendar account's page and its Disconnect speak of the calendar alone", async ({
        page,
      }) => {
        await connections(page, "calendar", theme, "", "calendar");
        const shown = await account(page, "club@example.com");
        await expect(shown.getByRole("switch", { name: "Read calendar" })).toBeVisible();
        for (const word of ["Gmail", "Save drafts", "Send email"])
          await expect(shown.getByText(word)).toHaveCount(0);
        await picture(page, name("calendar-account"));
        await expect(await disconnect(page)).not.toContainText("Gmail");
      });

      test("#5314: where Slack or Discord is offered, Connect Google says an answer passes through Clawtrate's server", async ({
        page,
      }) => {
        await connections(page, "on", theme, "&services=offered");
        await connect(page);
        await expect(card(page)).toContainText(
          "If you ask in Slack or Discord, the bot's answer passes through Clawtrate's server. It isn't kept there.",
        );
        await picture(page, name("services"));
      });

      test("#4249: a connected account opens on its page, with every bot off", async ({ page }) => {
        await connections(page, "none", theme);
        await connect(page);
        await card(page).getByRole("checkbox", { name: "Gmail" }).check();
        await card(page).getByRole("checkbox", { name: "Calendar" }).check();
        await google(page).click();
        await expect(title(page)).toHaveText("Google");
        await expect(title(page)).toBeFocused();
        await expect(page.getByTestId("access-address")).toHaveText("garden@example.com");
        await expect(page.getByTestId("access-said")).toHaveText(
          "Connected. All bot access is off.",
        );
        for (const each of await page.getByRole("switch").all())
          await expect(each).toHaveAttribute("aria-checked", "false");
        await picture(page, name("connected"));
      });

      test("#4249: a sign-in that didn't finish says how it ended, with one next step", async ({
        page,
      }) => {
        await connections(page, "on", theme, "&ends=timed-out");
        await connect(page);
        await card(page).getByRole("checkbox", { name: "Gmail" }).check();
        await google(page).click();
        await expect(page.getByTestId("sign-in-ended")).toHaveText("Sign-in timed out. Try again.");
        await expect(card(page).getByRole("button", { name: "Try again" })).toBeFocused();
        await picture(page, name("ended"));
      });

      test("#4249: a permission the sign-in doesn't hold is added from its own row", async ({
        page,
      }) => {
        await connections(page, "calendar", theme);
        const shown = await account(page, "club@example.com");
        await expect(shown.getByRole("switch")).toHaveCount(1);
        await picture(page, name("missing"));
        await shown.getByRole("button", { name: "Add permission, Read Gmail" }).click();
        await expect(card(page).getByRole("heading")).toHaveText("Add Gmail to club@example.com?");
        await expect(card(page)).toContainText(
          "Google may ask about Calendar again. What's connected stays as it is.",
        );
        await picture(page, name("add-permission"));
        await google(page).click();
        await expect(page.getByTestId("access-said")).toHaveText(
          "Gmail added. Bots can't use it until you turn it on.",
        );
        await expect(shown.getByRole("switch")).toHaveCount(3);
      });

      test('#4249: "…" says where the sign-in is kept, and holds each way to change it', async ({
        page,
      }) => {
        await connections(page, "granted", theme);
        await account(page);
        await page.getByRole("button", { name: "Manage Google" }).click();
        const more = page.getByTestId("connections-more");
        await expect(more).toContainText("Kept in Devbox's Keychain.");
        for (const each of ["Add another account", "Sign in again", /^Disconnect Google/])
          await expect(more.getByRole("button", { name: each })).toBeVisible();
        await picture(page, name("more"));
      });

      test("#4249: an account that needs to sign in again has the way to do it", async ({
        page,
      }) => {
        await connections(page, "reconnect", theme);
        const shown = await account(page);
        await picture(page, name("needs-sign-in"));
        await shown.getByRole("button", { name: "Sign in again" }).click();
        await expect(card(page).getByRole("heading")).toHaveText(
          "Sign in to desk@example.com again",
        );
        // It starts from what the account had, and says what goes without one of them.
        const calendar = card(page).getByRole("checkbox", { name: "Calendar" });
        await expect(card(page).getByRole("checkbox", { name: "Gmail" })).toBeChecked();
        await expect(calendar).toBeChecked();
        await expect(card(page).getByRole("status")).toHaveText("");
        await calendar.uncheck();
        await expect(card(page).getByRole("status")).toHaveText(
          "Signing in again without Calendar takes it off this account.",
        );
        await picture(page, name("sign-in-again"));
        await calendar.check();
        await google(page).click();
        await expect(shown.getByRole("switch")).toHaveCount(3);
      });

      test("#7379: with Calendar alone a Gmail grant can go off but cannot go back on", async ({
        page,
      }) => {
        await connections(page, "granted", theme, "", "calendar");
        await page.getByRole("radio", { name: "By bot" }).click();
        const bots = page
          .getByTestId("connections-by-bot")
          .getByRole("group", { name: "Bots", exact: true });
        await expect(bots.getByRole("button", { name: "Juniper" })).toContainText(
          "Gmail is unavailable here.",
        );
        await picture(bots, name("gmail-unavailable"));
        await page.getByRole("radio", { name: "By app" }).click();
        const shown = await account(page);
        const read = shown.getByTestId("access-read");
        await expect(read).toBeChecked();
        await expect(read).toBeEnabled();
        await expect(shown.getByTestId("access-draft")).toBeDisabled();
        await expect(shown.getByTestId("access-calendar-read")).toBeEnabled();
        await expect(shown).toContainText("Gmail is unavailable here.");
        await read.click();
        await expect(read).not.toBeChecked();
        await expect(read).toBeDisabled();
      });

      test("#4249: where Google is off, the account says no bot can use it, and access still goes off", async ({
        page,
      }) => {
        const said = "Google is off in this version. Bots can't use this account.";
        await connections(page, "granted", theme, "", "off");
        await expect(page.getByTestId("connections")).toContainText(said);
        await expect(page.getByRole("button", { name: "Add app", exact: true })).toHaveCount(0);
        await picture(page, name("off-list"));
        const shown = await account(page);
        await expect(shown.getByTestId("access-off")).toHaveText(said);
        await picture(page, name("off"));
        // Otto may read the calendar: that goes off and doesn't come back on.
        await shown.getByRole("tab", { name: "Otto" }).click();
        const calendar = shown.getByRole("switch", { name: "Read calendar" });
        await calendar.click();
        await expect(calendar).not.toBeChecked();
        await expect(calendar).toBeDisabled();
        await expect(shown.getByRole("tab", { name: "Otto" })).toBeFocused();
        await expect(shown.getByRole("switch", { name: "Read Gmail" })).toBeDisabled();
        await expect((await disconnect(page)).getByRole("heading")).toHaveText(
          "Disconnect desk@example.com?",
        );
      });

      test("#4249: Disconnect says what goes and the email that waits, and the page what became of it", async ({
        page,
      }) => {
        await connections(page, "granted", theme, "&mail=1");
        const shown = await account(page);
        const ask = await disconnect(page);
        await expect(ask.getByRole("heading")).toHaveText("Disconnect desk@example.com?");
        await expect(ask).toContainText("Pip's email “Plot 14's key” is waiting for you.");
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("disconnect"));
        await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
        await expect(ask).toHaveCount(0);
        await expect(shown.getByTestId("access-notice")).toContainText("Account disconnected");
        await picture(page, name("disconnected"));
      });

      test("#4249: when Google can't be reached, the page says so and keeps the way to finish", async ({
        page,
      }) => {
        await connections(page, "granted", theme, "&removal=google-unconfirmed");
        const shown = await account(page);
        const ask = await disconnect(page);
        await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
        await expect(shown.getByRole("alert")).toHaveText(
          "Bots can no longer use this account. Google hasn't confirmed removal.",
        );
        await expect(shown.getByTestId("access-notice")).toContainText(
          "Google may still list Clawtrate",
        );
        await picture(page, name("unconfirmed"));
        await shown.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(page.getByTestId("connections-disconnect").getByRole("heading")).toHaveText(
          "Remove Clawtrate from desk@example.com at Google?",
        );
        await picture(page, name("remove-at-google"));
      });

      test("#4249: Only on this computer leaves Google as it is, and says where to look", async ({
        page,
      }) => {
        await connections(page, "granted", theme);
        const shown = await account(page);
        const ask = await disconnect(page);
        await ask.getByRole("button", { name: "Only on this computer" }).click();
        await expect(shown.getByTestId("access-said")).toContainText(
          "Removed from this computer. Google may still list Clawtrate for this account.",
        );
        await expect(
          shown.getByRole("link", { name: "Open your Google connections" }),
        ).toHaveAttribute("href", "https://myaccount.google.com/connections");
        await picture(page, name("only-here"));
      });
    });
  }
}

const ENDED: [kind: string, text: string, again: boolean][] = [
  ["cancelled", "Sign-in was cancelled.", true],
  ["browser-unavailable", "Couldn't open your browser. Try again.", true],
  ["identity-unavailable", "Couldn't confirm this Google account. Try again.", true],
  ["nothing-granted", "Google gave none of the permissions asked for. Try again.", true],
  ["group-unavailable", "This version of Clawtrate doesn't offer that permission.", false],
  ["unknown", "We didn't hear back. Check the list before trying again.", false],
  ["failed", "Google sign-in didn't finish. Try again in a moment.", true],
];
for (const [kind, text, again] of ENDED)
  test(`#4249: a sign-in that ends as ${kind} says so${again ? ", and can be tried again" : ""}`, async ({
    page,
  }) => {
    await connections(page, "on", "dark", `&ends=${kind}`);
    await connect(page);
    await card(page).getByRole("checkbox", { name: "Calendar" }).check();
    await google(page).click();
    await expect(page.getByTestId("sign-in-ended")).toHaveText(text);
    await expect(card(page).getByRole("button", { name: "Try again" })).toHaveCount(again ? 1 : 0);
    await card(page).locator(".cx-foot").getByRole("button", { name: "Close" }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(title(page)).toHaveText("Connections");
  });

test("#4249: a press made while the engine's connection is replaced goes on by itself, and Cancel ends it", async ({
  page,
}) => {
  await connections(page, "on", "dark", "&moves=2");
  await connect(page);
  await card(page).getByRole("checkbox", { name: "Gmail" }).check();
  await google(page).click();
  await expect(page.getByTestId("access-said")).toHaveText("Connected. All bot access is off.");

  await connections(page, "on", "dark", "&moves=1000");
  await connect(page);
  await card(page).getByRole("checkbox", { name: "Gmail" }).check();
  await google(page).click();
  await expect(card(page)).toContainText("Finish signing in with Google in your browser.");
  await card(page).getByRole("button", { name: "Cancel" }).click();
  await expect(google(page)).toBeFocused();
  await expect(card(page).getByRole("alert")).toHaveCount(0);
});

test("#4249: Cancel and Escape end a sign-in that waits, back at the choice with nothing said", async ({
  page,
}) => {
  await connections(page, "on", "dark", "&ends=waiting");
  await connect(page);
  await card(page).getByRole("checkbox", { name: "Gmail" }).check();
  for (const end of [
    () => card(page).getByRole("button", { name: "Cancel" }).click(),
    () => page.keyboard.press("Escape"),
  ]) {
    await google(page).click();
    await expect(card(page)).toContainText("Finish signing in with Google in your browser.");
    await end();
    await expect(google(page)).toBeFocused();
    await expect(card(page).getByRole("checkbox", { name: "Gmail" })).toBeChecked();
    await expect(card(page).getByRole("alert")).toHaveCount(0);
  }
});

test("#4249: an account already connected opens its page, and says so", async ({ page }) => {
  await connections(page, "granted", "dark", "&ends=already-connected");
  await connect(page);
  await card(page).getByRole("checkbox", { name: "Gmail" }).check();
  await google(page).click();
  await expect(page.getByTestId("access-said")).toHaveText(
    "desk@example.com is already connected.",
  );
});

test("#4249: a listed account that isn't connected goes straight to signing in to it again", async ({
  page,
}) => {
  await connections(page, "disconnected", "dark", "&ends=already-connected");
  await connect(page);
  await card(page).getByRole("checkbox", { name: "Calendar" }).check();
  await google(page).click();
  await expect(card(page).getByRole("heading")).toHaveText("Sign in to desk@example.com again");
  await expect(card(page)).toContainText(
    "This account is already in your list. Sign in again to use it.",
  );
  // What was asked for stays chosen.
  await expect(card(page).getByRole("checkbox", { name: "Calendar" })).toBeChecked();
  await expect(card(page).getByRole("checkbox", { name: "Gmail" })).not.toBeChecked();
  await expect(page.getByTestId("access-address")).toHaveText("desk@example.com");
});

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(`Google sign-in results at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("#4249: a new account whose address is listed already can't be tried again, and leads to the list", async ({
      page,
    }) => {
      await connections(page, "granted", "dark", "&ends=account-mismatch");
      await account(page);
      await page.getByRole("button", { name: "Manage Google" }).click();
      await page.getByRole("button", { name: "Add another account" }).click();
      await card(page).getByRole("checkbox", { name: "Gmail" }).check();
      await google(page).click();
      await expect(page.getByTestId("sign-in-ended")).toBeVisible();
      await pictureOnly(page).toHaveScreenshot(`connect-google-address-dark-${size.name}.png`);
      await expect(page.getByTestId("sign-in-ended")).toHaveText(
        "This address is already in your list. The new account wasn't connected.",
      );
      await expect(card(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
      await card(page).getByRole("button", { name: "Show accounts" }).click();
      await expect(card(page)).toHaveCount(0);
      await expect(page.getByTestId("connections")).toContainText("desk@example.com");
    });

    for (const [gives, added, missing] of [
      ["read", "Read Gmail", "Save drafts"],
      ["draft", "Save drafts", "Read Gmail"],
    ] as const)
      test(`#8062: adding Gmail with only ${added} names the missing permission and leaves the switch off`, async ({
        page,
      }) => {
        await connections(page, "calendar", "dark", `&gives=${gives}`);
        const shown = await account(page, "club@example.com");
        const add = shown.getByRole("button", { name: `Add permission, ${missing}` });
        await add.click();
        await google(page).click();
        const said = shown.getByTestId("access-said");
        await expect(said).toBeVisible();
        await pictureOnly(page).toHaveScreenshot(
          `connect-google-only-${gives}-dark-${size.name}.png`,
        );
        await expect(said).toHaveText(
          `Only ${added} was added. ${missing} still needs permission.`,
        );
        await expect(add).toBeVisible();
        await expect(shown.getByRole("switch", { name: new RegExp(added) })).not.toBeChecked();
      });
  });

test("#4249: a list that never gets what a sign-in did is waited for, and nothing is said of the account", async ({
  page,
}) => {
  await connections(page, "calendar", "dark", "&lists=never");
  const shown = await account(page, "club@example.com");
  await shown.getByRole("button", { name: "Add permission, Read Gmail" }).click();
  await google(page).click();
  await expect(page.getByTestId("sign-in-ended")).toHaveText(
    "We didn't hear back. Check this account before trying again.",
    { timeout: 10_000 },
  );
  await expect(page.getByTestId("access-said")).toHaveCount(0);
});

test("#4249: a sign-in for a listed account stays open when the engine's connection goes, and says how it ended", async ({
  page,
}) => {
  await connections(page, "calendar", "dark", "&ends=dropped");
  const shown = await account(page, "club@example.com");
  await shown.getByRole("button", { name: "Add permission, Read Gmail" }).click();
  await google(page).click();
  await expect(page.getByTestId("sign-in-ended")).toHaveText(
    "Google sign-in didn't finish. Try again in a moment.",
  );
  // The account is back, and the card still says so.
  await expect(shown.getByTestId("access-address")).toHaveText("club@example.com");
  await expect(page.getByTestId("sign-in-ended")).toBeVisible();
});

test("#4249: an earlier removal's line goes as signing in again opens", async ({ page }) => {
  await connections(page, "granted", "dark", "&ends=waiting");
  const shown = await account(page);
  await (await disconnect(page)).getByRole("button", { name: "Only on this computer" }).click();
  await expect(shown.getByTestId("access-said")).toContainText("Removed from this computer.");
  await shown.getByRole("button", { name: "Sign in again" }).click();
  await expect(card(page)).toBeVisible();
  await expect(page.getByTestId("access-said")).toHaveCount(0);
});

test("#4249: with sign-in off and one account, Disconnect leaves the keyboard on the page's title", async ({
  page,
}) => {
  await connections(page, "alone", "dark", "", "off");
  await account(page);
  await (await disconnect(page)).getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByTestId("access-notice")).toContainText("Account disconnected");
  await expect(title(page)).toBeFocused();
});

test("#4249: what Google didn't give is said, on a new account and as a permission is added", async ({
  page,
}) => {
  await connections(page, "none", "dark", "&gives=read");
  await connect(page);
  await card(page).getByRole("checkbox", { name: "Gmail" }).check();
  await card(page).getByRole("checkbox", { name: "Calendar" }).check();
  await google(page).click();
  await expect(page.getByTestId("access-said")).toHaveText(
    "Connected without Save drafts and Read calendar. All bot access is off.",
  );
  await page.getByRole("button", { name: "Add permission, Read calendar" }).click();
  await google(page).click();
  await expect(page.getByTestId("access-said")).toHaveText(
    "Calendar wasn't added. Everything else still works.",
  );
});

test("#4249: a permission the account no longer gives says so, with the way to add it", async ({
  page,
}) => {
  await connections(page, "lost");
  const shown = await account(page);
  await expect(shown.getByText("This account doesn't give this permission.")).toBeVisible();
  await shown.getByRole("button", { name: "Add permission, Save drafts" }).click();
  await expect(card(page).getByRole("heading")).toHaveText("Add Save drafts to desk@example.com?");
});

const REMOVED: [kind: string, text: string][] = [
  ["credential-kept", "The sign-in is still on this computer. Bots can't use it."],
  ["unknown", "We didn't hear back. Check this account before trying again."],
  ["failed", "That didn't go through. Try again."],
];
for (const [kind, text] of REMOVED)
  test(`#4249: a removal that ends as ${kind} says so on the account's page`, async ({ page }) => {
    await connections(page, "granted", "dark", `&removal=${kind}`);
    const shown = await account(page);
    await (await disconnect(page)).getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(shown.getByRole("alert")).toHaveText(text);
  });

test("#4249: Disconnect asks the engine first, and says when it couldn't", async ({ page }) => {
  await connections(page, "granted", "dark", "&removal=refused");
  const shown = await account(page);
  await page.getByRole("button", { name: "Manage Google" }).click();
  await page.getByRole("button", { name: /^Disconnect Google/ }).click();
  await expect(shown.getByRole("alert")).toHaveText("That didn't go through. Try again.");
  await expect(page.getByTestId("connections-disconnect")).toHaveCount(0);
});

for (const [size, says] of [
  [{ width: 320, height: 420 }, "small"],
  [{ width: 450, height: 280 }, "at double size"],
] as const)
  test(`#6358: in a window that is ${says}, the question before Disconnect has the whole address and every answer`, async ({
    page,
  }) => {
    const long = `${"allotment-society-newsletter-and-seed-swap-desk".padEnd(63, "x")}2@example.com`;
    await connections(page, "granted", "dark", "&mail=3");
    await page.evaluate((address) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connections: {
          ...state.connections!,
          accounts: state.connections!.accounts.map((each) =>
            each.id === "account-desk" ? { ...each, address } : each,
          ),
        },
      }));
    }, long);
    await account(page, long);
    await page.setViewportSize(size);
    const ask = await disconnect(page);
    const heading = ask.getByRole("heading");
    await expect(heading).toHaveText(`Disconnect ${long}?`);
    // The question is read first, from its top: Cancel is the next stop.
    await expect(heading).toBeFocused();
    expect(await ask.locator(".cx-disconnect").evaluate((card) => card.scrollTop)).toBe(0);
    const inside = (which: ReturnType<typeof ask.getByRole>) =>
      which.evaluate((at) => {
        const words = document.createRange();
        words.selectNodeContents(at);
        const text = words.getBoundingClientRect();
        const dialog = at.closest("dialog")!.getBoundingClientRect();
        return {
          across: text.left >= dialog.left && text.right <= dialog.right,
          down: text.top >= dialog.top - 1 && text.bottom <= dialog.bottom + 1,
        };
      });
    expect((await inside(heading)).across).toBe(true);
    for (const answer of ["Cancel", "Only on this computer", "Disconnect"]) {
      await page.keyboard.press("Tab");
      const button = ask.getByRole("button", { name: answer, exact: true });
      await expect(button).toBeFocused();
      await expect.poll(() => inside(button)).toEqual({ across: true, down: true });
    }
    expect(
      await ask
        .locator(".cx-disconnect")
        .evaluate((question) => question.scrollWidth <= question.clientWidth),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
  });

test("#4249: Cancel keeps the account and its bots' access", async ({ page }) => {
  await connections(page, "granted", "dark", "&mail=3");
  const shown = await account(page);
  const ask = await disconnect(page);
  await expect(ask).toContainText("3 emails are waiting for you.");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expect(shown.getByRole("switch", { checked: true })).toHaveCount(1);
  await expect(page.getByTestId("access-said")).toHaveCount(0);
});

test("#4249: with one group offered there is nothing to choose, and the other can't be added", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=calendar&google=calendar`,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await connect(page);
  await expect(card(page).getByRole("checkbox")).toHaveCount(0);
  await expect(card(page)).toContainText("Read your events.");
  await expect(card(page)).not.toContainText("Gmail");
  await expect(google(page)).not.toHaveAttribute("aria-disabled");
  await page.keyboard.press("Escape");
  const shown = await account(page, "club@example.com");
  await expect(shown.getByRole("button", { name: /^Add permission/ })).toHaveCount(0);
  await expect(shown.getByRole("switch")).toHaveCount(1);
});

test("#4249: where Google isn't offered, there is no way to add, sign in or disconnect", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=reconnect`);
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await expect(page.getByTestId("connections")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add app" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Activity", exact: true })).not.toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  const shown = await account(page);
  await expect(shown.getByRole("button", { name: "Sign in again" })).toHaveCount(0);
  await page.getByRole("button", { name: "Manage Google" }).click();
  const more = page.getByTestId("connections-more");
  await expect(more).not.toContainText("Keychain");
  await expect(more.getByRole("button", { name: /Add another|Sign in|Disconnect/ })).toHaveCount(0);
});

test("#4249: with no account and Google not offered, Settings has no Connections", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=none`);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Connections", exact: true })).toHaveCount(0);
});

test("#3683: with no account in a build without Google sign-in, Settings has no Connections", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=none&google=off`,
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Connections", exact: true })).toHaveCount(0);
});
