// A bot team's open chat in the real app, against a real engine of this file's own with scripted
// agents (#4322): a round with two helpers and the lead's closing answer, a message to one bot by
// "@", what a helper asks answered there and elsewhere, a helper that breaks and one that answers
// late, Stop, and the way from a chat through the lead to the team's open one.
import { expect, test, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer, stampOf, type Viewer } from "./viewer.ts";

const asks = (bot: string, message: string, wait = false): ScriptStep => ({
  ...{ type: "tool", id: `ask-${bot}`, tool: "message_bot" },
  input: { bot, message, ...(wait && { wait }) },
});
const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
const approval: ScriptStep = {
  ...{ type: "ask", id: "sort", kind: "approval", prompt: "sort visits.csv" },
  options: [
    { id: "accept", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  action: { kind: "command", command: "sort visits.csv", exact: true },
};
const held: ScriptStep = { type: "pause", ms: 1 };

/** What each bot does, by the words it is given: a person's, the lead's, or a helper's come back. */
const PLAYS: [words: string, plays: ScriptStep[]][] = [
  [
    "Is it worth a visit?",
    [asks("June", "When can we visit?"), asks("Otto", "Is the price fair?")],
  ],
  ["When can we visit?", [approval, say("Thursday at noon is free.")]],
  ["Is the price fair?", [say("The price is fair.")]],
  ["The price is fair.", []],
  ["Thursday at noon is free.", [say("Go on Thursday, and pay what they ask.")]],
  ["How many rooms?", [say("It has three rooms.")]],
  ["Ask June alone", [asks("June", "Count the windows")]],
  [
    "Count the windows",
    [{ type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } }],
  ],
  ["ended before it answered", [say("I don't have the windows yet.")]],
  ["Wait for June", [asks("June", "Measure the garden", true), say("I'll go on without June.")]],
  ["Measure the garden", [approval, say("The garden is 40 feet long.")]],
  ["Don't wait", [say("The rest is fine.")]],
  ["Look once more", [asks("June", "Read it again"), asks("Otto", "Book it"), held]],
  ["Read it again", [approval]],
  ["Book it", [held]],
];

let own: RecordingEngine;
let viewer: Viewer;
const bots: Record<string, string> = {};

test.beforeAll(async () => {
  own = await startRecordingEngine({
    answer: (_text, _opened, words) => PLAYS.find(([said]) => words.includes(said))?.[1],
  });
  viewer = await openViewer(own.url);
  // Wren is in no team.
  for (const name of ["Pip", "June", "Otto", "Wren"])
    bots[name] = await seedBot(own.url, name, "full");
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

/** A team of Pip, who leads, June and Otto, and a chat of it, open on the page. */
async function talk(page: Page, name: string, route: "open" | "lead" = "open") {
  const team = {
    ...{ name, goal: "Find a home.", example: "", leadBotId: bots.Pip!, route },
    members: ["Pip", "June", "Otto"].map((each) => ({ botId: bots[each]!, role: "" })),
  };
  const { teamId } = await viewer.call<{ teamId: string }>({
    ...{ type: "createBotTeam", team, stamp: stampOf(viewer) },
  });
  const { key } = await viewer.call<{ key: string }>({
    ...{ type: "openBotTeamChat", teamId, stamp: stampOf(viewer) },
  });
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip(,|$)/ })
    .and(page.getByTestId("bot"))
    .click();
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .locator(`[data-testid="task"][data-key="${key}"]`)
    .click();
  await expect(page.getByTestId("team-heading")).toContainText(name);
  return { teamId, key, team };
}

const box = (page: Page) => page.getByTestId("composer-input");
const write = async (page: Page, text: string) => {
  await box(page).fill(text);
  await box(page).press("Enter");
};
const said = (page: Page, bot: string) =>
  page.getByTestId("transcript").getByRole("article", { name: bot, exact: true });
const band = (page: Page) => page.getByTestId("team-band");
const waits = () =>
  Object.values(viewer.state().tasksByBot)
    .flat()
    .filter((task) => task?.waitingFor);

test("#4322: both helpers answer under their names, one after an approval given in the chat, and the lead closes with who answered", async ({
  page,
}) => {
  await talk(page, "Round");
  await write(page, "Is it worth a visit?");
  await expect(page.getByTestId("transcript")).toContainText("Pip asked June and Otto");
  await expect(said(page, "Otto")).toContainText("The price is fair.");
  await expect(band(page)).toContainText("June needs you. Otto has answered");
  // Needs you has it once.
  expect(waits()).toHaveLength(1);
  await said(page, "June").locator('[data-decision="allow-once"]').click();
  await expect(said(page, "June").last()).toContainText("Thursday at noon is free.");
  const closing = page.locator("[data-closing]");
  await expect(closing).toContainText("Go on Thursday, and pay what they ask.");
  await expect(closing.locator(".team-also button")).toHaveText(["June", "Otto"]);
  await expect(band(page)).toHaveCount(0);
  await expect(page.locator("[data-decision]")).toHaveCount(0);
  await expect.poll(waits).toEqual([]);

  // It is the engine's record: the same after a reload.
  const rows = await page.locator(".team-said, .team-asked").allTextContents();
  await page.reload();
  await expect(closing).toContainText("Go on Thursday");
  await expect(page.locator(".team-said, .team-asked")).toHaveText(rows);
});

test("#4322: an approval answered in another window is settled in the chat", async ({ page }) => {
  await talk(page, "Elsewhere");
  await write(page, "Is it worth a visit?");
  await expect(said(page, "June").getByTestId("approval-card")).toBeVisible();
  const [waiting] = waits();
  await viewer.call({ type: "openSession", key: waiting!.key });
  const asked = () => viewer.state().transcripts[waiting!.key]?.approvals.at(-1);
  await expect.poll(() => asked()?.status).toBe("pending");
  await viewer.call({
    ...{ type: "resolveApproval", key: waiting!.key, approvalId: asked()!.id },
    ...{ decision: "allow-once", expiresInDays: null },
  });
  await expect(page.locator("[data-closing]")).toContainText("Go on Thursday");
  await expect(page.locator("[data-decision]")).toHaveCount(0);
  await expect(said(page, "June").first()).toContainText("Allowed once");
});

test('#4322: a message to a bot by "@" goes to it alone, with what was said in the chat, and the lead does nothing', async ({
  page,
}) => {
  const { key } = await talk(page, "Named");
  await write(page, "Don't wait");
  await expect(said(page, "Pip")).toContainText("The rest is fine.");
  const before = own.turns.length;
  await box(page).focus();
  await page.keyboard.type("How many rooms? @ot");
  await expect(page.getByTestId("composer-menu-row").first()).toContainText("Only Otto answers");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hand-to")).toContainText("Only Otto answers.");
  await expect(page.getByTestId("send")).toHaveAccessibleName("Send to Otto");
  await page.keyboard.press("Enter");
  await expect(said(page, "Otto")).toContainText("It has three rooms.");
  const atWork = () =>
    viewer.state().tasksByBot[bots.Pip!]?.find((task) => task.key === key)?.teamChat?.atWork;
  await expect.poll(atWork).toBe(false);
  expect(own.turns).toHaveLength(before + 1);
  expect(own.turns.at(-1)).toContain("How many rooms?");
  expect(own.contexts.at(-1)).toContain("The rest is fine.");
  await expect(said(page, "Pip")).toHaveCount(1);
});

test('#6678 #6679: Through the lead, "@" marks a bot outside the team, and one chosen is named by the box and Send and gets that message alone', async ({
  page,
}) => {
  await talk(page, "Outside", "lead");
  await write(page, "Don't wait");
  await expect(page.getByTestId("transcript")).toContainText("The rest is fine.");
  await expect(page.getByTestId("stop")).toHaveCount(0);
  const before = own.turns.length;
  const goesTo = async (name: string) => {
    await expect(box(page)).toHaveAccessibleName(`Message ${name}`);
    await expect(page.getByTestId("send")).toHaveAccessibleName(`Send to ${name}`);
  };
  await goesTo("Pip");
  await box(page).focus();
  await page.keyboard.type("@");
  const row = (name: string) => page.getByTestId("composer-menu").locator(`[data-name="${name}"]`);
  await expect(row("Wren")).toContainText("Not in this team");
  await expect(row("June")).not.toContainText("Not in this team");
  await page.keyboard.type("wr");
  await expect(row("June")).toHaveCount(0);
  await expect(row("Wren")).toContainText("Not in this team");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hand-to")).toContainText("Wren isn't in this team.");
  await goesTo("Wren");
  await page.keyboard.type("How many rooms?");
  await goesTo("Wren");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("transcript")).toContainText("It has three rooms.");
  await goesTo("Pip");
  expect(own.turns).toHaveLength(before + 1);
  expect(own.turns.at(-1)).toContain("How many rooms?");
  expect(own.contexts.at(-1) ?? "").not.toContain("The rest is fine.");
});

test("#4322: a bot asked by name and stopped in its own task is said to be stopped, and never heard to have answered", async ({
  page,
}) => {
  await talk(page, "Stopped there");
  await box(page).focus();
  await page.keyboard.type("Read it again @ju");
  await expect(page.getByTestId("composer-menu-row").first()).toContainText("Only June answers");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(said(page, "June").getByTestId("approval-card")).toBeVisible();
  const [waiting] = waits();
  await viewer.call({ type: "openSession", key: waiting!.key });
  const run = () => viewer.state().transcripts[waiting!.key]?.runs.at(-1);
  await expect.poll(() => run()?.state).toBe("waiting");
  await viewer.call({ type: "stopRun", key: waiting!.key, runId: run()!.id });
  const words = "June's run for this message was stopped before it replied.";
  await expect(said(page, "June").last()).toContainText(words);
  await expect(page.getByTestId("announcer")).toHaveText(words);
  await expect(page.locator("[data-decision]")).toHaveCount(0);
  await expect(band(page)).toHaveCount(0);
});

test("#4322: a helper that breaks says so in its place, and the lead goes on", async ({ page }) => {
  await talk(page, "Broken");
  await write(page, "Ask June alone");
  await expect(said(page, "June")).toContainText("June couldn't finish this turn");
  await expect(said(page, "Pip")).toContainText("I don't have the windows yet.");
  // Nobody else answered: no box.
  await expect(page.locator("[data-closing]")).toHaveCount(0);
  await expect(band(page)).toHaveCount(0);
});

test("#4322: an answer after the lead went on says it is late, and to what", async ({ page }) => {
  await talk(page, "Late");
  await write(page, "Wait for June");
  await expect(said(page, "June").getByTestId("approval-card")).toBeVisible();
  await write(page, "Don't wait");
  await expect(said(page, "Pip").last()).toContainText("The rest is fine.");
  await said(page, "June").locator('[data-decision="allow-once"]').click();
  await expect(said(page, "June").last()).toContainText("The garden is 40 feet long.");
  await expect(said(page, "June").last()).toContainText(/Late, to what Pip asked at \d/);
});

test("#4322: Stop all ends the lead and both helpers, and the card says how it found each", async ({
  page,
}) => {
  await talk(page, "Stopped");
  await write(page, "Look once more");
  await expect(said(page, "June").getByTestId("approval-card")).toBeVisible();
  await expect.poll(() => own.waiting()).toBe(2);
  await page.getByRole("button", { name: "Stop everyone in Stopped" }).click();
  const card = page.getByTestId("team-stopped");
  await expect(card.getByRole("listitem")).toHaveText([
    /^PipStopped after /,
    /^JuneStopped while it waited for you\. Its request is closed$/,
    /^OttoStopped after /,
  ]);
  await expect(page.locator("[data-decision]")).toHaveCount(0);
  await expect(page.getByTestId("stop")).toHaveCount(0);
  await expect.poll(waits).toEqual([]);
  const atWork = () =>
    Object.values(viewer.state().tasksByBot)
      .flat()
      .filter((each) => ["running", "queued", "waiting"].includes(each!.status));
  await expect.poll(atWork).toEqual([]);
});

test("#4322: a team that changes to a Team chat keeps its old chat as it was, which leads to the new one", async ({
  page,
}) => {
  const { teamId, team, key } = await talk(page, "Changed", "lead");
  await write(page, "Don't wait");
  await expect(page.getByTestId("transcript")).toContainText("The rest is fine.");
  await expect(page.getByTestId("team-switched")).toHaveCount(0);
  const { revision } = viewer.state().botTeams!.find((each) => each.id === teamId)!;
  await viewer.call({
    ...{ type: "updateBotTeam", teamId, revision, team: { ...team, route: "open" } },
    stamp: stampOf(viewer),
  });
  const switched = page.getByTestId("team-switched");
  await expect(switched).toContainText(
    "Any bot on the team may see messages in the Team chat. It starts empty.",
  );
  await switched.getByRole("button", { name: "Open Team chat" }).click();
  await expect(page.getByTestId("team-first")).toContainText("Pip answers, or the bot you name");
  await expect(switched).toHaveCount(0);
  await write(page, "How many rooms?");
  await expect(said(page, "Pip")).toContainText("It has three rooms.");
  const chats = viewer
    .state()
    .tasksByBot[bots.Pip!]!.flatMap((task) =>
      task.teamChat?.teamId === teamId ? [[task.key === key, task.teamChat.route]] : [],
    );
  expect(chats).toHaveLength(2);
  expect(chats).toEqual(
    expect.arrayContaining([
      [true, "lead"],
      [false, "open"],
    ]),
  );
});

test("#8111: a paused helper waits through reload while another answers, then resumes the same request", async ({
  page,
}) => {
  await talk(page, "Visit plans");
  const settings = async () => {
    await page.getByTestId("team-heading").click();
    await page.getByTestId("who-can-see").getByRole("button", { name: "Bot teams" }).click();
    return page.getByTestId("team-roles");
  };
  const more = (await settings()).getByRole("button", { name: "More for Otto" });
  await more.press("Enter");
  const menu = page.getByRole("menu", { name: "More for Otto" });
  const pause = menu.getByRole("menuitem", { name: "Pause", exact: true });
  await expect(pause).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(pause).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await more.press("Space");
  await expect(pause).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  const resume = page.getByRole("button", { name: "Resume Otto in this team" });
  await expect(resume).toBeFocused();
  await page.getByTestId("open-team-chat").click();
  await expect(page.getByTestId("team-receives")).toContainText("Otto is paused");
  const before = own.turns.length;
  await box(page).focus();
  await page.keyboard.type("How many rooms? @ot");
  await expect(page.getByTestId("composer-menu-row").first()).toContainText("Only Otto answers");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("send")).toHaveAccessibleName("Send to Otto");
  await expect(page.getByTestId("hand-to")).toContainText(
    "Otto is paused. This message will wait.",
  );
  await page.keyboard.press("Enter");
  await expect(band(page)).toContainText("Otto is paused");
  await page.reload();
  await expect(page.getByTestId("team-receives")).toContainText("Otto is paused");
  await box(page).focus();
  await page.keyboard.type("How many rooms? @ju");
  await expect(page.getByTestId("composer-menu-row").first()).toContainText("Only June answers");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("send")).toHaveAccessibleName("Send to June");
  await page.keyboard.press("Enter");
  await expect(said(page, "June")).toContainText("It has three rooms.");
  expect(own.turns).toHaveLength(before + 1);
  await settings();
  await resume.press("Enter");
  await expect(more).toBeFocused();
  await page.getByTestId("open-team-chat").click();
  await expect(page.getByTestId("team-receives")).toHaveCount(0);
  await expect(said(page, "Otto")).toContainText("It has three rooms.");
  expect(own.turns).toHaveLength(before + 2);
});

test("#8111: through the lead a paused @ card stands still and the helper's own queue explains the wait", async ({
  page,
}) => {
  const { teamId } = await talk(page, "Through the lead", "lead");
  await viewer.call({
    type: "pauseBotTeamHelper",
    teamId,
    botId: bots.June!,
    revision: 1,
    paused: true,
    stamp: stampOf(viewer),
  });
  await expect(page.getByTestId("team-receives")).toContainText("June is paused");
  await box(page).focus();
  await page.keyboard.type("@ju");
  await expect(page.getByTestId("composer-menu").locator('[data-name="June"]')).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("send")).toHaveAccessibleName("Send to June");
  await page.keyboard.type("How many rooms?");
  await page.keyboard.press("Enter");
  const card = page.getByTestId("handed-card");
  await expect(card).toBeVisible();
  await expect(card.locator("summary")).toContainText("Paused");
  await expect(card).not.toHaveAttribute("data-live", "");
  await card.locator("summary").click();
  await card.getByRole("button", { name: "Open in June" }).click();
  await expect(box(page)).toHaveAccessibleName("Message June");
  await write(page, "Ask about the garden too.");
  const queue = page.getByTestId("shelf-row").filter({ hasText: "Ask about the garden too." });
  await expect(queue).toContainText("June is paused on this team. Sends after Resume.");
  await expect(queue.getByRole("button", { name: "Tell it now" })).toHaveCount(0);
  await viewer.call({
    type: "pauseBotTeamHelper",
    teamId,
    botId: bots.June!,
    revision: 2,
    paused: false,
    stamp: stampOf(viewer),
  });
  await expect(queue).toHaveCount(0);
});
