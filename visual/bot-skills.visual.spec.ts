// A bot's skills in its Settings on the engine (#3651), at 1440 and at phone width, light and dark:
// the Skills group after More and before Manage, its own skills and its agent program's, each
// saying whose it is; Add skill's page; a skill's page with its description, its text to edit,
// Save and Remove; and Remove's Undo. The fixture's engine keeps the skills in memory
// (apps/desktop/src/fixture/skills.ts); its agent program's skills are added here, as reported.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { SKILL_NEEDS_CHECK } from "../packages/core/src/index.ts";
import { olderEngine } from "./feature-update-helpers.ts";
import { test, type Locator, type Page } from "@playwright/test";
import { holdFrames, onEngine, releaseFrames } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=on`;

/** The agent program's skills, as its agent reported them; null: not reported yet. */
async function agentReports(page: Page, agent: { name: string; description: string }[] | null) {
  await page.evaluate((agent) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const answer = await invoke(command);
      return command.type === "listBotSkills" ? { ...(answer as object), agent } : answer;
    };
  }, agent);
}

/** Otto asks before changes, or doesn't, and its list of skills is read again. */
async function asksFirst(page: Page, asks: boolean) {
  await page.evaluate((asks) => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    fixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) =>
        bot.id === "otto"
          ? { ...bot, permissions: asks ? "ask" : "full", commandsRev: (bot.commandsRev ?? 0) + 1 }
          : bot,
      ),
    }));
  }, asks);
}

/**
 * Otto asks before changes, and its engine looks for the skills it works without until the answer
 * given here: names, or null for a look that fails. Each answer is of a look of its own.
 */
async function unusedSkills(page: Page) {
  await page.evaluate(() => {
    const shown = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      looked?: (names: string[] | null) => void;
    };
    const invoke = shown.clawtrateFixture.invoke.bind(shown.clawtrateFixture);
    shown.clawtrateFixture.invoke = (command) =>
      command.type !== "listUnusedSkills"
        ? invoke(command)
        : new Promise((done, fail) => {
            shown.looked = (names) => (names ? done({ names }) : fail(new Error("No answer.")));
          });
  });
  let first = true;
  await asksFirst(page, true);
  return async (names: string[] | null) => {
    if (!first) await asksFirst(page, true);
    first = false;
    await page.waitForFunction(() => "looked" in window);
    await page.evaluate((names) => {
      const shown = window as unknown as { looked?: (names: string[] | null) => void };
      shown.looked!(names);
      delete shown.looked;
    }, names);
  };
}

const skillsOf = (page: Page) => page.getByTestId("bot-skills");

const skillSizes = SIZES.filter((each) => each.name === "1440" || each.phone);

for (const size of skillSizes)
  for (const theme of THEMES)
    test.describe(`bot skills ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#5249: Back from a skill with a quote in its name returns to its row, and one that ends in a space is told apart", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await page.evaluate(() => {
          type Named = { name?: string };
          const { clawtrateFixture: fixture } = window as unknown as {
            clawtrateFixture: {
              invoke(command: { type: string } & Named): Promise<unknown>;
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          };
          const invoke = fixture.invoke.bind(fixture);
          const names = ["Ada's notes", "tide", "tide "];
          fixture.invoke = async (command) => {
            if (command.type === "listBotSkills")
              return { own: names.map((name) => ({ name, editable: true })), agent: null };
            if (command.type !== "readBotSkill") return invoke(command);
            const { name } = command;
            return { name, description: "", text: "Steps.", hash: "a".repeat(64), editable: true };
          };
          // The list is read again once the bot's agent reports another one.
          fixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) => ({ ...bot, commandsRev: (bot.commandsRev ?? 0) + 1 })),
          }));
        });
        const rows = skillsOf(page).locator(".b-row-main > span");
        await expect(rows).toHaveText(["Ada's notes", "tide", "\u201ctide \u201d"]);
        const row = skillsOf(page).getByRole("button", { name: "Ada's notes" });
        await row.click();
        const skill = page.getByTestId("skill-page");
        await expect(skill.getByRole("heading", { name: "Ada's notes" })).toBeVisible();
        await skill.getByRole("button", { name: "Back to settings" }).click();
        await expect(row).toBeFocused();
      });

      test("#5080: a skill the bot works without while it asks first says so in its row and on its page, once the engine has looked", async ({
        page,
      }) => {
        await openFixture(page, `${PANE}&skills=own`, theme);
        await onEngine(page);
        const answer = await unusedSkills(page);
        const row = skillsOf(page).getByRole("button", { name: /^disk-report/ });
        const line = skillsOf(page).getByText("Not used while Otto asks first.");
        // The list stands before the look has ended.
        await expect(row).toBeVisible();
        await expect(line).toHaveCount(0);
        await answer(["disk-report", "gone"]);
        await expect(row).toContainText("Not used while Otto asks first.");
        await expect(line).toHaveCount(1);
        await skillsOf(page).scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(skillsOf(page)).toHaveScreenshot(
          `bot-skills-unused-${theme}-${size.name}.png`,
        );
        // As far from the row's lower edge as the line of "Messages from other bots".
        const below = (row: Locator, line: Locator) =>
          Promise.all(
            [row, line].map((each) => each.evaluate((at) => at.getBoundingClientRect().bottom)),
          ).then(([edge, text]) => edge! - text!);
        const messages = page.getByTestId("bot-messages");
        expect(await below(row, line)).toBeCloseTo(
          await below(messages, messages.getByTestId("bot-messages-line")),
          0,
        );
        // Its page says the same, at the top; another skill's doesn't.
        const skill = page.getByTestId("skill-page");
        await row.click();
        await expect(skill.getByText("Not used while Otto asks first.")).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(skill).toHaveScreenshot(`bot-skills-unused-page-${theme}-${size.name}.png`);
        await skill.getByRole("button", { name: "Back to settings" }).click();
        await skillsOf(page)
          .getByRole("button", { name: /^backup-check/ })
          .click();
        await expect(skill.getByRole("textbox", { name: "Instructions" })).toBeVisible();
        await expect(skill.getByText("Not used while")).toHaveCount(0);
        await skill.getByRole("button", { name: "Back to settings" }).click();
        // A look that fails says nothing.
        await answer(null);
        await expect(line).toHaveCount(0);
        await expect(row).toBeVisible();
        await expect(skillsOf(page).getByRole("alert")).toHaveCount(0);
        await answer(["disk-report"]);
        await expect(line).toHaveCount(1);
        await asksFirst(page, false);
        await expect(line).toHaveCount(0);
      });

      test("#3651: Skills sits after More and before Manage, the bot's own skills and its agent's each saying whose, and a new skill opens on its page", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await agentReports(page, [
          { name: "pdf", description: "Read and fill in PDF files" },
          { name: "review", description: "Review a change before it lands" },
        ]);
        const settings = page.getByRole("region", { name: "Bot settings" });
        const headings = await settings
          .getByRole("heading", { level: 3 })
          .evaluateAll((all) => all.map((each) => each.textContent));
        expect(headings.slice(headings.indexOf("More"))).toEqual(["More", "Skills", "Manage"]);

        await skillsOf(page).getByRole("button", { name: "Add skill" }).click();
        const add = page.getByTestId("skill-add");
        await expect(add.getByRole("textbox", { name: "Name" })).toBeFocused();
        await add.getByRole("textbox", { name: "Name" }).fill("tide-table");
        await add
          .getByRole("textbox", { name: "Description" })
          .fill("Read the harbour's tide table");
        await add
          .getByRole("textbox", { name: "Instructions" })
          .fill("1. Open the tide table.\n2. Say when the next high tide is.");
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`bot-skills-add-${theme}-${size.name}.png`);

        await add.getByRole("button", { name: "Add skill" }).click();
        const skill = page.getByTestId("skill-page");
        await expect(skill.getByRole("heading", { name: "tide-table" })).toBeVisible();
        await expect(skill.getByRole("textbox", { name: "Description" })).toHaveValue(
          "Read the harbour's tide table",
        );
        await expect(skill.getByRole("textbox", { name: "Instructions" })).toHaveValue(
          "1. Open the tide table.\n2. Say when the next high tide is.\n",
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`bot-skills-page-${theme}-${size.name}.png`);

        await skill.getByRole("button", { name: "Back to settings" }).click();
        const rows = skillsOf(page);
        await expect(rows.getByRole("button", { name: /^tide-table/ })).toContainText("Otto's own");
        await expect(rows.locator("[data-skill-source='agent']")).toHaveText([
          /^pdf.*Codex's own$/,
          /^review.*Codex's own$/,
        ]);
        await expect(rows.getByRole("button", { name: /^(pdf|review)/ })).toHaveCount(0);
        await rows.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`bot-skills-section-${theme}-${size.name}.png`);
      });

      test("#3651: Remove archives one of the bot's own skills with Undo, which puts it back, and before the agent has reported the group says so", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await agentReports(page, null);
        await skillsOf(page).getByRole("button", { name: "Add skill" }).click();
        const add = page.getByTestId("skill-add");
        await add.getByRole("textbox", { name: "Name" }).fill("tide-table");
        await add.getByRole("textbox", { name: "Description" }).fill("Tides");
        await add.getByRole("button", { name: "Add skill" }).click();
        const skill = page.getByTestId("skill-page");
        await skill.getByRole("button", { name: "Back to settings" }).click();
        // Read again, before its agent has reported a list: the bot's own skill, and the group says so.
        await expect(skillsOf(page)).toContainText(
          "Codex hasn't listed its skills yet. They show here after Otto's next run.",
        );
        await skillsOf(page)
          .getByRole("button", { name: /^tide-table/ })
          .click();

        const text = skill.getByRole("textbox", { name: "Instructions" });
        await expect(skill.getByRole("button", { name: "Save" })).toBeDisabled();
        await text.fill("Read the tides.");
        await skill.getByRole("button", { name: "Save" }).click();
        await expect(skill.getByRole("button", { name: "Save" })).toBeDisabled();
        await expect(text).toHaveValue("Read the tides.\n");

        await skill.getByRole("button", { name: "Remove" }).click();
        const removed = skillsOf(page)
          .getByRole("status")
          .filter({ hasText: "Removed tide-table" });
        await expect(removed).toContainText("Removed tide-table. It's in Otto's archive.");
        await expect(skillsOf(page).getByRole("button", { name: /^tide-table/ })).toHaveCount(0);
        await removed.getByRole("button", { name: "Undo" }).click();
        await expect(skillsOf(page).getByRole("button", { name: /^tide-table/ })).toBeVisible();
        await expect(removed).toHaveCount(0);
      });
    });

for (const size of skillSizes)
  for (const theme of THEMES)
    test.describe(`a shared skill that didn't reach the bot ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4860: the bot's own page lists a shared skill that didn't reach it, and why", async ({
        page,
      }) => {
        await openFixture(page, `${PANE}&skills=left`, theme);
        await onEngine(page);
        const row = skillsOf(page).locator(".b-row", { hasText: "tide-table" });
        await expect(row).toContainText("The next run tries again.");
        await expect(row).toContainText("Shared");
        await expect(
          skillsOf(page).getByRole("button", {
            name: /^backup-check This bot has its own skill .* Otto's own$/,
          }),
        ).toBeVisible();
        // Whole in its row: neither the sentence nor whose the skill is runs past the list's edge.
        const past = await skillsOf(page)
          .locator(".facts")
          .evaluate((list) => {
            const edge = list.getBoundingClientRect().right;
            return [...list.querySelectorAll("*")].filter(
              (each) => each.getBoundingClientRect().right > edge + 1,
            ).length;
          });
        expect(past).toBe(0);
        await skillsOf(page).scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(skillsOf(page)).toHaveScreenshot(`bot-skills-left-${theme}-${size.name}.png`);
      });
    });

for (const size of skillSizes)
  test.describe(`shared skills with the same name at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#2112: one shared skill row shows both warnings when another skill takes the old name", async ({
      page,
    }) => {
      await openFixture(page, PANE, "dark");
      await onEngine(page);
      const warnings = [
        "Clawtrate can't write to this bot's skills folder, so this skill isn't up to date there. The next run tries again.",
        "This bot has its own skill with this name. Rename or remove it to get the shared one.",
      ];
      // The renamed copy still occupies its old name. Both answers use that name on the bot page.
      await page.evaluate((warnings) => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type !== "listBotSkills") return invoke(command);
          const name = "tide-table";
          return {
            own: [{ name, editable: true, shared: true }],
            agent: [],
            left: warnings.map((why) => ({ name, why })),
          };
        };
      }, warnings);
      await asksFirst(page, false);
      const skills = skillsOf(page);
      const row = skills.getByRole("button", { name: /^tide-table/ });
      await expect(skills.getByText("tide-table", { exact: true })).toHaveCount(1);
      await expect(row.locator("small")).toHaveText(warnings);
      await expect(row.getByText("Shared", { exact: true })).toBeVisible();
      await skills.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      expect(
        await row.evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        ),
      ).toBe(true);
      await expect(skills).toHaveScreenshot(`bot-skills-same-name-dark-${size.name}.png`);
    });
  });

for (const size of skillSizes)
  test.describe(`failed skill removals at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#8666: a bot editor without computer access sees why Remove must wait and keeps the skill", async ({
      page,
    }) => {
      await openFixture(page, `${PANE}&skills=own`, "dark");
      await onEngine(page);
      await olderEngine(page, "removeBotSkill", SKILL_NEEDS_CHECK, false);
      await skillsOf(page)
        .getByRole("button", { name: /^disk-report/ })
        .click();
      const skill = page.getByTestId("skill-page");
      await skill.getByRole("button", { name: "Remove" }).click();
      const alert = skill.getByRole("alert");
      await expect(alert).toContainText("The engine on this Mac needs an update");
      await expect(alert.getByRole("button")).toHaveCount(0);
      await expect(skill.getByRole("textbox", { name: "Instructions" })).toBeVisible();
      await settle(page);
      await expect(alert).toHaveScreenshot(`skill-remove-needed-dark-${size.name}.png`);
    });

    test("#2112: the bot's skill rows show failed removals after Off and Delete", async ({
      page,
    }) => {
      await openFixture(page, `${PANE}&skills=removal`, "dark");
      await onEngine(page);
      const skills = skillsOf(page);
      for (const [name, outcome] of [
        ["tide-table", "can still use it"],
        ["trip-costs", "may still be able to use it"],
      ] as const) {
        const row = skills.locator(`button[data-bs="skill-${name}"]`);
        await expect(row).toContainText("Shared");
        await expect(row.locator("small")).toContainText(
          `the bot ${outcome}. The next run tries again.`,
        );
        expect(
          await row.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
          ),
        ).toBe(true);
      }
      await skills.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(skills).toHaveScreenshot(`bot-skills-removal-dark-${size.name}.png`);
    });
  });

for (const size of skillSizes)
  test.describe(`a bot's own skills that wait at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#2112: each of the bot's own skills still in its archive has a row that says why, also beside a newer one of its name", async ({
      page,
    }) => {
      await openFixture(page, `${PANE}&skills=waiting`, "dark");
      await onEngine(page);
      const skills = skillsOf(page);
      await expect(skills.locator('button[data-bs="skill-tide-table"] small')).toHaveCount(0);
      const rows = skills.locator('[data-skill-source="archive"]');
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText("Codex doesn't see the newer skill now.");
      await expect(rows.last()).toContainText("can't check .claude/skills in the bot's folder.");
      for (const row of await rows.all()) {
        await expect(row).toContainText("The bot's own skill is still in its archive");
        await expect(row).toContainText("Otto's own");
        await expect(row.getByRole("button")).toHaveCount(0);
        expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await skills.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(skills).toHaveScreenshot(`bot-skills-waiting-dark-${size.name}.png`);
    });
  });

for (const size of skillSizes)
  test.describe(`new skill at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#3702: a late frame leaves typing in the chosen skill field", async ({ page }) => {
      await openFixture(page, PANE, "dark");
      await onEngine(page);
      await holdFrames(page);
      await skillsOf(page).getByRole("button", { name: "Add skill" }).click();
      const add = page.getByTestId("skill-add");
      const name = add.getByRole("textbox", { name: "Name" });
      const description = add.getByRole("textbox", { name: "Description" });
      await expect(name).toBeFocused();
      await name.fill("tide-table");
      await description.focus();
      await releaseFrames(page);
      await page.keyboard.type("Read the tides");
      await expect(description).toBeFocused();
      await expect(description).toHaveValue("Read the tides");
      await expect(name).toHaveValue("tide-table");
      await expect(add).toHaveScreenshot(`bot-skills-typing-${size.name}.png`);
    });
  });

for (const size of skillSizes)
  test.describe(`a skill being changed at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5912: a change to a skill is there after Back, with Cancel, and beside what the skill says once that changed", async ({
      page,
    }) => {
      await openFixture(page, `${PANE}&skills=own`, "dark");
      await onEngine(page);
      const row = skillsOf(page).getByRole("button", { name: /^disk-report/ });
      const skill = page.getByTestId("skill-page");
      const text = skill.getByRole("textbox", { name: "Instructions" });
      await row.click();
      await expect(text).toHaveValue(/^List the ten largest folders\.\n?$/);
      await expect(skill.getByRole("button", { name: "Cancel" })).toHaveCount(0);
      await text.fill("List the five largest folders.");
      await skill.getByRole("button", { name: "Back to settings" }).click();
      await row.click();
      await expect(text).toHaveValue("List the five largest folders.");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(skill).toHaveScreenshot(`bot-skills-changed-dark-${size.name}.png`);

      await skill.getByRole("button", { name: "Back to settings" }).click();
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type !== "readBotSkill") return answer;
          return { ...(answer as object), text: "List every folder.", hash: "b".repeat(64) };
        };
      });
      await row.click();
      await expect(skill.getByTestId("skill-since")).toContainText("List every folder.");
      await expect(text).toHaveValue("List the five largest folders.");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(skill).toHaveScreenshot(`bot-skills-since-dark-${size.name}.png`);
      await skill.getByRole("button", { name: "Cancel" }).click();
      await expect(text).toHaveValue("List every folder.");
      await expect(text).toBeFocused();
    });
  });
