// A bot's instructions in its Settings' Instructions section (bots.md section 25; F-040, F-772): its
// AGENTS.md (How it works) and SOUL.md (Personality), each a page of Settings, read from the
// gateway and edited apart from its memory,
// Clawtrate's own guide section kept out of the field; each file saved on its own, held to the
// version read, and said from its own read-back; a file changed elsewhere shown, not overwritten;
// text left unsaved kept; a file too long to edit only shown; below admin, text and the reason.
// The pictures are at 1440 and phone width. The live checks, on the engine, are in
// e2e-engine/bot-instructions.spec.ts.
import { test, type Page } from "@playwright/test";
import type { ClawtrateBridge } from "../packages/core/src/index.ts";
import { onEngine, openInstructions } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SETTINGS = `scene=main&${OTTO_DISK}&panel=open&tab=settings`;
const TAB = `${SETTINGS}&access=read`;
const ADMIN = `${SETTINGS}&access=admin`;
type Fixture = {
  clawtrateFixture: ClawtrateBridge & {
    sent: Array<Record<string, unknown>>;
    setState(
      change: (state: {
        connection: { connectedAt: number | null; target: number };
        discovery: { botsRead: { gatewayId: string | null; connectedAt: number | null } | null };
      }) => unknown,
    ): void;
  };
};
/** The bot list shown is no longer the live connection's read (another gateway at the address). */
const staleList = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      discovery: {
        ...state.discovery,
        botsRead: { ...state.discovery.botsRead!, gatewayId: "another-gateway" },
      },
    })),
  );
/** A new socket whose bot list hasn't been read yet: the page is drawn again with no read to edit on. */
const unreadSocket = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, target: state.connection.target + 1 },
    })),
  );
const writes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent
      .filter((each) => each.type === "writeBotInstruction")
      .map((each) => ({ ...each })),
  );
/** A new connection to the same gateway, and its bot list read (admin granted, say). */
const newRead = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => {
      const at = (state.connection.connectedAt ?? 0) + 1;
      return {
        ...state,
        connection: { ...state.connection, connectedAt: at },
        discovery: {
          ...state.discovery,
          botsRead: { ...state.discovery.botsRead!, connectedAt: at },
        },
      };
    }),
  );
const pane = (page: Page) => page.getByRole("region", { name: "Bot settings" });
/** The fixture, on How it works. */
const open = async (page: Page, query: string) => {
  await openFixture(page, query, "dark");
  await openInstructions(page);
  await expect(page.getByTestId("instructions-AGENTS.md")).toBeVisible();
};
/** Settings' Personality: SOUL.md in its own sheet. */
const openPersonality = async (page: Page) => {
  await openInstructions(page, "Personality");
  await expect(page.getByTestId("instructions-SOUL.md")).toBeVisible();
};
const agents = (page: Page) => page.getByRole("textbox", { name: "Edit AGENTS.md" });
const soul = (page: Page) => page.getByRole("textbox", { name: "Edit SOUL.md" });
const soulSheet = (page: Page) => page.getByTestId("instructions-SOUL.md");
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
const lostAnswer = (page: Page) =>
  soulSheet(page).getByText("Clawtrate couldn't read SOUL.md back");

for (const size of [WIDE, PHONE]) {
  test.describe(`bot instructions ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    test("on admin, AGENTS.md is a field with Cancel and Save, under Back to settings", async ({
      page,
    }) => {
      await open(page, ADMIN);
      await expect(agents(page)).toHaveValue(/^# How you work/);
      await expect(save(page)).toBeDisabled();
      await expect(pane(page).getByRole("button", { name: "Back to settings" })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-tab-dark-${size.name}.png`);
    });

    test("a Personality changed elsewhere while it was edited is shown with the gateway's text", async ({
      page,
    }) => {
      await open(page, `gateway=on&${ADMIN}&instructions=changed`);
      await openPersonality(page);
      await soul(page).fill("Brisk and exact.\n");
      await save(page).click();
      await expect(page.getByTestId("instructions-changed-SOUL.md")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-tab-changed-dark-${size.name}.png`);
    });

    test("#7951: saving by keyboard reaches the first choice and returns to Personality after saving over it", async ({
      page,
    }) => {
      await open(page, `gateway=on&${ADMIN}&instructions=changed`);
      await openPersonality(page);
      await soul(page).fill("Brisk and exact.\n");
      await save(page).focus();
      await page.keyboard.press("Enter");
      const overwrite = soulSheet(page).getByRole("button", { name: "Save mine over it" });
      await expect(overwrite).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(soulSheet(page).getByRole("status")).toHaveText("Saved");
      await expect(soul(page)).toBeFocused();
    });

    test("#7951: saving from the text leaves the keyboard there when a choice appears", async ({
      page,
    }) => {
      await open(page, `gateway=on&${ADMIN}&instructions=changed`);
      await openPersonality(page);
      await soul(page).fill("Brisk and exact.\n");
      await soul(page).press("Control+s");
      await expect(page.getByTestId("instructions-changed-SOUL.md")).toBeVisible();
      await settle(page);
      await expect(soul(page)).toBeFocused();
    });

    test("a save whose answer was lost says it couldn't check, with Check again", async ({
      page,
    }) => {
      await open(page, `${ADMIN}&instructions=unknown`);
      await openPersonality(page);
      await soul(page).fill("Brisk and exact.\n");
      await save(page).click();
      await expect(lostAnswer(page)).toBeVisible();
      await expect(soulSheet(page).getByRole("button", { name: "Check again" })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-tab-unknown-dark-${size.name}.png`);
    });

    test("below admin the files are text, read only, with the reason in the footer", async ({
      page,
    }) => {
      await open(page, TAB);
      await expect(agents(page)).toHaveCount(0);
      await expect(page.getByTestId("instructions-AGENTS.md")).toContainText(
        "Read only. Changing Otto's instructions needs admin access.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-tab-below-admin-dark-${size.name}.png`);
    });

    test("F-040: How it works warns over the save limit with no byte count and disables Save", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "dark");
      await onEngine(page);
      await openInstructions(page);
      const field = page.getByRole("textbox", { name: "Edit AGENTS.md" });
      await expect(field).toBeVisible();
      const oversized = "Keep replies brief and check logs before making changes.\n".repeat(1350);
      await field.fill(oversized);
      const alert = page.getByTestId("instructions-AGENTS.md").getByRole("alert");
      await expect(alert).toHaveText(
        "These instructions are too long to save. Shorten them by about a fifth.",
      );
      await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-tab-over-limit-dark-${size.name}.png`);
    });
  });

  for (const theme of THEMES)
    test.describe(`bot instructions ${size.name} ${theme}: drafts`, () => {
      test.use(contextFor(size, theme));

      test("#8353: Next draft shows the other How it works draft and focuses its text", async ({
        page,
      }) => {
        const first = "Check the backups every Friday.";
        const second =
          "# How you work\n\nCheck disk space every morning.\nAsk before you delete any files.";
        await openFixture(page, ADMIN, theme);
        await page.evaluate(
          async ({ first, second }) => {
            const { clawtrateFixture: bridge } = window as unknown as Fixture;
            const { gatewayId, target } = bridge.getState().connection;
            const [base] = await bridge.invoke({
              type: "readBotInstructions",
              botId: "otto",
              stamp: { gatewayId, target },
            });
            localStorage.setItem(
              `clawtrate.instructions-draft.${gatewayId}\notto`,
              JSON.stringify({
                "AGENTS.md": { base, text: first },
                "AGENTS.md/second": { base, text: second },
              }),
            );
          },
          { first, second },
        );
        await openInstructions(page);
        await expect(agents(page)).toHaveValue(first);
        const next = pane(page).getByRole("button", { name: "Next draft" });
        await expect(next).toBeVisible();
        await next.click();
        await expect(agents(page)).toHaveValue(second);
        await expect(agents(page)).toBeFocused();
        await picture(page, `bot-instructions-next-draft-${theme}-${size.name}.png`);
      });
    });
}

test.describe("bot instructions 1440 dark: too long", () => {
  test.use(contextFor(WIDE, "dark"));
  test("F-040: a file too long to edit is shown, with no field that could cut it", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&instructions=long`);
    const file = page.getByTestId("instructions-AGENTS.md");
    await expect(file).toContainText("AGENTS.md is too long to edit here.");
    await expect(file).toContainText("Read only");
    await expect(agents(page)).toHaveCount(0);
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("bot-instructions-tab-too-long-dark-1440.png");
    await openPersonality(page);
    await expect(soul(page)).toBeVisible();
  });
});

test.describe("bot instructions behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-040: the field holds the bot's own text; Save sends Clawtrate's section as read, then the text, held to the hash, and says Saved", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await expect(agents(page)).not.toHaveValue(/clawtrate:guides/);
    await expect(agents(page)).toHaveValue(/^# How you work/);
    await expect(save(page)).toBeDisabled();
    await agents(page).fill("# How you work\n\nKeep answers short.\n");
    await save(page).click();
    await expect(page.getByTestId("instructions-AGENTS.md").getByRole("status")).toHaveText(
      "Saved",
    );
    const [sent] = await writes(page);
    expect(sent).toMatchObject({ botId: "otto", name: "AGENTS.md" });
    expect(String(sent!.content)).toMatch(
      /^<!-- clawtrate:guides begin v\d+ sha256=[a-f0-9]{64} -->/,
    );
    expect(String(sent!.content).endsWith("\n\n# How you work\n\nKeep answers short.\n")).toBe(
      true,
    );
    expect(sent!.expectedHash).toMatch(/^[a-f0-9]{64}$/);
    // Only the file that changed is written.
    expect(await writes(page)).toHaveLength(1);
    await expect(save(page)).toBeDisabled();
  });

  test("F-040: text left unsaved stays: the gear and the Personality row say so, coming back shows it, and Cancel puts the file's text back", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await openPersonality(page);
    await soul(page).fill("Brisk and exact.\n");
    await pane(page).getByRole("button", { name: "Back to settings" }).click();
    await expect(pane(page).getByRole("button", { name: /^Personality/ })).toContainText("Draft");
    await expect(pane(page).getByRole("button", { name: /^How it works/ })).not.toContainText(
      "Draft",
    );
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Bot settings, unsaved instructions" }),
    ).toBeVisible();
    await openPersonality(page);
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
    await soulSheet(page).getByRole("button", { name: "Cancel" }).click();
    await expect(soul(page)).toHaveValue("Calm, plain and kind.\n");
    await pane(page).getByRole("button", { name: "Back to settings" }).click();
    await expect(pane(page).getByRole("button", { name: /^Personality/ })).not.toContainText(
      "Draft",
    );
    expect(await writes(page)).toEqual([]);
  });

  test("F-040: a file changed elsewhere: Save mine over it writes, held to the version shown", async ({
    page,
  }) => {
    await open(page, `gateway=on&${ADMIN}&instructions=changed`);
    await openPersonality(page);
    await soul(page).fill("Brisk and exact.\n");
    await save(page).click();
    const note = page.getByTestId("instructions-changed-SOUL.md");
    await expect(note).toContainText(
      "SOUL.md changed on the gateway while you were editing. Your text is kept here. The gateway now has:",
    );
    await expect(note).toContainText("Answer in the language you were asked in.");
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
    await note.getByRole("button", { name: "Save mine over it" }).click();
    await expect(soulSheet(page).getByRole("status")).toHaveText("Saved");
    const sent = await writes(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.expectedHash).not.toBe(sent[0]!.expectedHash);
  });

  test("F-040: Use the gateway's replaces the person's text with the gateway's", async ({
    page,
  }) => {
    await open(page, `gateway=on&${ADMIN}&instructions=changed`);
    await openPersonality(page);
    await soul(page).fill("Brisk and exact.\n");
    await save(page).click();
    await page.getByRole("button", { name: "Use the gateway's" }).click();
    await expect(soul(page)).toHaveValue(
      "Calm, plain and kind.\nAnswer in the language you were asked in.\n",
    );
    await expect(page.getByTestId("instructions-changed-SOUL.md")).toHaveCount(0);
  });

  test("F-040: text typed while Check again waits is kept; the check's answer doesn't replace it", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&instructions=unknownlanded`);
    await openPersonality(page);
    await soul(page).fill("Brisk and exact.\n");
    await save(page).click();
    await expect(lostAnswer(page)).toBeVisible();
    await soulSheet(page).getByRole("button", { name: "Check again" }).click();
    // The first text landed on the gateway; the check's read waits while the person types on.
    await soul(page).fill("Brisk, exact and warm.\n");
    await page.waitForFunction(() => "releaseInstructionsCheck" in window);
    await page.evaluate(() =>
      (
        window as unknown as { releaseInstructionsCheck: () => Promise<void> }
      ).releaseInstructionsCheck(),
    );
    await expect(soul(page)).toHaveValue("Brisk, exact and warm.\n");
    await expect(lostAnswer(page)).toBeVisible();
    await expect(soulSheet(page).getByRole("status")).toHaveText("Unsaved changes");
  });

  test("F-040: a refusal keeps the text with the gateway's reason", async ({ page }) => {
    await open(page, `${ADMIN}&instructions=refused`);
    await openPersonality(page);
    await soul(page).fill("Brisk and exact.\n");
    await save(page).click();
    await expect(soulSheet(page).getByRole("alert")).toHaveText(
      "Couldn't save. agents.files.set: INVALID_REQUEST (a gateway's own words) Your text is kept here.",
    );
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
  });

  test("F-040: with no bot list read on the live connection, nothing is offered and no reason is given", async ({
    page,
  }) => {
    await open(page, TAB);
    await unreadSocket(page);
    await expect(page.getByTestId("instructions-AGENTS.md")).toHaveCount(0);
    await expect(agents(page)).toHaveCount(0);
    await expect(save(page)).toHaveCount(0);
    await expect(pane(page)).not.toContainText("needs admin access");
    expect(await writes(page)).toEqual([]);
  });

  test("F-040: a page open when the bot list's read stops being the live one sends nothing, keeps the text and says the connection changed", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await openPersonality(page);
    await soul(page).fill("Brisk and exact.\n");
    await staleList(page);
    await save(page).click();
    await expect(soulSheet(page).getByRole("alert")).toHaveText(
      "Couldn't save. The connection changed since this screen was read, so nothing was sent. Look again, then try again. Your text is kept here.",
    );
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
    expect(await writes(page)).toEqual([]);
  });

  test("F-040: a page with nothing typed takes a newer read of the bot list, and saves on it", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await openPersonality(page);
    await newRead(page);
    await soul(page).fill("Brisk and exact.\n");
    await save(page).click();
    await expect(soulSheet(page).getByRole("status")).toHaveText("Saved");
    expect(await writes(page)).toHaveLength(1);
  });

  test("F-040: below admin nothing is offered for editing, and the footer gives the reason", async ({
    page,
  }) => {
    await open(page, TAB);
    await expect(save(page)).toHaveCount(0);
    await expect(page.getByTestId("instructions-AGENTS.md").locator("footer")).toHaveText(
      "Read only. Changing Otto's instructions needs admin access.",
    );
    await openPersonality(page);
    await expect(soul(page)).toHaveCount(0);
    await expect(soulSheet(page).locator("footer")).toHaveText(
      "Read only. Changing Otto's instructions needs admin access.",
    );
  });
});
