// A team's lead that asks first is let work on its own from Set roles, and back from the team's page
// (#6490), against a real engine of this file's own with scripted agents: the job it hands a
// helper, each writing a real file, ends with nothing asked, also after the engine starts again.
import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenSessionInput, ScriptStep } from "../packages/agents/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer, type Viewer } from "./viewer.ts";

const OWN = "Work on its own";
const ASK = "Ask me first";

/** A file really written in the bot's folder; a session opened to ask waits for a yes first. */
function writes({ cwd, permissionMode }: OpenSessionInput, name: string): ScriptStep {
  const write = () => writeFileSync(join(cwd, name), `${name} by hand\n`);
  if (permissionMode !== "ask") {
    write();
    return {
      type: "work",
      id: name,
      kind: "file_change",
      title: `Write ${name}`,
      status: "completed",
    };
  }
  return {
    ...{ type: "ask", id: name, kind: "approval", prompt: `Write ${name}` },
    options: [
      { id: "accept", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    reply: (answer) => {
      if ("optionId" in answer && answer.optionId === "accept") write();
      return "";
    },
  };
}

let dir: string;
let own: RecordingEngine;
let viewer: Viewer;
const start = async () => {
  own = await startRecordingEngine({
    dir,
    answer: (_text, _opened, words, session) => {
      const [, trip] = /^Plan the trip to (\w+)$/.exec(words) ?? [];
      if (trip !== undefined)
        return [
          {
            ...{ type: "tool", id: "ask-june", tool: "message_bot" },
            input: { bot: "June", message: `Pack for ${trip}` },
          },
          writes(session, `${trip}-plan.md`),
          { type: "say", pieces: [`${trip} is planned.`] },
        ];
      const [, packed] = /^Pack for (\w+)$/.exec(words) ?? [];
      if (packed === undefined) return undefined;
      return [
        writes(session, `${packed}-packing.md`),
        { type: "say", pieces: [`Packed for ${packed}.`] },
      ];
    },
  });
  viewer = await openViewer(own.url);
};
const stop = async () => {
  viewer?.close();
  await own?.stop();
};
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "lead-permission-"));
  await start();
});
test.afterAll(async () => {
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

/** What every approval the engine ever kept asked, whoever asked it; read once the engine stopped. */
function approvals(): string[] {
  const db = new DatabaseSync(join(dir, "engine", "record.sqlite"), { readOnly: true });
  try {
    return db
      .prepare("SELECT prompt FROM requests WHERE kind = 'approval' ORDER BY created_at")
      .all()
      .map(({ prompt }) => String(prompt));
  } finally {
    db.close();
  }
}
const file = (botId: string, name: string) => join(own.home, "bots", botId, name);

async function openTeams(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name: "Bot teams", exact: true })
    .click();
  return page.getByTestId("settings");
}
async function plan(page: Page, trip: string) {
  await page.getByTestId("settings").getByTestId("open-team-chat").click();
  await page.getByTestId("composer-input").fill(`Plan the trip to ${trip}`);
  await page.getByTestId("composer-input").press("Enter");
}

test("#6490: a lead let work on its own in Set roles hands a job to a helper with no approval, after a restart too, and asks again once set back", async ({
  page,
}) => {
  const pip = await seedBot(own.url, "Pip");
  const june = await seedBot(own.url, "June", "full");
  const kept = () => viewer.state().bots.find((bot) => bot.id === pip)?.permissions;
  const waiting = page.locator('[data-testid="approval-card"][data-state="pending"]');
  await page.goto(own.url);
  await expect(page.getByTestId("bot-list")).toContainText("June");

  // Making the team gives the lead nothing: it asks before it messages the helper.
  let settings = await openTeams(page);
  await settings.getByTestId("new-team").click();
  const sheet = page.getByTestId("bot-team-sheet");
  await sheet.getByLabel("Team name").fill("Trips");
  await sheet.getByRole("checkbox", { name: "Pip" }).check();
  await sheet.getByRole("checkbox", { name: "June" }).check();
  await sheet.getByRole("button", { name: "Set roles" }).click();
  await expect(sheet.getByRole("radio", { name: ASK })).toBeChecked();
  await sheet.getByRole("button", { name: "Create team" }).click();
  await expect(settings.getByText("2 bots · Pip leads")).toBeVisible();
  expect(kept()).toBe("ask");
  await plan(page, "Porto");
  await expect(waiting).toContainText("June");
  expect(existsSync(file(june, "Porto-packing.md"))).toBe(false);
  await waiting.getByRole("button", { name: "Deny" }).click();
  await expect(waiting).toContainText("Write Porto-plan.md");
  await waiting.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByTestId("transcript")).toContainText("Porto is planned.");
  expect(existsSync(file(june, "Porto-packing.md"))).toBe(false);
  expect(existsSync(file(pip, "Porto-plan.md"))).toBe(false);

  // Let work on its own, in the middle of writing a role.
  settings = await openTeams(page);
  await settings.getByTestId("edit-team").click();
  await sheet.getByRole("button", { name: "Set roles" }).click();
  await sheet.getByRole("textbox", { name: "June" }).fill("Packs the bags");
  await sheet.getByRole("radio", { name: OWN }).click();
  const question = page.getByTestId("confirm");
  await expect(question).toContainText("in every task, not just this team");
  await expect(question).toContainText("edit files and run commands without asking you");
  expect(kept()).toBe("ask");
  await question.getByRole("button", { name: OWN }).click();
  await expect(sheet.getByRole("radio", { name: OWN })).toBeChecked();
  await expect.poll(kept).toBe("full");
  await expect(sheet.getByRole("textbox", { name: "June" })).toHaveValue("Packs the bags");
  await sheet.getByRole("button", { name: "Save changes" }).click();
  await expect(settings.getByTestId("team-roles")).toContainText("Packs the bags");

  const planned = async (trip: string) => {
    await plan(page, trip);
    await expect(page.getByTestId("transcript")).toContainText(`${trip} is planned.`);
    expect(readFileSync(file(june, `${trip}-packing.md`), "utf8")).toContain(trip);
    expect(readFileSync(file(pip, `${trip}-plan.md`), "utf8")).toContain(trip);
    await expect(waiting).toHaveCount(0);
  };
  await planned("Lisbon");

  await stop();
  const porto = ["Message June: Pack for Porto", "Write Porto-plan.md"];
  expect(approvals()).toEqual(porto);
  await start();
  await page.goto(own.url);
  await expect(page.getByTestId("bot-list")).toContainText("June");
  settings = await openTeams(page);
  await expect(settings.getByRole("radio", { name: OWN })).toBeChecked();
  await planned("Madrid");

  // Set back on the team's page, it asks before the message again.
  settings = await openTeams(page);
  await settings.getByRole("radio", { name: ASK }).click();
  await question.getByRole("button", { name: ASK }).click();
  await expect(settings.getByRole("radio", { name: ASK })).toBeChecked();
  await expect.poll(kept).toBe("ask");
  await plan(page, "Seville");
  await expect(waiting).toContainText("June");
  expect(existsSync(file(june, "Seville-packing.md"))).toBe(false);
  await stop();
  expect(approvals()).toEqual([...porto, "Message June: Pack for Seville"]);
});
