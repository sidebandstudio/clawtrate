// A bot's instructions in its settings (bots.md section 25; F-040): its AGENTS.md and SOUL.md,
// read from the gateway and edited apart from its memory, Clawtrate's own guide section kept out
// of the field; each file saved on its own, held to the version read, and said from its own
// read-back; a file changed elsewhere shown, not overwritten; text left unsaved kept; a file too
// long to edit only shown; below admin, text and the reason. The pictures are dark at 1440 and
// phone width. The live checks, on the engine, are in e2e-engine/bot-instructions.spec.ts.
import { test, type Page } from "@playwright/test";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SETTINGS = `scene=main&${OTTO_DISK}&panel=open&tab=settings`;
const ADMIN = `${SETTINGS}&access=admin`;
type Fixture = {
  clawtrateFixture: {
    sent: Array<Record<string, unknown>>;
    setState(
      change: (state: {
        connection: { connectedAt: number | null };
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
const row = (page: Page) => page.locator("[data-bs='instructions']");
const open = async (page: Page, query: string) => {
  await openFixture(page, query, "dark");
  await expect(row(page)).toContainText("How it works, 4 lines · Personality, 1 line");
  await row(page).click();
  await expect(page.getByTestId("instructions-page")).toBeVisible();
  await expect(page.getByTestId("instructions-AGENTS.md")).toBeVisible();
};
const agents = (page: Page) => page.getByRole("textbox", { name: "How it works" });
const soul = (page: Page) => page.getByRole("textbox", { name: "Personality" });

for (const size of [WIDE, PHONE]) {
  test.describe(`bot instructions ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    test("F-040: the settings tab's About group has an Instructions row with what each file holds", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "dark");
      await onEngine(page);
      const tab = page.getByTestId("bot-settings");
      await expect(row(page)).toContainText("How it works, 4 lines · Personality, 1 line");
      await settle(page);
      const label = (await row(page).getByText("Instructions", { exact: true }).boundingBox())!;
      const value = row(page).locator(".b-open-value > span");
      const summary = (await value.boundingBox())!;
      expect.soft(summary.y).toBeGreaterThanOrEqual(label.y + label.height);
      expect.soft(summary.x).toBeCloseTo(label.x, 0);
      expect.soft(await value.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const instructions = (await row(page).boundingBox())!;
      const job = (await tab.getByTestId("bot-job").boundingBox())!;
      expect(job.y - instructions.y - instructions.height).toBeGreaterThanOrEqual(8);
      await expect(page).toHaveScreenshot(`bot-instructions-row-dark-${size.name}.png`);
    });

    test("F-040: an Instructions row with nothing written says so", async ({ page }) => {
      await openFixture(page, `${ADMIN}&instructions=empty`, "dark");
      await onEngine(page);
      await expect(row(page)).toContainText("Not written yet");
      await expect(row(page)).not.toContainText("0 lines");
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-row-empty-dark-${size.name}.png`);
    });

    test("F-040: the page, on admin: the two files in their fields", async ({ page }) => {
      await open(page, ADMIN);
      await settle(page);
      const personality = (await soul(page).boundingBox())!;
      const saveButton = (await page
        .getByRole("button", { name: "Save", exact: true })
        .boundingBox())!;
      expect(saveButton.y - personality.y - personality.height).toBeGreaterThanOrEqual(16);
      await expect(page).toHaveScreenshot(`bot-instructions-page-dark-${size.name}.png`);
    });

    test("F-040: a file changed elsewhere while it was edited is shown with the gateway's text", async ({
      page,
    }) => {
      await open(page, `${ADMIN}&instructions=changed`);
      await soul(page).fill("Brisk and exact.\n");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByTestId("instructions-changed-SOUL.md")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-changed-dark-${size.name}.png`);
    });

    test("F-040: a save whose answer was lost says it couldn't check, with Check again", async ({
      page,
    }) => {
      await open(page, `${ADMIN}&instructions=unknown`);
      await soul(page).fill("Brisk and exact.\n");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByTestId("instructions-SOUL.md").getByText("Personality: couldn't check"),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-unknown-dark-${size.name}.png`);
    });

    test("F-040: below admin the files are text, with the reason behind the i", async ({
      page,
    }) => {
      await open(page, SETTINGS);
      await expect(agents(page)).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-below-admin-dark-${size.name}.png`);
    });

    test("F-040: instructions over the save limit say so in plain words with no byte count and disable Save", async ({
      page,
    }) => {
      await open(page, ADMIN);
      await onEngine(page);
      const oversized = "Keep replies brief and check logs before making changes.\n".repeat(1350);
      await agents(page).fill(oversized);
      const alert = page.getByTestId("instructions-AGENTS.md").getByRole("alert");
      await expect(alert).toHaveText(
        "These instructions are too long to save. Shorten them by about a fifth.",
      );
      await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-instructions-over-limit-dark-${size.name}.png`);
    });

    test("F-040: the Work pane Instructions tab warns over the save limit with no byte count and disables Save", async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&panel=open&tab=instructions&access=admin`,
        "dark",
      );
      await onEngine(page);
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
}

test.describe("bot instructions 1440 dark: too long", () => {
  test.use(contextFor(WIDE, "dark"));
  test("F-040: a file too long to edit is shown, with no field that could cut it", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&instructions=long`, "dark");
    await row(page).click();
    const file = page.getByTestId("instructions-AGENTS.md");
    await expect(file).toContainText("How it works is too long to edit here.");
    await expect(agents(page)).toHaveCount(0);
    await expect(soul(page)).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot("bot-instructions-too-long-dark-1440.png");
  });
});

test.describe("bot instructions behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-040: the field holds the bot's own text; Save sends Clawtrate's section as read, then the text, held to the hash, and says the read-back", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await expect(agents(page)).not.toHaveValue(/clawtrate:guides/);
    await expect(agents(page)).toHaveValue(/^# How you work/);
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await agents(page).fill("# How you work\n\nKeep answers short.\n");
    await save.click();
    await expect(page.getByTestId("instructions-AGENTS.md").getByRole("status")).toHaveText(
      /^How it works: saved, read back at \d{1,2}:\d{2} (AM|PM)$/,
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
    await expect(save).toBeDisabled();
  });

  test("F-040: text left unsaved stays: the row says Not saved, coming back shows it, and Discard changes puts the file's text back", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await soul(page).fill("Brisk and exact.\n");
    await page.getByRole("button", { name: "Back to settings" }).click();
    await expect(row(page)).toContainText("Not saved");
    await row(page).click();
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
    await page.getByRole("button", { name: "Discard changes" }).click();
    await expect(soul(page)).toHaveValue("Calm, plain and kind.\n");
    expect(await writes(page)).toEqual([]);
  });

  test("F-040: a file changed elsewhere: Use the gateway's takes its text; Save mine over it writes, held to the version shown", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&instructions=changed`);
    await soul(page).fill("Brisk and exact.\n");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const note = page.getByTestId("instructions-changed-SOUL.md");
    await expect(note).toContainText(
      "Personality changed on the gateway while you were editing. Your text is kept here. The gateway now has:",
    );
    await expect(note).toContainText("Answer in the language you were asked in.");
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
    await note.getByRole("button", { name: "Save mine over it" }).click();
    await expect(page.getByTestId("instructions-SOUL.md").getByRole("status")).toContainText(
      "Personality: saved",
    );
    const sent = await writes(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.expectedHash).not.toBe(sent[0]!.expectedHash);
  });

  test("F-040: Use the gateway's replaces the person's text with the gateway's", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&instructions=changed`);
    await soul(page).fill("Brisk and exact.\n");
    await page.getByRole("button", { name: "Save", exact: true }).click();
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
    await soul(page).fill("Brisk and exact.\n");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const file = page.getByTestId("instructions-SOUL.md");
    await expect(file.getByText("Personality: couldn't check")).toBeVisible();
    await file.getByRole("button", { name: "Check again" }).click();
    // The first text landed on the gateway; the check's read waits while the person types on.
    await soul(page).fill("Brisk, exact and warm.\n");
    await page.waitForFunction(() => "releaseInstructionsCheck" in window);
    await page.evaluate(() =>
      (
        window as unknown as { releaseInstructionsCheck: () => Promise<void> }
      ).releaseInstructionsCheck(),
    );
    await expect(soul(page)).toHaveValue("Brisk, exact and warm.\n");
    await expect(file.getByText("Personality: couldn't check")).toBeVisible();
    await expect(file.getByText(/Personality: saved/)).toHaveCount(0);
  });

  test("F-040: a refusal keeps the text with the gateway's reason", async ({ page }) => {
    await open(page, `${ADMIN}&instructions=refused`);
    await soul(page).fill("Brisk and exact.\n");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("instructions-SOUL.md").getByRole("alert")).toHaveText(
      "agents.files.set: INVALID_REQUEST (a gateway's own words)",
    );
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
  });

  test("F-040: with no bot list read on the live connection, nothing is offered and no reason is given", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    await staleList(page);
    await row(page).click();
    await expect(page.getByTestId("instructions-page")).toBeVisible();
    await expect(agents(page)).toHaveCount(0);
    await expect(soul(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "About Otto's instructions" }).click();
    await expect(page.getByRole("note")).not.toContainText("needs admin access");
    expect(await writes(page)).toEqual([]);
  });

  test("F-040: a page open when the bot list's read stops being the live one sends nothing, keeps the text and says the connection changed", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await soul(page).fill("Brisk and exact.\n");
    await staleList(page);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("instructions-SOUL.md").getByRole("alert")).toHaveText(
      "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
    );
    await expect(soul(page)).toHaveValue("Brisk and exact.\n");
    expect(await writes(page)).toEqual([]);
  });

  test("F-040: a page with nothing typed takes a newer read of the bot list, and saves on it", async ({
    page,
  }) => {
    await open(page, ADMIN);
    await newRead(page);
    await soul(page).fill("Brisk and exact.\n");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("instructions-SOUL.md").getByRole("status")).toContainText(
      "Personality: saved",
    );
    expect(await writes(page)).toHaveLength(1);
  });

  test("F-040: below admin nothing is offered for editing, and the reason is behind the i", async ({
    page,
  }) => {
    await open(page, SETTINGS);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "About Otto's instructions" }).click();
    await expect(page.getByRole("note")).toContainText(
      "Changing Otto's instructions needs admin access.",
    );
  });
});
