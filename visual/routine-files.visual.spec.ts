// The files a routine keeps, in its editor and on its page (#6571): the one its instruction names,
// with Remove, a choice between two of one name, one added from this computer, and one that is gone,
// to choose again. The same writes are checked against a real engine in
// packages/engine-client/test/routines.test.ts. The fixture's files are made up
// (apps/desktop/src/fixture/routines.ts).
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, picture, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

const KEEPS = "scene=main&routines=on&access=admin&routinefiles=on";
const view = (page: Page) => page.getByTestId("routines-view");
const editor = (page: Page) => page.getByTestId("routine-editor");
const files = (page: Page) => editor(page).getByTestId("files");
const uses = (page: Page) => files(page).getByRole("listitem");
const save = (page: Page) =>
  editor(page).getByRole("button", { name: /^(Save changes|Create routine)$/ });

async function open(page: Page, query: string) {
  await openFixture(page, query, "light");
  await onEngine(page);
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
}

async function newRoutine(page: Page, text: string, query = KEEPS) {
  await open(page, query);
  await view(page).getByTestId("new-routine").click();
  await editor(page).getByLabel("Name").fill("Daily stock");
  await editor(page).getByLabel("Instruction").fill(text);
}

/** The names and ids of the files in the last routine write of `type` the window sent. */
const sent = (page: Page, type: string) =>
  page.evaluate((type) => {
    type Sent = { type: string } & Record<"input" | "edit", { files?: { id: string }[] }>;
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: { sent: Sent[] } };
    const last = clawtrateFixture.sent.findLast((each) => each.type === type);
    return last ? ((last.input ?? last.edit).files ?? []).map(({ id }) => id) : null;
  }, type);

test.describe("1440", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.name === "1440")!,
      "light",
    ),
  );

  test("#6571: a new routine shows the file its words name, and each can be removed", async ({
    page,
  }) => {
    await newRoutine(page, "Count Delivery.xlsx and tell me the total.");
    await expect(uses(page)).toHaveText(["Uses Delivery.xlsxRemove"]);
    await files(page).getByRole("button", { name: "Remove Delivery.xlsx" }).click();
    await expect(uses(page)).toHaveCount(0);
    await files(page)
      .getByTestId("routine-file")
      .setInputFiles({
        name: "Stock.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("a,b"),
      });
    await expect(uses(page)).toHaveText(["Uses Stock.csvRemove"]);
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await sent(page, "createRoutine")).toHaveLength(1);
    await expect(view(page).getByTestId("routine-files")).toHaveText("Stock.csv");
  });

  test("#6571: two files of one name wait for the person's choice before a save", async ({
    page,
  }) => {
    await newRoutine(page, "Follow Plan.pdf.");
    const which = files(page).getByRole("group", { name: "Which Plan.pdf should it use?" });
    await expect(which.getByRole("button")).toHaveCount(3);
    await save(page).click();
    await expect(files(page)).toHaveAccessibleDescription("Choose which Plan.pdf to use.");
    expect(await sent(page, "createRoutine")).toBeNull();
    await which.getByRole("button", { name: /^From you/ }).click();
    await expect(which).toHaveCount(0);
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await sent(page, "createRoutine")).toEqual(["file-plan-1"]);
  });

  test("#6571: Save pressed before the files were found shows them first", async ({ page }) => {
    await newRoutine(page, "Count Delivery.xlsx.");
    await save(page).click();
    await expect(files(page)).toBeFocused();
    await expect(files(page)).toHaveAccessibleDescription(
      "Check the files it will use, then save.",
    );
    expect(await sent(page, "createRoutine")).toBeNull();
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await sent(page, "createRoutine")).toEqual(["file-delivery"]);
  });

  test("#6571: a file its bot can't run with says why beside it, until it is removed", async ({
    page,
  }) => {
    await newRoutine(page, "Send the total of Invoice.pdf.");
    const why =
      "This bot may have seen your Gmail, so it can't run on Free One. Choose another model.";
    await expect(files(page).getByText(why)).toHaveCount(1);
    await save(page).click();
    await expect(files(page)).toBeFocused();
    await expect(files(page)).toHaveAccessibleDescription(why);
    await expect(files(page).getByText(why)).toHaveCount(1);
    expect(await sent(page, "createRoutine")).toBeNull();
    await files(page).getByRole("button", { name: "Remove Invoice.pdf" }).click();
    await expect(files(page).getByText(why)).toHaveCount(0);
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await sent(page, "createRoutine")).toEqual([]);
  });

  test("#6571: a routine whose file is gone names it once, with one way to choose it again", async ({
    page,
  }) => {
    await open(page, KEEPS.replace("routinefiles=on", "routinefiles=lost"));
    const row = view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" });
    await row.locator(".r-row-main").click();
    await editor(page).getByRole("button", { name: "Runs and details" }).click();
    const state = view(page).getByTestId("routine-state");
    await expect(state).toContainText(
      "notes.csv is missing. This routine won't run until you choose it again.",
    );
    await state.getByRole("button", { name: "Choose again" }).click();
    await expect(files(page).getByRole("button", { name: "Choose notes.csv again" })).toBeFocused();
    const choosing = page.waitForEvent("filechooser");
    await files(page).getByRole("button", { name: "Choose notes.csv again" }).click();
    await (
      await choosing
    ).setFiles({ name: "notes.csv", mimeType: "text/csv", buffer: Buffer.from("a,b") });
    await expect(uses(page)).toHaveText(["Uses notes.csvRemove"]);
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await sent(page, "updateRoutine")).toHaveLength(1);
    await expect(state).not.toContainText("missing");
  });

  test("#6698: the editor and the page say a routine's files are loading, and name them once read", async ({
    page,
  }) => {
    await open(page, `${KEEPS}&routinehold=routine-digest`);
    const release = () =>
      page.evaluate(() =>
        (window as unknown as { releaseRoutineReads(): void }).releaseRoutineReads(),
      );
    const row = view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" });
    await row.locator(".r-row-main").click();
    await expect(files(page)).toContainText("Loading files…");
    await expect(save(page)).toBeDisabled();
    await release();
    await expect(uses(page)).toHaveText(["Uses notes.csvRemove"]);
    await expect(save(page)).toBeEnabled();
    await editor(page).getByRole("button", { name: "Runs and details" }).click();
    const kept = view(page).getByTestId("routine-files");
    await expect(kept).toHaveText("Loading files…");
    await release();
    await expect(kept).toHaveText("notes.csv");
  });

  test("#6698: files that can't be read are said so, and an edit saved then leaves them", async ({
    page,
  }) => {
    await open(page, `${KEEPS}&routinefail=routine-digest`);
    const row = view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" });
    await row.locator(".r-row-main").click();
    await expect(files(page)).toContainText(
      "Couldn't read the files. Clawtrate couldn't do this. Try again.",
    );
    await expect(files(page).getByRole("button", { name: "Try again" })).toBeVisible();
    // The routine's page reads the same.
    await editor(page).getByRole("button", { name: "Runs and details" }).click();
    await expect(view(page).getByTestId("routine-files")).toContainText(
      "Couldn't read the files. Clawtrate couldn't do this. Try again.",
    );
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await editor(page).getByLabel("Name").fill("Daily digest");
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    const edit = await page.evaluate(() => {
      type Sent = { type: string; edit: object };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: { sent: Sent[] } };
      return clawtrateFixture.sent.findLast((each) => each.type === "updateRoutine")!.edit;
    });
    expect(edit).toMatchObject({ name: "Daily digest", fileIds: [expect.any(String)] });
    expect(edit).not.toHaveProperty("files");
  });

  test("#6571: an engine that keeps no files is offered none", async ({ page }) => {
    await newRoutine(page, "Count Delivery.xlsx.", KEEPS.replace("&routinefiles=on", ""));
    await expect(files(page)).toHaveCount(0);
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await sent(page, "createRoutine")).toEqual([]);
  });
});

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Routine files at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6571: the choice between two files shows who provided each copy", async ({ page }) => {
      await openFixture(page, KEEPS);
      await onEngine(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      await view(page).getByTestId("new-routine").click();
      await editor(page).getByLabel("Name").fill("Daily stock");
      await editor(page).getByLabel("Instruction").fill("Follow Plan.pdf.");
      const which = files(page).getByRole("group", { name: "Which Plan.pdf should it use?" });
      await expect(which.getByRole("button")).toHaveCount(3);
      await which.scrollIntoViewIfNeeded();
      await picture(page, `routine-file-choice-dark-${size.name}.png`);
    });
  });
}
