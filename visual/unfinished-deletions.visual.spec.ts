// The permanent deletions that didn't finish, at the foot of Settings › General, against approved
// records at 1440 and at phone width, dark and light: a bot whose chats are still there, a file held
// open, one that can't be checked, the question before each that needs one, and the notice that says
// so as the app opens. What the engine answers is made up here.
import { test, type Page } from "@playwright/test";
import type { UnfinishedDeletion } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  THEMES,
} from "./fixture.ts";

const BOTS = "/Volumes/Work/clawtrate/bots/.removed";
const LEFT: UnfinishedDeletion[] = [
  { id: "ada-1", name: "Ada", botId: "ada", path: `${BOTS}/ada-1`, trash: true },
  {
    id: "2",
    name: "Quartermaster of the weekend sailing club",
    path: `${BOTS}/quartermaster-2`,
    filesLeft: "busy",
    triedAt: NOW.getTime() - 3_600_000,
  },
  {
    id: "3",
    name: "Iris",
    path: `${BOTS}/iris-3`,
    filesLeft: "changed",
    triedAt: NOW.getTime() - 86_400_000,
  },
  {
    ...{ id: "4", name: "Marlow", missing: "folder", filesLeft: "busy" },
    triedAt: NOW.getTime() - 86_400_000,
  },
];

type Fixture = { invoke(command: { type: string; id?: string }): Promise<unknown> };

/** What the engine has left, from the app's first read on; a file it holds stays held. */
const unfinished = (page: Page, given: UnfinishedDeletion[]) =>
  page.addInitScript((first) => {
    let left = first;
    let fixture: Fixture | undefined;
    Object.defineProperty(window, "clawtrateFixture", {
      configurable: true,
      enumerable: true,
      get: () => fixture,
      set(value: Fixture) {
        const invoke = value.invoke.bind(value);
        value.invoke = async (command) => {
          if (command.type === "listUnfinishedDeletions") return left;
          const held = left.find(({ id }) => id === command.id)?.filesLeft;
          if (command.type === "finishDeletion" && held !== undefined) return { filesLeft: held };
          if (command.type !== "finishDeletion" && command.type !== "dismissDeletion")
            return invoke(command);
          left = left.filter(({ id }) => id !== command.id);
          return command.type === "finishDeletion" ? { folder: "trash" } : undefined;
        };
        fixture = value;
      },
    });
  }, given);

for (const size of SIZES.filter((each) => each.name === "1440" || each.name === "phone"))
  for (const theme of THEMES)
    test.describe(`Unfinished deletions ${size.name} ${theme}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (what: string) => `unfinished-deletions-${what}-${theme}-${size.name}.png`;

      test("#6133: a notice says a deletion didn't finish and leads to its row, where Delete asks before the chats go", async ({
        page,
      }) => {
        await unfinished(page, LEFT.slice(0, 1));
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`,
          theme,
        );
        const notice = page.getByTestId("rail-notice");
        await expect(notice).toContainText("Clawtrate couldn't finish deleting Ada.");
        await picture(page, name("notice"));
        await notice.getByRole("button", { name: "See" }).click();
        const settings = page.getByTestId("settings");
        await expect(settings.locator("#b-section-title")).toHaveText("General");
        const group = settings.getByRole("group", { name: "Unfinished deletions" });
        await expect(group).toContainText("Its chats and files are still on");
        await group.getByRole("button", { name: "Delete" }).click();
        const question = page.getByRole("alertdialog", { name: "Delete Ada's chats and files?" });
        await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("sure"));
        await question.getByRole("button", { name: "Delete" }).click();
        await expect(question).toHaveCount(0);
        // What it was on has gone: the keyboard is on the heading, not back at the page's start.
        await expect(group).toContainText("Its folder is in the Trash on");
        await expect(group.getByRole("heading")).toBeFocused();
        await expect(group.getByRole("button")).toHaveCount(0);
        await picture(page, name("done"));
      });

      test("#6133: each unfinished deletion says what is still there, why, and where its folder is", async ({
        page,
      }) => {
        await unfinished(page, LEFT);
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`,
          theme,
        );
        await page.keyboard.press("ControlOrMeta+,");
        await settingsPage(page).getByRole("button", { name: "General", exact: true }).click();
        const group = page.getByRole("group", { name: "Unfinished deletions" });
        const rows = group.locator(".sp-row");
        await expect(rows).toHaveCount(LEFT.length);
        // Nothing is cut at its edge, however narrow the page.
        for (const row of await rows.all())
          expect(await row.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await group.scrollIntoViewIfNeeded();
        await picture(page, name("list"));
        await rows.nth(1).getByRole("button", { name: "Delete" }).click();
        await expect(rows.nth(1)).toContainText("It still couldn't be deleted.");
        await expect(rows.nth(1).getByRole("button", { name: "Delete" })).toBeFocused();
        await rows
          .nth(1)
          .getByRole("button", { name: /^About/ })
          .click();
        await expect(group.getByRole("note")).toContainText(`${BOTS}/quartermaster-2`);
        await group.scrollIntoViewIfNeeded();
        await picture(page, name("still"));
        await rows.nth(2).getByRole("button", { name: "Dismiss" }).click();
        await expect(page.getByRole("alertdialog")).toContainText("The folder stays on");
        await picture(page, name("unsure"));
        // Each press takes a row away, the last one the last row.
        await page.getByRole("alertdialog").getByRole("button", { name: "Dismiss" }).click();
        await expect(rows).toHaveCount(LEFT.length - 1);
        await expect(group.getByRole("heading")).toBeFocused();
        for (const next of ["Quartermaster", "Marlow"]) {
          const row = rows.filter({ hasText: next });
          await row.getByRole("button", { name: "Dismiss" }).click();
          await expect(row).toHaveCount(0);
          await expect(group.getByRole("heading")).toBeFocused();
        }
        await rows.first().getByRole("button", { name: "Dismiss" }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Dismiss" }).click();
        await expect(group).toContainText("Nothing is left to finish.");
        await expect(group.getByRole("heading")).toBeFocused();
      });
    });
