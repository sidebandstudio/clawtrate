// What waits for the person from Slack and Discord in a chat (#4187): a reply others would see and a
// message that got here late, each with its two buttons, and what became of them, at 1440 and at
// phone width, dark then light. The chat and the engine's answers are the fixture's
// (apps/desktop/src/fixture/service-waits.ts): no channel or message is real.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const open = async (page: Page, waits: string, theme: "dark" | "light" = "dark") => {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&waits=${waits}`,
    theme,
  );
  return page.getByTestId("transcript").getByTestId("service-card");
};

type Step = "posted" | "changed" | "unlinked" | "refuse" | "hold";
/** What happens without a press in this window. */
const meanwhile = (page: Page, step: Step) =>
  page.evaluate(
    (next) => (window as unknown as { clawtrateWaits: (step: Step) => void }).clawtrateWaits(next),
    step,
  );

/** Each answer the cards sent, in order. */
const decided = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
      .filter(
        (command): command is Extract<BridgeCommand, { type: "decideServiceWait" }> =>
          command.type === "decideServiceWait",
      )
      .map(({ decision, digest, seq }) => ({ decision, digest, seq })),
  );

const CARDS = [
  "reply",
  "workspace",
  "unnamed",
  "long",
  "first",
  "closed",
  "read",
  "late",
  "again",
  "part",
  "partly",
  "uncertain",
  "posted",
] as const;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`What waits from Slack and Discord at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const) {
      for (const name of CARDS)
        test(`${name === "workspace" ? "#6454" : name === "partly" ? "#9300" : "#4187"}: the card ${name}, in ${theme}`, async ({
          page,
        }) => {
          const card = await open(page, name, theme);
          await expect(card).toHaveCount(1);
          await picture(card, `service-card-${name}-${theme}-${size.name}.png`);
        });

      // To look at: the card where it stands, under its answer or its message, and the bot's row.
      for (const name of ["reply", "late"])
        test(`#4187: the chat with the card ${name}, in ${theme}`, async ({ page }) => {
          await expect(await open(page, name, theme)).toBeInViewport();
          await pictureOnly(page).toHaveScreenshot(
            `service-chat-${name}-${theme}-${size.name}.png`,
          );
        });
    }

    test("#4187: over a message is the account it came from, and the bar over the message field asks what its card asks", async ({
      page,
    }) => {
      const asked = page.getByTestId("transcript-turn").and(page.locator('[data-role="user"]'));
      const bar = page.getByTestId("needs-you");
      await open(page, "late");
      await expect(asked.getByTestId("message-via")).toHaveText("Your Slack account");
      await expect(bar).toContainText("Answer this now?");
      await open(page, "unnamed");
      await expect(asked.getByTestId("message-via")).toHaveText("Your Discord account");
      await expect(bar).toContainText("Post this in the channel you linked on Dec 22 at 9:02 AM?");
    });

    test("#4187: a chat names the account each message from Slack came from, and none over one from Clawtrate", async ({
      page,
    }) => {
      await open(page, "accounts");
      const chat = page.getByTestId("transcript");
      await expect(chat.getByTestId("message-via")).toHaveText([
        "Your Slack account",
        "A Slack account",
      ]);
      await expect(chat.getByTestId("message-from")).toHaveCount(0);
      await expect(chat.getByTestId("service-card")).toHaveCount(0);
      await picture(chat, `service-accounts-dark-${size.name}.png`);
      await pictureOnly(page).toHaveScreenshot(`service-accounts-chat-dark-${size.name}.png`);
    });

    test("#4187: Post by keyboard names the answer shown, goes once, and focus is on what became of it", async ({
      page,
    }) => {
      const card = await open(page, "reply");
      await card.getByRole("button", { name: "Post", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(card).toHaveText("Posted in #desk.");
      await expect(card).toBeFocused();
      expect(await decided(page)).toEqual([{ decision: "post", digest: "digest-1", seq: 1 }]);
    });

    test("#4187: Don't post by keyboard says it isn't there", async ({ page }) => {
      const card = await open(page, "reply");
      await card.getByRole("button", { name: "Don’t post" }).focus();
      await page.keyboard.press("Space");
      await expect(card).toHaveText("Not posted.");
      await expect(card).toBeFocused();
      expect(await decided(page)).toEqual([{ decision: "dismiss", digest: null, seq: 1 }]);
    });

    test("#4187: while a post is on its way there is nothing to press, and it isn't called posted", async ({
      page,
    }) => {
      const card = await open(page, "reply");
      await meanwhile(page, "hold");
      await card.getByRole("button", { name: "Post", exact: true }).click();
      await expect(card.getByRole("heading", { level: 2 })).toHaveText("Posting…");
      await expect(card.getByRole("button")).toHaveCount(0);
      // Its link goes before Slack says anything: nobody can say now whether it is there.
      await meanwhile(page, "unlinked");
      await expect(card.getByRole("heading", { level: 2 })).toHaveText("Slack didn't confirm it");
      await expect(card.getByRole("status")).toHaveText(
        "Look in #desk before you post it yourself.",
      );
      await expect(card.getByRole("button")).toHaveCount(0);
    });

    test("#4187: posted from Slack's own card while this one is open, it says so and keeps focus", async ({
      page,
    }) => {
      const card = await open(page, "reply");
      await card.getByRole("button", { name: "Post", exact: true }).focus();
      await meanwhile(page, "posted");
      await expect(card).toHaveText("Posted in #desk.");
      await expect(card).toBeFocused();
      expect(await decided(page)).toEqual([]);
    });

    test("#4187: an answer that changed meanwhile is shown before it can be posted", async ({
      page,
    }) => {
      const card = await open(page, "reply");
      await meanwhile(page, "changed");
      await card.getByRole("button", { name: "Post", exact: true }).click();
      await expect(card.getByRole("alert")).toHaveText("The answer has changed. Look at it again.");
      await expect(card.getByRole("article")).toContainText("The disks on the rack are at 74%.");
      await card.getByRole("button", { name: "Post", exact: true }).click();
      await expect(card).toHaveText("Posted in #desk.");
      expect((await decided(page)).map(({ digest }) => digest)).toEqual(["digest-1", "digest-new"]);
    });

    test("#4187: when its link ends the reply can't be posted from here, and the card says so", async ({
      page,
    }) => {
      const card = await open(page, "reply");
      await meanwhile(page, "unlinked");
      await expect(card.getByRole("heading", { level: 2 })).toHaveText(
        "This isn't waiting any more",
      );
      await expect(card.getByRole("status")).toHaveText(
        "The link to Slack ended or moved, so it can't be posted from here.",
      );
      await expect(card.getByRole("button")).toHaveCount(0);
    });

    test("#4187: a press that didn't go through says so, and the buttons stay", async ({
      page,
    }) => {
      const card = await open(page, "reply");
      await meanwhile(page, "refuse");
      await card.getByRole("button", { name: "Post", exact: true }).click();
      await expect(card.getByRole("alert")).toHaveText("This didn't go through.");
      await expect(card.getByRole("button", { name: "Post", exact: true })).toBeEnabled();
    });

    test("#4187: a long reply opens whole before Post is there, and reading goes on from its words", async ({
      page,
    }) => {
      const card = await open(page, "long");
      await expect(card.getByRole("button")).toHaveText(["Show all of it", "Don’t post"]);
      await card.getByRole("button", { name: "Show all of it" }).focus();
      await page.keyboard.press("Enter");
      await expect(card.locator(".service-text")).toContainText("Disk 24: 42% full");
      await expect(card.locator(".service-text")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(card.getByRole("button", { name: "Post", exact: true })).toBeFocused();
    });

    test("#4187: Try again by keyboard posts it, once", async ({ page }) => {
      const card = await open(page, "again");
      await card.getByRole("button", { name: "Try again" }).focus();
      await page.keyboard.press("Enter");
      await expect(card).toHaveText("Posted in #desk.");
      expect(await decided(page)).toEqual([{ decision: "again", digest: null, seq: 1 }]);
    });

    test("#4187: Answer starts the bot on a late message and its card goes, with focus in the message field", async ({
      page,
    }) => {
      const card = await open(page, "late");
      await card.getByRole("button", { name: "Answer", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(card).toHaveCount(0);
      await expect(page.locator(".composer-input")).toBeFocused();
      expect(await decided(page)).toEqual([{ decision: "answer", digest: null, seq: 1 }]);
    });

    test("#4187: Don't answer leaves the message with what was chosen", async ({ page }) => {
      const card = await open(page, "late");
      await card.getByRole("button", { name: "Don’t answer" }).click();
      await expect(card).toHaveText("Not answered.");
      await expect(card).toBeFocused();
    });

    test("#4187: several wait at once, each under its own message, and Review goes to the first", async ({
      page,
    }) => {
      const cards = await open(page, "several");
      await expect(cards.getByRole("heading", { level: 2 })).toHaveText([
        "Answer this now?",
        "Post this in #desk on Slack?",
        "Post this in #desk on Slack?",
      ]);
      await page.getByTestId("needs-you").getByRole("button", { name: "Review" }).click();
      const answer = cards.first().getByRole("button", { name: "Answer", exact: true });
      await expect(answer).toBeFocused();
      // On a phone Review scrolls Answer into the place just occupied by Post.
      await expect(answer).toBeEnabled();
      // Answered, the next one is what Review goes to.
      await page.keyboard.press("Enter");
      await expect(cards).toHaveCount(2);
      await page.keyboard.press("ControlOrMeta+j");
      await expect(cards.first().getByRole("button", { name: "Post", exact: true })).toBeFocused();
    });
  });
}

test.describe("The bots' list at 1440", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#6454: the list, the card and the bar over the message field name one destination", async ({
    page,
  }) => {
    const title = "Post this in #desk in Harbour Press on Slack?";
    const card = await open(page, "workspace");
    await expect(card.getByRole("heading", { level: 2 })).toHaveText(title);
    await expect(page.getByTestId("needs-you")).toContainText(title);
    await expect(page.getByTestId("rail-need")).toContainText(title);
  });

  test("#4187: the list says what waits and where, until it is answered", async ({ page }) => {
    const card = await open(page, "reply");
    const row = page.getByTestId("rail-need");
    await expect(row).toHaveAccessibleName(
      /^Approval: Post this in #desk on Slack\? Posting lets everyone in #desk see it\. From Otto · /,
    );
    await card.getByRole("button", { name: "Post", exact: true }).click();
    await expect(row).toHaveCount(0);
  });
});
