// Settings › Skills on the engine (#4321): the skills bots share and each bot's own, one skill's
// page with its bots and its text, the question about a bot that has its own of that name, what a
// bot changed for itself, and a new skill. The skills are made up (apps/desktop/src/fixture/skills.ts); the fixture shares, turns on
// and refuses as the engine does.
import { SKILL_NEEDS_CHECK } from "../packages/core/src/index.ts";
import { olderEngine } from "./feature-update-helpers.ts";
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

/** An engine's bots: none is a gateway's own. */
const BOTS = ["clawtrate-main-bot", "marlow", "otto", "pip", "quartermaster"];
type Shown = {
  clawtrateFixture: Fixture & {
    invoke(command: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
};

async function openSkills(
  page: Page,
  theme: Theme,
  skills = "shared",
  { bots = BOTS, older = false } = {},
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&skills=${skills}`,
    theme,
  );
  await page.evaluate(
    ([ids, before]) => {
      (window as unknown as Shown).clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.filter((bot) => ids.includes(bot.id)),
        // An engine from before a bot's own skill could give way.
        ...(before && { connection: { ...state.connection, libraryOwn: false } }),
      }));
    },
    [bots, older] as const,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Skills", exact: true }).click();
  const skillsPage = page.getByTestId("skills-page");
  await expect(skillsPage).toBeVisible();
  await expect(skillsPage.getByRole("status")).toHaveCount(0);
  return skillsPage;
}

/** A bot's row on a skill's page. */
const botRow = (page: Page, name: string) =>
  page.getByTestId("skill-bots").locator(".sp-row", { hasText: name });
/** The title row's heading: the page's, or the open skill's. */
const heading = (page: Page) => page.locator("#b-section-title");

for (const size of SIZES.filter((each) => each.phone || each.name === "1440"))
  for (const theme of THEMES)
    test.describe(`a skill that didn't reach a bot ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });

      test("#4860: the bot's row says why a skill didn't reach it, whole, also with a long name", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme, "left");
        await page.evaluate(() => {
          (window as unknown as Shown).clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) =>
              bot.id === "quartermaster"
                ? { ...bot, name: "Quartermaster of the Family Calendar and the Errands" }
                : bot,
            ),
          }));
        });
        await skills.getByRole("button", { name: /^tide-table/u }).click();
        for (const name of ["Otto", "Quartermaster of the Family Calendar"]) {
          const line = botRow(page, name).locator(".sp-line");
          await expect(line).toContainText("The next run tries again.");
          await expect(line).not.toContainText("Used from the next run that starts on its own.");
          const cut = await line.evaluate(
            (each) =>
              each.scrollWidth > each.clientWidth || each.scrollHeight > each.clientHeight + 1,
          );
          expect(cut, "the sentence is whole").toBe(false);
        }
        await picture(page, `settings-page-skills-left-${theme}-${size.name}.png`);
      });
    });

for (const size of SIZES.filter((each) => each.phone || each.name === "1440"))
  test.describe(`failed skill removals in Settings at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("#8666: a checked deletion of a shared skill can lead the owner to Updates without deleting it", async ({
      page,
    }) => {
      const skills = await openSkills(page, "dark");
      await olderEngine(page, "deleteSharedSkill", SKILL_NEEDS_CHECK);
      await skills
        .getByRole("group", { name: "Shared" })
        .getByRole("button", { name: /^trip-costs/u })
        .click();
      await skills.getByRole("button", { name: "Delete skill" }).click();
      const ask = page.getByRole("alertdialog", { name: "Delete trip-costs?" });
      await ask.getByRole("button", { name: "Delete" }).click();
      const alert = ask.getByRole("alert");
      const view = alert.getByRole("button", { name: "View engine updates" });
      await expect(view).toBeVisible();
      await settle(page);
      await expect(alert).toHaveScreenshot(`shared-skill-remove-needed-dark-${size.name}.png`);
      await view.click();
      await expect(ask).toBeHidden();
      await expect(settingsPage(page).getByTestId("updates-computers")).toContainText("9.1.0");
    });

    test("#2112: Skills names the bot that kept a copy after Off and Delete", async ({ page }) => {
      const skills = await openSkills(page, "dark", "removal");
      const deleted = skills.getByTestId("skills-deleted");
      await deleted.locator("summary").click();
      const tide = skills.getByRole("button", { name: /^tide-table/u });
      const check = async (row: Locator, outcome: string) => {
        await expect(row).toContainText("Otto");
        const line = row.locator(".sp-line");
        await expect(line).toContainText(`the bot ${outcome}. The next run tries again.`);
        expect(
          await line.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
          ),
        ).toBe(true);
      };
      await check(tide, "can still use it");
      await check(
        deleted.locator(".sp-row", { hasText: "trip-costs" }),
        "may still be able to use it",
      );
      await picture(page, `settings-page-skills-removal-dark-${size.name}.png`);
      await tide.click();
      const row = botRow(page, "Otto");
      await check(row, "can still use it");
      await expect(row).not.toContainText("Off from the next run that starts on its own.");
      await row.scrollIntoViewIfNeeded();
      await picture(page, `settings-page-skills-removal-bot-dark-${size.name}.png`);
    });
  });

for (const size of SIZES.filter((each) => each.phone || each.name === "1440"))
  test.describe(`bots' own skills that wait in Settings at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("#2112: a skill's page and Deleted say which bot's own skill is still in its archive, and why", async ({
      page,
    }) => {
      const skills = await openSkills(page, "dark", "waiting");
      const deleted = skills.getByTestId("skills-deleted");
      await deleted.locator("summary").click();
      const harbor = deleted.locator(".sp-row", { hasText: "harbor-guide" });
      await expect(harbor).toContainText("Otto The bot's own skill is still in its archive");
      await picture(page, `settings-page-skills-waiting-dark-${size.name}.png`);
      const open = (name: RegExp) => skills.getByRole("button", { name }).first().click();
      await open(/^trip-costs/u);
      // On for the bot and up to date, under another name than its own had.
      await expect(botRow(page, "Marlow").locator(".sp-line")).toContainText(
        "holiday-costs: The bot's own skill is still in its archive. The bot's next run tries to put it back.",
      );
      await page.getByRole("button", { name: "Back to Skills" }).click();
      await open(/^tide-table/u);
      const line = botRow(page, "Otto").locator(".sp-line");
      await expect(line).toContainText("Has its own tide-table.");
      await expect(line).toContainText("Codex doesn't see the newer skill now.");
      await expect(botRow(page, "Quartermaster")).not.toContainText("archive");
      expect(
        await line.evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        ),
      ).toBe(true);
      await line.scrollIntoViewIfNeeded();
      await picture(page, `settings-page-skills-waiting-bot-dark-${size.name}.png`);
    });
  });

/** Tall enough for a whole page. */
const WIDE = { ...SIZES[0]!, height: 1300 };

for (const size of SIZES.filter((each) => each.phone).concat(WIDE)) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`Settings › Skills ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `settings-page-skills-${state}-${theme}-${size.name}.png`;

      test("#4321: lists the skills bots share and each bot's own, and finds one by its bot", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme);
        const shared = skills.getByRole("group", { name: "Shared" });
        await expect(shared.getByRole("button", { name: /^trip-costs/u })).toContainText(
          "Marlow changed its own",
        );
        const colour = (part: Locator) => part.evaluate((each) => getComputedStyle(each).color);
        const title = await colour(shared.locator(".sp-title").first());
        expect(
          await colour(shared.getByText("Marlow changed its own")),
          "what asks for a look isn't muted",
        ).toBe(title);
        await expect(
          skills.getByRole("button", { name: /^packing-list/u }),
          "the same one on two bots is one row",
        ).toHaveCount(1);
        await picture(page, name("list"));
        await skills.getByRole("searchbox", { name: "Find a skill" }).fill("otto");
        await expect(skills.getByRole("button", { name: /^backup-check/u })).toBeVisible();
        await expect(skills.getByRole("button", { name: /^proofread/u })).toHaveCount(0);
      });

      if (size.phone)
        test("#4321: whose a skill is stands beside its name, or whole on a line of its own", async ({
          page,
        }) => {
          const skills = await openSkills(page, theme);
          await page.evaluate(() => {
            (window as unknown as Shown).clawtrateFixture.setState((state) => ({
              ...state,
              bots: state.bots.map((bot) =>
                bot.id === "quartermaster"
                  ? { ...bot, name: "Quartermaster of the Family Calendar and the Errands" }
                  : bot,
              ),
            }));
          });
          /** The name and whose it is in a row: the owner beside it, and all of it in sight. */
          const placed = (row: string) =>
            skills.getByRole("button", { name: new RegExp(`^${row}`, "u") }).evaluate((button) => {
              const [name, whose] = [".sp-title", ".sk-whose"].map((part) =>
                button.querySelector<HTMLElement>(part)!,
              );
              const [title, owner] = [name!, whose!].map((each) => each.getBoundingClientRect());
              return {
                beside: owner!.top < title!.bottom,
                whole:
                  whose!.scrollWidth <= whose!.clientWidth &&
                  owner!.right <= button.getBoundingClientRect().right,
              };
            });
          await expect(skills.getByRole("button", { name: /^birthday-list/u })).toContainText(
            "Quartermaster of the Family Calendar and the Errands's own",
          );
          expect(await placed("birthday-list")).toEqual({ beside: false, whole: true });
          expect(await placed("backup-check")).toEqual({ beside: true, whole: true });
          await picture(page, name("long-name"));
        });

      test("#4321: a skill's page shows its bots and what it says, and an edit says whom it reaches", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme);
        await skills
          .getByRole("button", { name: /^trip-costs/u })
          .first()
          .click();
        await expect(heading(page)).toHaveText("trip-costs");
        await expect(heading(page)).toBeFocused();
        await expect(skills.getByRole("switch", { name: "Juniper" })).toHaveAccessibleDescription(
          "research",
        );
        await expect(skills.getByRole("switch", { name: "Marlow" })).toHaveAccessibleDescription(
          "Follows its own changes.",
        );
        await expect(page.getByTestId("skill-says")).toContainText("scripts/convert.py");
        await picture(page, name("skill"));
        await skills.getByRole("button", { name: "Edit trip-costs" }).click();
        await skills.getByRole("textbox", { name: "Instructions" }).fill("Read every receipt.");
        await skills.getByTestId("skill-edit").scrollIntoViewIfNeeded();
        await picture(page, name("edit"));
        await skills.getByRole("button", { name: "Save" }).click();
        await expect(page.getByTestId("skill-says")).toContainText("Read every receipt.");
        await skills.getByRole("button", { name: "Undo" }).click();
        await expect(page.getByTestId("skill-says")).toContainText("scripts/convert.py");
      });

      test("#4321: a skill changed elsewhere during an edit is shown beside what was typed, which stays through a visit to the list", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme);
        const open = () =>
          skills
            .getByRole("button", { name: /^tide-table/u })
            .first()
            .click();
        await open();
        await skills.getByRole("button", { name: "Edit tide-table" }).click();
        const field = skills.getByRole("textbox", { name: "Instructions" });
        await field.fill("Ask which harbor, then which day.");
        await page.evaluate(async () => {
          const { clawtrateFixture: engine } = window as unknown as Shown;
          const skill = { skillId: "tide-table" };
          const { versionId, description } = await engine.invoke({
            type: "readSharedSkill",
            ...skill,
          });
          const text = "Ask which harbor. Give the times in local time.";
          await engine.invoke({
            type: "saveSharedSkill",
            ...{ ...skill, versionId, description, text },
          });
        });
        await page.getByRole("button", { name: "Back to Skills" }).click();
        await open();
        await expect(page.getByTestId("skill-since")).toContainText("local time");
        await expect(field).toHaveValue("Ask which harbor, then which day.");
        await skills.getByTestId("skill-edit").scrollIntoViewIfNeeded();
        await picture(page, name("since"));
        await skills.getByRole("button", { name: "Save" }).click();
        await expect(page.getByTestId("skill-says")).toContainText("then which day");
        await skills.getByRole("button", { name: "Undo" }).click();
        await expect(page.getByTestId("skill-says")).toContainText("local time");
      });

      test("#4321: a bot with its own skill of the name is asked about, with what's different beside it, and Undo gives it back", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme);
        await skills
          .getByRole("button", { name: /^trip-costs/u })
          .first()
          .click();
        const pip = skills.getByRole("switch", { name: "Pip" });
        await pip.click();
        const ask = page.getByRole("dialog", { name: "Which trip-costs should Pip use?" });
        await expect(ask.getByRole("button", { name: "Keep Pip's own" })).toBeFocused();
        await picture(page, name("ask"));
        await page.keyboard.press("Escape");
        await expect(ask).toHaveCount(0);
        await expect(pip).toBeFocused();
        await expect(pip).toHaveAttribute("aria-checked", "false");

        await pip.click();
        await ask.getByRole("button", { name: "See what's different" }).click();
        await expect(heading(page)).toHaveText("What's different");
        await expect(heading(page)).toBeFocused();
        await expect(page.getByTestId("skill-diff")).toContainText("round to whole euros");
        await picture(page, name("ask-different"));
        await page.getByRole("button", { name: "Use the shared one" }).click();
        await expect(pip).toBeFocused();
        await expect(pip).toHaveAttribute("aria-checked", "true");
        await expect(skills).toContainText(
          "Pip uses the shared one from the next run that starts on its own.",
        );
        await skills.getByRole("button", { name: "Undo" }).click();
        await expect(heading(page)).toBeFocused();
        await expect(pip).toHaveAttribute("aria-checked", "false");
        await expect(botRow(page, "Pip")).toContainText("Has its own trip-costs.");
      });

      test("#4321: what a bot changed for itself is shown line by line, used for every bot and undone", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme);
        await skills
          .getByRole("button", { name: /^trip-costs/u })
          .first()
          .click();
        const see = skills.getByRole("button", { name: "See what's different: Marlow" });
        await see.click();
        const diff = page.getByTestId("skill-diff");
        await expect(diff).toContainText("Never guess.");
        await expect(diff).toContainText("scripts/convert.py, a script it can run");
        await picture(page, name("different"));
        await page.getByRole("button", { name: "Back to trip-costs" }).click();
        await expect(see).toBeFocused();

        await see.click();
        await page.getByRole("button", { name: "Use for every bot" }).click();
        await expect(heading(page)).toHaveText("trip-costs");
        await expect(heading(page)).toBeFocused();
        await expect(see).toHaveCount(0);
        await expect(page.getByTestId("skill-says")).toContainText("Never guess.");
        await picture(page, name("used"));
        await skills.getByRole("button", { name: "Undo" }).click();
        await expect(see).toBeVisible();
        await expect(page.getByTestId("skill-says")).not.toContainText("Never guess.");
      });

      test("#4321: in an engine from before, a bot with its own skill of the name keeps it: the page says so, and opens its skills", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme, "shared", { older: true });
        await skills
          .getByRole("button", { name: /^trip-costs/u })
          .first()
          .click();
        const pip = skills.getByRole("switch", { name: "Pip" });
        await expect(botRow(page, "Pip")).toContainText("Has its own trip-costs.");
        await pip.click();
        await expect(skills.getByRole("alert")).toContainText(
          "Pip already has its own skill named trip-costs. A bot can have only one skill of that name.",
        );
        await expect(pip).toHaveAttribute("aria-checked", "false");
        await picture(page, name("own-name"));
        await skills.getByRole("button", { name: "Open Pip's skills" }).click();
        await expect(settingsPage(page)).toHaveCount(0);
        const its = page.getByTestId("bot-settings").getByTestId("bot-skills");
        await expect(its.getByRole("button", { name: /^trip-costs/u })).toBeVisible();
        await expect(its.getByRole("heading", { name: "Skills" })).toBeFocused();
      });

      test("#4321: turning a bot's own skill on for another bot shares it", async ({ page }) => {
        const skills = await openSkills(page, theme, "own");
        await picture(page, name("own"));
        await skills.getByRole("button", { name: /^proofread/u }).click();
        await expect(page.getByTestId("skill-says")).toBeVisible();
        await expect(botRow(page, "Marlow").locator(".sp-line")).toHaveText("editing");
        await picture(page, name("owner"));
        await skills.getByRole("switch", { name: "Otto" }).click();
        await expect(skills.getByRole("switch", { name: "Marlow" })).toHaveAttribute(
          "aria-checked",
          "true",
        );
        await expect(botRow(page, "Otto")).toContainText(
          "Used from the next run that starts on its own.",
        );
        await page.getByRole("button", { name: "Back to Skills" }).click();
        await expect(
          skills
            .getByRole("group", { name: "Shared" })
            .getByRole("button", { name: /^proofread/u }),
        ).toBeFocused();
      });

      test("#4321: the same skill on two bots is joined from its row, and Undo parts them", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme, "own");
        const join = skills.getByRole("button", {
          name: "Join packing-list on Juniper and Pip",
        });
        await join.click();
        const shared = skills.getByRole("group", { name: "Shared" });
        await expect(shared.getByRole("button", { name: /^packing-list/u })).toBeFocused();
        await expect(skills).toContainText("Juniper and Pip follow one packing-list now.");
        await skills.getByRole("button", { name: "Undo" }).click();
        await expect(join).toBeVisible();
        await expect(shared).toHaveCount(0);
      });

      test("#4321: Delete says what goes, and the skill comes back by Undo or from Deleted", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme);
        const row = skills
          .getByRole("group", { name: "Shared" })
          .getByRole("button", { name: /^trip-costs/u });
        await row.click();
        await skills.getByRole("button", { name: "Delete skill" }).click();
        const ask = page.getByRole("alertdialog", { name: "Delete trip-costs?" });
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("delete"));
        await ask.getByRole("button", { name: "Delete" }).click();
        await expect(heading(page)).toHaveText("Skills");
        await expect(heading(page)).toBeFocused();
        await expect(skills).toContainText("Deleted trip-costs.");
        await skills.getByRole("button", { name: "Undo" }).click();
        await row.click();
        await skills.getByRole("button", { name: "Delete skill" }).click();
        await ask.getByRole("button", { name: "Delete" }).click();
        await skills.getByTestId("skills-deleted").locator("summary").click();
        const back = skills.getByRole("button", { name: "Bring back trip-costs" });
        await back.scrollIntoViewIfNeeded();
        await picture(page, name("deleted"));
        await back.click();
        await expect(row).toBeFocused();
        await expect(skills).toContainText("trip-costs is back on Juniper and Marlow.");
      });

      test("#4321: a new skill is written here, and its page asks for its bots", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme, "none");
        await expect(skills).toContainText("No skills yet.");
        await page.getByRole("button", { name: "New skill" }).click();
        const field = skills.getByRole("textbox", { name: "Name" });
        await expect(field).toBeFocused();
        await field.fill("tide table");
        await expect(skills.getByRole("alert")).toBeVisible();
        await field.fill("tide-table");
        await skills.getByRole("textbox", { name: "When to use it" }).fill("Reads a tide table");
        await skills.getByRole("textbox", { name: "Instructions" }).fill("Ask which harbor.");
        await picture(page, name("new"));
        await skills.getByRole("button", { name: "Add skill" }).click();
        await expect(heading(page)).toHaveText("tide-table");
        await expect(skills).toContainText("Turn on a bot and it follows this text.");
        await expect(skills.getByRole("switch").first()).toBeFocused();
      });

      test("#4321: with one bot there is one plain list, and no bots to choose", async ({
        page,
      }) => {
        const skills = await openSkills(page, theme, "own", { bots: ["marlow"] });
        await expect(skills.getByRole("group")).toHaveCount(0);
        await picture(page, name("one-bot"));
        await skills.getByRole("button", { name: /^proofread/u }).click();
        await expect(page.getByTestId("skill-says")).toBeVisible();
        await expect(skills.getByRole("switch")).toHaveCount(0);
      });
    });
  }
}
