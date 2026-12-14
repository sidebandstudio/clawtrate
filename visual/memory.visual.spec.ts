import { test, type Page } from "@playwright/test";
// A bot's memory on the engine. The fixture's memory is made up.
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

const PIP = "bot=pip&task=agent:pip:week";

async function openMemory(page: Page, bot: string, access: "read" | "admin") {
  await openFixture(page, `scene=main&${bot}&panel=open&tab=settings&access=${access}`);
  await onEngine(page);
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  return page.getByTestId("memory-page");
}

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size));

    test("F-211: a bot's memory is what it knows about you and what it remembers", async ({
      page,
    }) => {
      const memory = await openMemory(page, OTTO_DISK, "admin");
      await expect(
        memory.getByRole("heading", { name: "What Otto knows about you" }),
      ).toBeVisible();
      await expect(memory.getByRole("heading", { name: "What Otto remembers" })).toBeVisible();
      await expect(memory.getByText("Run the checks before opening a pull request.")).toBeVisible();
      await expect(memory.getByText(/\.md\b/)).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-items-${size.name}.png`);
    });

    test("F-211: a file holding only its template shows nothing saved yet", async ({ page }) => {
      const memory = await openMemory(page, PIP, "admin");
      await expect(memory.getByText("Nothing saved yet.")).toHaveCount(2);
      await expect(memory.getByText(/User Model|directive/)).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-empty-${size.name}.png`);
    });

    test("F-211: a connection that only reads sees the items and no controls", async ({ page }) => {
      const memory = await openMemory(page, OTTO_DISK, "read");
      await expect(memory.getByText("Run the checks before opening a pull request.")).toBeVisible();
      await expect(memory.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
      await expect(memory.getByRole("button", { name: /^Add/ })).toHaveCount(0);
      await expect(memory.getByRole("button", { name: /access/ })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-read-${size.name}.png`);
    });

    test("F-212: an admin can edit a stored memory item", async ({ page }) => {
      const memory = await openMemory(page, OTTO_DISK, "admin");
      const original = "Run the checks before opening a pull request.";
      await memory
        .getByRole("listitem")
        .filter({ hasText: original })
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      const editor = memory.getByLabel("Memory text");
      await expect(editor).toHaveValue(original);
      await expect(editor).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-edit-${size.name}.png`);
      await editor.fill("Run the checks before merging a pull request.");
      await memory.getByRole("button", { name: "Save memory" }).click();
      await expect(
        memory.getByText("Run the checks before merging a pull request.", { exact: true }),
      ).toBeVisible();
      await expect(
        memory.getByText("Keep meeting notes in Markdown.", { exact: true }),
      ).toBeVisible();
    });
  });
}

test("F-211: replacing the engine at the same address closes its note and reloads memory", async ({
  page,
}) => {
  const memory = await openMemory(page, OTTO_DISK, "admin");
  const note = memory.getByRole("button", { name: /^Saved / });
  await note.click();
  const text = memory.getByText("Discuss the next release at the weekly meeting.");
  await expect(text).toBeVisible();

  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: { connection: object }) => unknown): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "replacement-gateway" },
    }));
  });
  await expect(text).toHaveCount(0);
  await expect(note).toBeVisible();
  const listReads = await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { sent: Array<{ type: string }> };
    };
    return clawtrateFixture.sent.filter((command) => command.type === "listMemory").length;
  });
  expect(listReads).toBeGreaterThan(1);
});

test.describe("empty memory", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "1440")!,
      "dark",
    ),
  );
  test("an empty part is one card row: nothing saved yet, and its Add", async ({ page }) => {
    const memory = await openMemory(page, PIP, "admin");
    const empty = memory.locator(".m-empty");
    await expect(empty).toHaveCount(2);
    await expect(empty.first()).toContainText("Nothing saved yet.");
    await expect(empty.first().getByRole("button", { name: /^Add/ })).toBeVisible();
  });
});
