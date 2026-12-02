// A bot's instructions in its settings (F-040; #1474): an AGENTS.md whose Clawtrate guide section
// isn't laid out as Clawtrate writes it, but is still its intact one at the top: Windows line
// breaks, a marker line the person wrote further down, or a file that ends on its end marker. The
// field holds only the person's text, and Save sends the section's own bytes as read, then the
// text. Each file is put in the fixture with its own save, so the page reads it as any other.
import { test, type Page } from "@playwright/test";
import { GUIDES_SECTION } from "../packages/core/src/guides.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const ADMIN = `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=admin`;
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
const writes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent
      .filter((each) => each.type === "writeBotInstruction")
      .map((each) => ({ ...each })),
  );
const agentsField = (page: Page) => page.getByRole("textbox", { name: "How it works" });
const saveButton = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
const saved = (page: Page) =>
  expect(page.getByTestId("instructions-AGENTS.md").getByRole("status")).toHaveText(
    /^How it works: saved, read back at \d{1,2}:\d{2} (AM|PM)$/,
  );
/** Put the file in, open the page from the Instructions row, and wait for the field. */
const openWith = async (page: Page, content: string, query = ADMIN) => {
  await openFixture(page, query, "dark");
  await putAgents(page, content);
  await page.locator("[data-bs='instructions']").click();
  await expect(page.getByTestId("instructions-page")).toBeVisible();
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
    const release = async () => {
      await page.waitForFunction(() => "releaseInstructionsCheck" in window);
      await page.evaluate(async () => {
        const held = window as unknown as { releaseInstructionsCheck?: () => Promise<void> };
        const run = held.releaseInstructionsCheck!;
        delete held.releaseInstructionsCheck;
        await run();
      });
    };
    // Every save lands with its answer lost, and the read after it waits to be let go.
    await openWith(page, GUIDES_SECTION.slice(0, -1), `${ADMIN}&instructions=unknownlanded`);
    await release();
    await expect(agentsField(page)).toHaveValue("");
    await agentsField(page).fill("Keep answers short.\n");
    await saveButton(page).click();
    const file = page.getByTestId("instructions-AGENTS.md");
    await expect(file.getByText("How it works: couldn't check")).toBeVisible();
    await file.getByRole("button", { name: "Check again" }).click();
    await release();
    await saved(page);
    await expect(page.getByTestId("instructions-changed-AGENTS.md")).toHaveCount(0);
    await expect(agentsField(page)).toHaveValue("Keep answers short.\n");
  });
});
