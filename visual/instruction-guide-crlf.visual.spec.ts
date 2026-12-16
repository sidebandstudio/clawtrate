// A bot's instructions in the Work pane's Instructions tab (F-040; #1474): an AGENTS.md whose
// Clawtrate guide section isn't laid out as Clawtrate writes it, but is still its intact one at the
// top: Windows line breaks, a marker line the person wrote further down, or a file that ends on its
// end marker. The field holds only the person's text, and Save sends the section's own bytes as
// read, then the text. Each file is put in the fixture with its own save, before the tab is first
// shown, so the tab reads it as any other.
import { test, type Page } from "@playwright/test";
import { GUIDES_SECTION } from "../packages/core/src/guides.ts";
import { PUBLISHED_SECTIONS } from "../packages/core/test/guides-published.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
// The pane opens on Details: the Instructions tab reads nothing until it is shown.
const ADMIN = `scene=main&${OTTO_DISK}&panel=open&tab=details&access=admin`;
const RULES = "# How you work\n\nKeep answers short.\nAsk before you delete anything.\n";
const crlf = (text: string) => text.replaceAll("\n", "\r\n");

type Invoke = (command: Record<string, unknown>) => Promise<unknown>;
type Fixture = {
  clawtrateFixture: {
    invoke: Invoke;
    sent: Array<Record<string, unknown>>;
    getState(): { connection: { gatewayId: string | null; target: number } };
  };
};

/** Otto's AGENTS.md becomes `content`, saved through the fixture over the file it holds. */
const putAgents = (page: Page, content: string) =>
  page.evaluate(async (content) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const { gatewayId, target } = fixture.getState().connection;
    const stamp = { gatewayId, target };
    const [agents] = (await fixture.invoke({
      type: "readBotInstructions",
      botId: "otto",
      stamp,
    })) as Array<{ hash: string }>;
    await fixture.invoke({
      type: "writeBotInstruction",
      botId: "otto",
      name: "AGENTS.md",
      content,
      expectedHash: agents!.hash,
      stamp,
    });
  }, content);
/**
 * Otto's AGENTS.md becomes `content` with no read first: on `instructions=unknownlanded` the
 * fixture stores a save as it comes, and the next read waits for `release`.
 */
const landOn = (page: Page, content: string) =>
  page.evaluate(async (content) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const { gatewayId, target } = fixture.getState().connection;
    await fixture.invoke({
      type: "writeBotInstruction",
      botId: "otto",
      name: "AGENTS.md",
      content,
      expectedHash: "0".repeat(64),
      stamp: { gatewayId, target },
    });
  }, content);
/** Let the read that waits after a save with its answer lost go. */
const release = async (page: Page) => {
  await page.waitForFunction(() => "releaseInstructionsCheck" in window);
  await page.evaluate(async () => {
    const held = window as unknown as { releaseInstructionsCheck?: () => Promise<void> };
    const run = held.releaseInstructionsCheck!;
    delete held.releaseInstructionsCheck;
    await run();
  });
};
const writes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent
      .filter((each) => each.type === "writeBotInstruction")
      .map((each) => ({ ...each })),
  );
const agentsField = (page: Page) => page.getByRole("textbox", { name: "Edit AGENTS.md" });
const saveButton = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
const status = (page: Page) => page.getByTestId("instructions-AGENTS.md").getByRole("status");
const saved = (page: Page) => expect(status(page)).toHaveText("Saved");
const lostAnswer = (page: Page) =>
  page.getByTestId("instructions-AGENTS.md").getByText("Clawtrate couldn't read AGENTS.md back");
const instructionsTab = (page: Page) => page.getByRole("tab", { name: /^Instructions/ });
/** Put the file in, then show the Instructions tab, which reads it. */
const openWith = async (page: Page, content: string, query = ADMIN) => {
  await openFixture(page, query, "dark");
  await putAgents(page, content);
  await instructionsTab(page).click();
  await expect(page.getByRole("tabpanel", { name: /^Instructions/ })).toBeVisible();
};

test.describe("bot instructions behaviour: Clawtrate's section as the file has it", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-040: an AGENTS.md with Windows line breaks: the field holds only the bot's text, and Save sends the section with its own line breaks", async ({
    page,
  }) => {
    await openWith(page, crlf(`${GUIDES_SECTION}\n${RULES}`));
    // A text field gives its text back with "\n" line breaks.
    await expect(agentsField(page)).toHaveValue(RULES);
    const before = (await writes(page)).length;
    await agentsField(page).fill("# How you work\n\nKeep answers short.\n");
    await saveButton(page).click();
    await saved(page);
    const sent = (await writes(page)).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.content).toBe(
      `${crlf(GUIDES_SECTION)}\r\n# How you work\n\nKeep answers short.\n`,
    );
    await expect(agentsField(page)).toHaveValue("# How you work\n\nKeep answers short.\n");
  });

  test("F-040: a marker line the person wrote below Clawtrate's section stays in the field, and Save keeps the section as read", async ({
    page,
  }) => {
    const mine = `${RULES}\n<!-- clawtrate:guides end -->\nQuote it like that.\n`;
    await openWith(page, `${GUIDES_SECTION}\n${mine}`);
    await expect(agentsField(page)).toHaveValue(mine);
    const before = (await writes(page)).length;
    await agentsField(page).fill(`${mine}Thanks.\n`);
    await saveButton(page).click();
    await saved(page);
    const [sent] = (await writes(page)).slice(before);
    expect(sent!.content).toBe(`${GUIDES_SECTION}\n${mine}Thanks.\n`);
  });

  test("F-040: a guide-only AGENTS.md that ends on its end marker: Save puts a line break and a blank line before the new text", async ({
    page,
  }) => {
    const guide = GUIDES_SECTION.slice(0, -1);
    await openWith(page, guide);
    await expect(agentsField(page)).toHaveValue("");
    const before = (await writes(page)).length;
    await agentsField(page).fill("Keep answers short.\n");
    await saveButton(page).click();
    await saved(page);
    const [sent] = (await writes(page)).slice(before);
    expect(sent!.content).toBe(`${guide}\n\nKeep answers short.\n`);
    // Read back, the section is still Clawtrate's, out of the field.
    await expect(agentsField(page)).toHaveValue("Keep answers short.\n");
  });

  test("F-040: after a lost answer, Check again finds the text sent after a section that ended on its end marker, and says saved", async ({
    page,
  }) => {
    // Every save lands with its answer lost, and the read after it waits to be let go.
    await openWith(page, GUIDES_SECTION.slice(0, -1), `${ADMIN}&instructions=unknownlanded`);
    await release(page);
    await expect(agentsField(page)).toHaveValue("");
    await agentsField(page).fill("Keep answers short.\n");
    await saveButton(page).click();
    const file = page.getByTestId("instructions-AGENTS.md");
    await expect(lostAnswer(page)).toBeVisible();
    await file.getByRole("button", { name: "Check again" }).click();
    await release(page);
    await saved(page);
    await expect(page.getByTestId("instructions-changed-AGENTS.md")).toHaveCount(0);
    await expect(agentsField(page)).toHaveValue("Keep answers short.\n");
  });

  test("F-040: after a lost answer, Check again doesn't take a file too long to edit that starts with the text sent as the save, and the text typed stays", async ({
    page,
  }) => {
    const v1 = PUBLISHED_SECTIONS.find((each) => each.version === 1)!.section;
    const guide = `${v1}\n`;
    // With version 1's section, the whole file sent is as long as a too-long file's preview.
    const typed = `${`# How you work\n\n${"Keep each answer short. ".repeat(40)}`.slice(0, 4_000 - guide.length - 1)}\n`;
    expect(guide.length + typed.length).toBe(4_000);
    await openWith(page, `${guide}${RULES}`, `${ADMIN}&instructions=unknownlanded`);
    await release(page);
    await expect(agentsField(page)).toHaveValue(RULES);
    await agentsField(page).fill(typed);
    await saveButton(page).click();
    const file = page.getByTestId("instructions-AGENTS.md");
    await expect(lostAnswer(page)).toBeVisible();
    // Then the file grows past the edit bound, starting with exactly what was sent.
    await landOn(page, `${guide}${typed}${"Keep each answer short.\n".repeat(3_000)}`);
    await file.getByRole("button", { name: "Check again" }).click();
    await release(page);
    await expect(page.getByTestId("instructions-changed-AGENTS.md")).toBeVisible();
    await expect(status(page)).toHaveCount(0);
    await expect(agentsField(page)).toHaveCount(0);
    // The text typed is kept, and is back in the field once the file can be edited again.
    await page.getByRole("tab", { name: "Details" }).click();
    await expect(page.getByRole("tab", { name: "Instructions, unsaved changes" })).toBeVisible();
    await landOn(page, `${guide}${RULES}`);
    await instructionsTab(page).click();
    await release(page);
    await expect(agentsField(page)).toHaveValue(typed);
  });
});
