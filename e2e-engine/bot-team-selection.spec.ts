// The settings page must refer to the chat that opened it, even when the same lead
// runs two similar teams. A separate viewer gives us each team's recorded chat key.
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer, stampOf, type Viewer } from "./viewer.ts";

async function team(viewer: Viewer, leadBotId: string, helper: string, name: string) {
  const { teamId } = await viewer.call<{ teamId: string }>({
    type: "createBotTeam",
    team: {
      name,
      goal: "Check the order.",
      example: "Check the second line.",
      route: "lead",
      leadBotId,
      members: [leadBotId, helper].map((botId) => ({ botId, role: "" })),
    },
    stamp: stampOf(viewer),
  });
  const { key } = await viewer.call<{ key: string }>({
    type: "openBotTeamChat",
    teamId,
    stamp: stampOf(viewer),
  });
  return { name, teamId, key };
}

async function settingsFromChat(page: Page) {
  await page.getByTestId("team-heading").click();
  await page.getByTestId("who-can-see").getByRole("button", { name: "Bot teams" }).click();
  return page.getByTestId("bot-teams");
}

async function checkTrip(page: Page, example: boolean) {
  const host = await startRecordingEngine();
  const viewer = await openViewer(host.url);
  try {
    const lead = await seedBot(host.url, "Pip");
    const helper = await seedBot(host.url, "June");
    const one = await team(viewer, lead, helper, "Orders north");
    const two = await team(viewer, lead, helper, "Orders south");
    const byId = [one, two];
    // The second team can be listed before its chat. Capture the original
    // task set only once both exact opening receipts have reached this viewer.
    await expect
      .poll(() => {
        const { botTeams, tasksByBot } = viewer.state();
        return byId.map(({ teamId, key }) => [
          botTeams?.find((team) => team.id === teamId)?.chatKey,
          tasksByBot[lead]?.find((task) => task.key === key)?.key,
        ]);
      })
      .toEqual(byId.map(({ key }) => [key, key]));
    expect(viewer.state().botTeams).toHaveLength(2);
    const targetIndex = example ? 0 : 1;
    const targetId = viewer.state().botTeams![targetIndex]!.id;
    const target = byId.find((item) => item.teamId === targetId)!;
    const bystander = target === one ? two : one;
    expect(bystander.key).not.toBe(target.key);
    const saved = viewer
      .state()
      .tasksByBot[lead]!.map((task) => task.key)
      .sort();
    await page.goto(host.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Pip(,|$)/ })
      .click();
    const tasks = page.getByRole("list", { name: "Pip's tasks" });
    const open = async (name: string) => {
      await tasks.getByRole("button", { name: new RegExp("^" + name) }).click();
      await expect(page.getByTestId("team-heading")).toContainText(name);
    };
    const draft = page.getByTestId("composer-input");
    await open(bystander.name);
    await draft.fill("Keep the first draft here.");
    await open(target.name);
    await draft.fill("Keep my separate instructions.");
    const settings = await settingsFromChat(page);
    await expect(settings.locator("#sp-team-name")).toHaveText(target.name);
    await settings.getByTestId(example ? "try-in-chat" : "open-team-chat").click();
    await expect(settings).toHaveCount(0);
    await expect(page.getByTestId("team-heading")).toContainText(target.name);
    const message = example
      ? "Keep my separate instructions.\n\nCheck the second line."
      : "Keep my separate instructions.";
    await expect(draft).toHaveValue(message);
    if (example) {
      await (await settingsFromChat(page)).getByTestId("try-in-chat").click();
      await expect(settings).toHaveCount(0);
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue(message);
    }
    await open(bystander.name);
    await expect(draft).toHaveValue("Keep the first draft here.");
    await open(target.name);
    await expect(draft).toHaveValue(message);
    expect(
      viewer
        .state()
        .tasksByBot[lead]!.map((task) => task.key)
        .sort(),
    ).toEqual(saved);
    for (const entry of byId) {
      expect(viewer.state().botTeams!.find(({ id }) => id === entry.teamId)?.chatKey).toBe(
        entry.key,
      );
    }
    expect(host.turns).toEqual([]);
  } finally {
    viewer.close();
    await host.stop();
  }
}

test("#6517: a team chat opens its own settings and returns with both teams' drafts intact", async ({
  page,
}) => {
  await checkTrip(page, false);
});

test("#4746: trying the same example twice keeps a team's existing words and one copy of the example", async ({
  page,
}) => {
  await checkTrip(page, true);
});
