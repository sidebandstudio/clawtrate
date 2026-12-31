// A bot team's chat in the real app, against a real engine of this file's own with scripted agents
// (#4322): the lead asks two helpers, one of them asks the person for an approval and then a
// question, both answered in the lead's chat, live and after a reload; and Stop there ends the lead,
// the helper at work and the one that waits.
import { expect, test, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer, type Viewer } from "./viewer.ts";

const asks = (id: string, bot: string, message: string): ScriptStep => ({
  ...{ type: "tool", id, tool: "message_bot" },
  input: { bot, message },
});
const approval = (id: string): ScriptStep => ({
  ...{ type: "ask", id, kind: "approval", prompt: "sort listings.csv" },
  options: [
    { id: "accept", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  action: { kind: "command", command: "sort listings.csv", exact: true },
});

let own: RecordingEngine;
let viewer: Viewer;
const bots: Record<string, string> = {};

test.beforeAll(async () => {
  own = await startRecordingEngine({
    answer: (_text, _opened, words) => {
      if (words.includes("Read the listings"))
        return [
          approval("w1"),
          {
            ...{ type: "ask", id: "q1", kind: "question", prompt: "Which part of town?" },
            options: [
              { id: "north", label: "The north" },
              { id: "south", label: "The south" },
            ],
          },
          { type: "say", pieces: ["Two flats in the north."] },
        ];
      if (words.includes("Read them again")) return [approval("w2")];
      if (words.includes("Book the visits")) return [{ type: "pause", ms: 1 }];
      if (words.includes("Find a flat"))
        return [
          asks("a1", "June", "Read the listings"),
          { type: "say", pieces: ["June is on it."] },
        ];
      if (words.includes("Look once more"))
        return [
          asks("b1", "June", "Read them again"),
          asks("b2", "Otto", "Book the visits"),
          { type: "pause", ms: 1 },
        ];
      return undefined;
    },
  });
  viewer = await openViewer(own.url);
  for (const name of ["Pip", "June", "Otto"]) bots[name] = await seedBot(own.url, name, "full");
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

const stamp = () => {
  const { gatewayId, target } = viewer.state().connection;
  return { gatewayId, target };
};
const card = (page: Page, bot: string, nth: number) =>
  page
    .getByTestId("messaged-card")
    .filter({ has: page.getByText(bot, { exact: true }) })
    .nth(nth);
const say = async (page: Page, text: string) => {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-input").press("Enter");
};

test("#4322: a team's chat names the team, takes a helper's approval and question in place, and stops everyone at once", async ({
  page,
}) => {
  const { teamId } = await viewer.call<{ teamId: string }>({
    type: "createBotTeam",
    team: {
      ...{ name: "Homes", goal: "Find a flat.", example: "", leadBotId: bots.Pip!, route: "lead" },
      members: ["Pip", "June", "Otto"].map((name) => ({ botId: bots[name]!, role: "" })),
    },
    stamp: stamp(),
  });
  const { key } = await viewer.call<{ key: string }>({
    ...{ type: "openBotTeamChat", teamId, stamp: stamp() },
  });

  // It stands under its lead in the sidebar, with the chosen team name.
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip(,|$)/ })
    .and(page.getByTestId("bot"))
    .click();
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .getByRole("button", { name: "Homes", exact: true })
    .click();
  await expect(page.getByTestId("team-heading")).toHaveAccessibleName(
    "Homes, Pip leads. Who can see this?",
  );

  await say(page, "Find a flat");
  const asked = page.getByTestId("approval-card");
  await expect(asked).toHaveCount(1);
  await expect(card(page, "June", 0)).toHaveAttribute("open", "");
  await expect(asked.getByRole("heading")).toHaveText("June wants to run a command");
  // Needs you has it once.
  const waits = () =>
    Object.values(viewer.state().tasksByBot)
      .flat()
      .filter((task) => task?.waitingFor);
  expect(waits()).toHaveLength(1);
  await asked.locator('[data-decision="allow-once"]').click();

  // The next thing June asks is there too, and still after a reload.
  await expect(card(page, "June", 0)).toContainText("Which part of town?");
  await expect(asked).toHaveCount(0);
  await page.reload();
  await expect(card(page, "June", 0)).toContainText("Which part of town?");
  await card(page, "June", 0).getByRole("button", { name: "The north" }).click();
  await expect(card(page, "June", 0)).toContainText("Replied");
  await expect.poll(waits).toEqual([]);

  await say(page, "Look once more");
  await expect(card(page, "June", 1)).toHaveAttribute("open", "");
  await expect(asked).toHaveCount(1);
  await expect.poll(() => own.waiting()).toBe(2);
  await page.getByRole("button", { name: "Stop everyone in Homes" }).click();
  await expect(asked).toHaveCount(0);
  await expect(card(page, "June", 1)).not.toHaveAttribute("open");
  await expect(page.getByTestId("stopped-with")).toHaveText("Also stopped: June and Otto.");
  await expect(page.getByTestId("stop")).toHaveCount(0);
  const task = () => viewer.state().tasksByBot[bots.Pip!]?.find((each) => each.key === key);
  await expect.poll(() => task()?.teamChat?.atWork).toBe(false);
  const atWork = () =>
    Object.values(viewer.state().tasksByBot)
      .flat()
      .filter((each) => ["running", "queued", "waiting"].includes(each!.status));
  await expect.poll(atWork).toEqual([]);

  // #6796: a new team name is the chat's too, and a name typed for the chat stays.
  const rename = async (name: string) => {
    const { revision, goal, example, route, members } = viewer
      .state()
      .botTeams!.find((team) => team.id === teamId)!;
    const words = { name, goal: goal ?? "", example: example ?? "" };
    const team = { ...words, leadBotId: bots.Pip!, route, members };
    await viewer.call({ type: "updateBotTeam", teamId, revision, team, stamp: stamp() });
    const named = () => viewer.state().botTeams!.find((each) => each.id === teamId)!.name;
    await expect.poll(named).toBe(name);
  };
  const row = page.locator(`[data-testid="task"][data-key="${key}"] .task-title`);
  const title = page.getByTestId("team-heading").locator(".title-pill-name");
  for (const name of ["Flats", "Homes"]) {
    await rename(name);
    await expect(row).toHaveText(name);
    await expect(title).toHaveText(name);
  }
  await viewer.call({ type: "renameTask", key, label: "Friday visits", stamp: stamp() });
  await expect(title).toHaveText("Friday visits");
  await rename("Flats");
  await expect(row).toHaveText("Friday visits");
  await expect(title).toHaveText("Friday visits");
});
