// What a person typed and hasn't sent or saved, over a restart of the app (#4124), as a page that is
// loaded again: a question's own answer and a new bot's form have their words back, each only where
// they were typed, and nothing goes to the engine by itself. Sent, they are kept nowhere, and what
// was typed for a bot goes with it when it is deleted. The engine is this file's own (gaps-engine.ts).

import { expect, test, type Page } from "@playwright/test";
import { answeredAs, answerRow } from "./answers.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { startGapsEngine, type GapsEngine } from "./gaps-engine.ts";
import { seedBot } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";
import { openMain, openViewer, sendFrom } from "./viewer.ts";

let own: GapsEngine;
test.beforeAll(async () => {
  own = await startGapsEngine();
});
test.afterAll(async () => own?.stop());

const QUESTION = "Which trail should I map?";
const card = (page: Page) => page.getByTestId("question-card");
const ownAnswer = (page: Page) => card(page).getByPlaceholder("Type your own answer");
async function sendAnswer(page: Page) {
  await expect(card(page).getByRole("button", { name: "Send this answer" })).toBeEnabled();
  await ownAnswer(page).press("Enter");
}
const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
/** All the page keeps for its next start. */
const kept = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }));

async function openBot(page: Page, name: string) {
  await botRow(page, name).click();
  await expect(botRow(page, name)).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("composer-input")).toBeVisible();
}
/** The bot asks its question, and waits for the answer. */
async function asks(page: Page, name: string, message = "Please pick a trail with me") {
  await openBot(page, name);
  const field = page.getByTestId("composer-input");
  await field.fill(message);
  await field.press("Enter");
  await expect(card(page)).toHaveAttribute("data-state", "pending");
}
async function newBot(page: Page) {
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  return dialog;
}

test("#8470: a message and an own answer keep their first line's indent on the engine", async ({
  page,
}) => {
  const bot = await seedBot(own.url, "Elm");
  await withholdAnswerReply(page);
  await page.goto(own.url);
  const message = "    pick a trail\n    near the river";
  await asks(page, "Elm", ` \n${message}  \n`);
  expect.soft(own.turns.at(-1)?.text).toBe(message);
  const answer = "    follow the path\n        turn left";
  await ownAnswer(page).fill(`\n${answer}\n`);
  await sendAnswer(page);
  await expect(card(page)).toHaveCount(0);
  const viewer = await openViewer(own.url);
  try {
    const key = await openMain(viewer, bot);
    await expect
      .poll(() => viewer.state().transcripts[key]?.questions[0]?.raw)
      .toMatchObject({
        answer: { text: answer },
      });
  } finally {
    viewer.close();
  }
  await page.reload();
  await openBot(page, "Elm");
  await expect.poll(() => kept(page)).not.toContain("follow the path");
});

test("#8471: Escape on Send returns to the typed answer before it can clear or dismiss", async ({
  page,
}) => {
  await seedBot(own.url, "Cypress");
  await page.goto(own.url);
  await asks(page, "Cypress");
  const field = ownAnswer(page);
  await field.fill("The ridge");
  const send = card(page).getByRole("button", { name: "Send this answer" });
  await expect(send).toBeEnabled();
  await field.press("Tab");
  await expect(send).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("The ridge");
  await field.press("Escape");
  await expect(field).toHaveValue("");
  await field.press("Escape");
  await expect(card(page)).toHaveCount(0);
});

test("#4124: what was typed and not sent is back after a restart, only where it was typed, and nothing was sent or saved by itself", async ({
  page,
}) => {
  await seedBot(own.url, "Alder");
  await seedBot(own.url, "Birch");
  // The command types the page sends its host.
  const sent: string[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { command?: { type: string } };
      if (request.command) sent.push(request.command.type);
      server.send(message);
    });
    server.onMessage((message) => ws.send(message));
  });
  await page.goto(own.url);
  await asks(page, "Birch");
  await asks(page, "Alder");
  await ownAnswer(page).fill("Coast path");
  const dialog = await newBot(page);
  await dialog.getByRole("textbox", { name: "Name" }).fill("Fern");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Waters the beds");

  // An answer nothing ended, last changed 31 days ago.
  await page.evaluate(() =>
    localStorage.setItem(
      "clawtrate.draft.kept/engine:e|t|q|question",
      `${Date.now() - 31 * 24 * 60 * 60_000} {"trail":"Old answer"}`,
    ),
  );
  sent.length = 0;
  await page.reload();
  // Another bot's question has none of it.
  await openBot(page, "Birch");
  await expect(card(page).locator(".request-title")).toHaveText(QUESTION);
  await expect(ownAnswer(page)).toHaveValue("");
  await openBot(page, "Alder");
  await expect(ownAnswer(page)).toHaveValue("Coast path");
  await expect(card(page)).toHaveAttribute("data-state", "pending");
  await expect.poll(() => kept(page)).not.toContain("Old answer");
  const again = await newBot(page);
  await expect(again.getByRole("textbox", { name: "Name" })).toHaveValue("Fern");
  await expect(again.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
    "Waters the beds",
  );
  await expect(botRow(page, "Fern")).toHaveCount(0);
  expect(sent.length).toBeGreaterThan(0);
  // It read and followed; none of these is a change.
  const changes =
    /^(send|steer|answer|dismiss|decide|approve|create|save|change|add|set|delete)[A-Z]/;
  expect(sent.filter((type) => changes.test(type))).toEqual([]);

  // Emptied, or sent, it is kept nowhere.
  await again.getByRole("textbox", { name: "Name" }).fill("");
  await again.getByRole("textbox", { name: "What is it for?" }).fill("");
  await again.getByRole("button", { name: "Close" }).click();
  // The window gives the keyboard back as it goes; an Enter before that would land on the bot's row.
  await expect(botRow(page, "Alder")).toBeFocused();
  await sendAnswer(page);
  await answeredAs(page, QUESTION, "Coast path");
  await expect.poll(() => kept(page)).not.toContain("Coast path");
  await expect(page.getByRole("region", { name: "Your unsent answer" })).toHaveCount(0);
  const left = await kept(page);
  expect(left).not.toContain("Fern");
  expect(left).not.toContain("Waters the beds");
});

test("#4124: what was typed for a bot goes with it: at once when it can't come back, and at the next start once Undo is over", async ({
  page,
}) => {
  for (const [name, folder] of [
    ["Hawthorn", true],
    ["Rowan", false],
  ] as const) {
    await seedBot(own.url, name);
    await page.goto(own.url);
    await asks(page, name);
    await ownAnswer(page).fill(`Answer for ${name}`);
    await page.getByTestId("composer-input").fill(`Draft for ${name}`);
    const words = [`Answer for ${name}`, `Draft for ${name}`];
    for (const each of words) expect(await kept(page)).toContain(each);
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    await page.getByRole("button", { name: "Delete bot…" }).click();
    const dialog = page.getByTestId("delete-bot");
    if (folder)
      await dialog.getByRole("checkbox", { name: "Also remove this bot's folder" }).check();
    await dialog.getByTestId("delete-type").fill(name);
    await dialog.getByRole("button", { name: `Delete ${name}` }).click();
    await expect(botRow(page, name)).toHaveCount(0);
    if (!folder) {
      await expect(page.getByTestId("rail-notice")).toContainText(`${name} was deleted`);
      for (const each of words) expect(await kept(page)).toContain(each);
      await page.reload();
    }
    for (const each of words) await expect.poll(() => kept(page)).not.toContain(each);
  }
});

test("#7284: an answer on another device leaves my words to copy or discard and typing on sends nothing", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const botId = await seedBot(own.url, "Betony");
  const other = await openViewer(own.url);
  try {
    await page.goto(own.url);
    await asks(page, "Betony");
    const key = await openMain(other, botId);
    const question = () => other.state().transcripts[key]?.questions[0];
    await expect.poll(() => question()?.status).toBe("pending");
    const box = page.getByTestId("composer-input");
    await box.fill("A separate message");
    const words = "Along the river\n  past the mil";
    await ownAnswer(page).fill(words);
    await expect(ownAnswer(page)).toBeFocused();
    await other.call({
      type: "answerQuestion",
      key,
      questionId: question()!.id,
      answers: { answer: [{ option: 0 }] },
    });

    const unsent = page.getByRole("region", { name: "Your unsent answer" });
    await expect(unsent.getByRole("status")).toHaveText("This question was answered.");
    await expect(page.getByTestId("transcript")).toBeFocused();
    await page.keyboard.type("l");
    for (const key of ["Enter", "Control+Enter", "Meta+Enter"]) {
      await page.keyboard.press(key);
      await expect(box).toHaveValue("A separate message");
    }
    await expect(card(page)).toHaveCount(0);
    await answeredAs(page, QUESTION, "Lake loop");
    const copy = unsent.getByRole("button", { name: "Copy" });
    await copy.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(unsent.locator(".unsent-answer")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(copy).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(unsent.locator("[data-copied]")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(words);
    await expect(unsent.locator(".unsent-answer")).toHaveText(words);
    await page.reload();
    await openBot(page, "Betony");
    await expect(unsent.locator(".unsent-answer")).toHaveText(words);
    await unsent.getByRole("button", { name: "Discard" }).click();
    await expect(unsent).toHaveCount(0);
    expect(await kept(page)).not.toContain("Along the river");
    await expect(box).toHaveValue("A separate message");
  } finally {
    other.close();
  }
});

test("#7284: a send still on its way leaves Enter and Review unable to send the draft or choose the next answer", async ({
  page,
}) => {
  const bot = await seedBot(own.url, "Milkwort");
  const other = await openViewer(own.url);
  let release: (() => void) | undefined;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { command?: { type: string } };
      if (!release && request.command?.type === "answerQuestion")
        release = () => server.send(message);
      else server.send(message);
    });
    server.onMessage((message) => ws.send(message));
  });
  try {
    await page.goto(own.url);
    await asks(page, "Milkwort");
    const key = await openMain(other, bot);
    const first = () => other.state().transcripts[key]?.questions[0];
    await expect.poll(() => first()?.status).toBe("pending");
    const { id, runId } = first()!;
    await other.call({ type: "stopRun", key, runId });
    await expect.poll(() => other.state().transcripts[key]?.runs[0]?.state).toBe("stopped");
    await sendFrom(other, key, "Please pick a listed trail");
    await expect(card(page)).toHaveCount(2);
    const box = page.getByTestId("composer-input");
    await box.fill("Save this message");
    await ownAnswer(page).fill("Near the gate");
    // The run that asked was stopped: Enter alone doesn't send its answer.
    await expect(card(page).getByRole("button", { name: "Send as new message" })).toBeEnabled();
    await ownAnswer(page).press("ControlOrMeta+Enter");
    await expect.poll(() => !!release).toBe(true);
    await other.call({
      type: "answerQuestion",
      key,
      questionId: id,
      answers: { answer: [{ option: 0 }] },
    });
    await expect(card(page)).toHaveCount(1);
    const transcript = page.getByTestId("transcript");
    await expect(transcript).toBeFocused();
    for (const chord of ["Enter", "Control+Enter", "Meta+Enter", "Control+j", "Meta+j", "Enter"]) {
      await page.keyboard.press(chord);
      await expect(transcript).toBeFocused();
      await expect(box).toHaveValue("Save this message");
    }
    release!();
    await expect(page.getByRole("region", { name: "Your unsent answer" })).toContainText(
      "Near the gate",
    );
    await expect(card(page)).toHaveAttribute("data-state", "pending");
    // Moving focus by hand restores the usual Review shortcut.
    await box.focus();
    await page.keyboard.press("ControlOrMeta+j");
    await expect(card(page).getByRole("group").getByRole("button").first()).toBeFocused();
  } finally {
    other.close();
  }
});

test("#7284: Discard and a successful answer in one window spare the other window's different saved words", async ({
  page,
  context,
}) => {
  for (const send of [false, true]) {
    const name = send ? "Oxeye" : "Sundew";
    const bot = await seedBot(own.url, name);
    const second = await context.newPage();
    const viewer = await openViewer(own.url);
    try {
      await page.goto(own.url);
      await asks(page, name);
      await second.goto(own.url);
      await openBot(second, name);
      await ownAnswer(page).fill("The first path");
      if (send) {
        // Now the first window has only read the saved copy.
        await page.reload();
        await openBot(page, name);
        await expect(ownAnswer(page)).toHaveValue("The first path");
      }
      await ownAnswer(second).fill("The second path");
      const unsent = (at: Page) => at.getByRole("region", { name: "Your unsent answer" });
      if (send) {
        await sendAnswer(page);
        await answeredAs(page, QUESTION, "The first path");
        await expect(unsent(page)).toHaveCount(0);
      } else {
        const key = await openMain(viewer, bot);
        const first = () => viewer.state().transcripts[key]?.questions[0];
        await expect.poll(() => first()?.status).toBe("pending");
        await viewer.call({
          type: "answerQuestion",
          key,
          questionId: first()!.id,
          answers: { answer: [{ option: 0 }] },
        });
        await expect(unsent(page)).toContainText("The first path");
        await unsent(page).getByRole("button", { name: "Discard" }).click();
        await expect(unsent(page)).toHaveCount(0);
      }
      await expect(unsent(second)).toContainText("The second path");
      await second.reload();
      await openBot(second, name);
      await expect(unsent(second)).toContainText("The second path");
    } finally {
      viewer.close();
      await second.close();
    }
  }
});

async function withholdAnswerReply(page: Page, drop = () => false) {
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    let answer: string | undefined;
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: string; command?: { type: string } };
      if (request.command?.type === "answerQuestion") {
        if (drop()) return;
        answer = request.id;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const response = JSON.parse(String(message)) as { type: string; id?: string };
      if (response.type !== "result" || response.id !== answer) ws.send(message);
    });
  });
}

test("#7010: after a restart the box returns a lost answer once and forgets one the engine received", async ({
  page,
}) => {
  await seedBot(own.url, "Laurel");
  let presses = 0;
  await withholdAnswerReply(page, () => ++presses === 1);
  await page.goto(own.url);
  await asks(page, "Laurel");
  const box = page.getByTestId("composer-input");
  await box.fill("Along the ridge");
  await box.press("Enter");
  await expect.poll(() => presses).toBe(1);
  await expect(box).toHaveValue("Along the ridge");
  await expect(box).not.toBeEditable();
  await expect(page.getByTestId("send")).toBeDisabled();
  await expect(page.getByRole("button", { name: "How to send: Answer" })).toBeDisabled();
  await box.press("Enter");
  await page.reload();
  await openBot(page, "Laurel");
  await expect(card(page)).toHaveAttribute("data-state", "pending");
  await expect(box).toHaveValue("Along the ridge");
  await expect(page.getByText("Couldn't confirm this message.", { exact: true })).toBeVisible();
  expect(presses).toBe(1);
  await box.press("Enter");
  await answeredAs(page, QUESTION, "Along the ridge");
  await expect(box).toHaveValue("");
  await expect(box).toBeEditable();
  await page.reload();
  await openBot(page, "Laurel");
  await answeredAs(page, QUESTION, "Along the ridge");
  await expect.poll(() => kept(page)).not.toContain("Along the ridge");
  await expect(box).toHaveValue("");
  expect(presses).toBe(2);
});

test("#7284: reloading before the reply to Send never offers the recorded answer as unsent", async ({
  page,
}) => {
  await seedBot(own.url, "Vervain");
  await withholdAnswerReply(page);
  await page.goto(own.url);
  await asks(page, "Vervain");
  await ownAnswer(page).fill("Along the wall");
  await sendAnswer(page);
  await answeredAs(page, QUESTION, "Along the wall");
  expect(await kept(page)).toContain("Along the wall");
  await page.reload();
  await openBot(page, "Vervain");
  await answeredAs(page, QUESTION, "Along the wall");
  await expect(page.getByRole("region", { name: "Your unsent answer" })).toHaveCount(0);
  await expect.poll(() => kept(page)).not.toContain("Along the wall");
});

test("#7284: Stop leaves an open answer in place and neither Stop nor an answer elsewhere exposes a secret", async ({
  page,
}) => {
  const other = await openViewer(own.url);
  try {
    for (const [name, secret, stop] of [
      ["Teasel", false, true],
      ["Cowslip", true, true],
      ["Foxglove", true, false],
    ] as const) {
      const botId = await seedBot(own.url, name);
      await page.goto(own.url);
      await asks(page, name, secret ? "Please ask for the gate key" : undefined);
      const key = await openMain(other, botId);
      const question = () => other.state().transcripts[key]?.questions[0];
      await expect.poll(() => question()?.status).toBe("pending");
      const words = secret ? "made-up-fern-key" : "Follow the stream";
      await ownAnswer(page).fill(words);
      if (stop) await other.call({ type: "stopRun", key, runId: question()!.runId });
      else
        await other.call({
          type: "answerQuestion",
          key,
          questionId: question()!.id,
          answers: { answer: ["another-made-up-key"] },
        });
      if (secret) {
        await expect(ownAnswer(page)).toHaveCount(0);
        await expect(page.getByTestId("composer-input")).not.toBeFocused();
        await expect(page.locator("body")).not.toContainText(words);
        expect(await kept(page)).not.toContain(words);
      } else {
        await expect(card(page)).toContainText("This run was stopped.");
        // The open question moves from the live run into the transcript. Enter
        // must not answer it or send a message while the field is replaced.
        await expect(page.getByTestId("transcript")).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(ownAnswer(page)).toHaveValue(words);
        await ownAnswer(page).focus();
        await page.keyboard.press("End");
        await page.keyboard.type(" uphill");
        await expect(ownAnswer(page)).toHaveValue(words + " uphill");
      }
      await expect(page.getByTestId("composer-input")).toHaveValue("");
      await expect(page.getByRole("region", { name: "Your unsent answer" })).toHaveCount(0);
    }
  } finally {
    other.close();
  }
});

test("#4124: the answer to a question marked secret is never in the browser's storage", async ({
  page,
}) => {
  await seedBot(own.url, "Juniper");
  await page.goto(own.url);
  await asks(page, "Juniper", "Please ask for the gate key");
  await ownAnswer(page).fill("made-up-gate-key");
  expect(await kept(page)).not.toContain("made-up-gate-key");
  // The message box answers it too.
  const box = page.getByTestId("composer-input");
  await box.fill("made-up-shed-key");
  await expect(box).toHaveValue("made-up-shed-key");
  expect(await kept(page)).not.toContain("made-up-shed-key");
  // Its card away and back, it is still there; a restart ends it.
  await seedBot(own.url, "Linden");
  await openBot(page, "Linden");
  await openBot(page, "Juniper");
  await expect(ownAnswer(page)).toHaveValue("made-up-gate-key");
  await expect(box).toHaveValue("made-up-shed-key");
  await page.reload();
  await expect(ownAnswer(page)).toHaveValue("");
  await expect(box).toHaveValue("");
});

test("#5890: a question that takes only its choices has no field for own words, and what is typed in the message box is a message that waits for the choice", async ({
  page,
}) => {
  await seedBot(own.url, "Sorrel");
  await page.goto(own.url);
  await asks(page, "Sorrel", "Please pick a listed trail");
  await expect(card(page).getByRole("group").getByRole("button")).toHaveText([
    /Lake loop/,
    /Ridge trail/,
  ]);
  await expect(ownAnswer(page)).toHaveCount(0);
  const box = page.getByTestId("composer-input");
  await expect(box).toHaveAttribute("placeholder", "Pick an answer above");
  await box.fill("Coast path");
  await box.press("Enter");
  // It waits as a message: the question is still there, with nothing said to it.
  await expect(box).toHaveValue("");
  await expect(card(page)).toHaveAttribute("data-state", "pending");
  await card(page)
    .getByRole("button", { name: /Ridge trail/ })
    .click();
  await answeredAs(page, "Which listed trail is next?", "Ridge trail");
  await expect(page.getByText("Mapped the listed trail.").first()).toBeVisible();
  // It is said on its own, under no question.
  await expect(answerRow(page, "Coast path")).toHaveCount(1);
  await expect(answerRow(page, "Coast path").getByTestId("question-quote")).toHaveCount(0);
});

test("#6447: an answer to a question marked secret shows who answered and when, and its words are neither on the page nor in its storage", async ({
  page,
}) => {
  await seedBot(own.url, "Hazel");
  await page.goto(own.url);
  await asks(page, "Hazel", "Please ask for the gate key");
  await ownAnswer(page).fill("made-up-gate-key");
  await sendAnswer(page);
  const answered = async () => {
    await expect(card(page)).toHaveAttribute("data-state", "answered");
    await expect(card(page)).toContainText("You answered");
    await expect(card(page).locator("time")).toHaveCount(1);
    await expect(page.locator("body")).not.toContainText("made-up-gate-key");
    expect(await kept(page)).not.toContain("made-up-gate-key");
  };
  await expect(page.getByText("The gate is open.").first()).toBeVisible();
  await answered();
  await page.reload();
  await openBot(page, "Hazel");
  await answered();
});

test("#4124: a change typed over a bot's own skill is there after Undo, and never in a later skill of its name", async ({
  page,
}) => {
  await seedBot(own.url, "Maple");
  await page.goto(own.url);
  await openBot(page, "Maple");
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  const skills = page.getByTestId("bot-skills");
  const skill = page.getByTestId("skill-page");
  const add = async (text: string) => {
    await skills.getByRole("button", { name: "Add skill" }).click();
    const form = page.getByTestId("skill-add");
    await form.getByRole("textbox", { name: "Name" }).fill("tide-table");
    await form.getByRole("textbox", { name: "Description" }).fill("Read the tide table");
    await form.getByRole("textbox", { name: "Instructions" }).fill(text);
    await form.getByRole("button", { name: "Add skill" }).click();
    await expect(skill.getByRole("heading", { name: "tide-table" })).toBeVisible();
  };
  const remove = async () => {
    // From its page in Settings, back to the bot's own settings.
    await page.getByRole("button", { name: "Back to chats" }).click();
    await openBotSettings(page);
    const back = skill.getByRole("button", { name: "Back to settings" });
    await expect(skills.or(back)).toBeVisible();
    if (await back.isVisible()) await back.click();
    await skills.getByRole("button", { name: /^tide-table/ }).click();
    await skill.getByRole("button", { name: "Remove" }).click();
    // The list may still be loading behind it, under a status of its own.
    await expect(
      skills.getByRole("status").filter({ hasText: "Removed tide-table" }),
    ).toBeVisible();
  };
  /** Its page in Settings › Skills. */
  const open = async () => {
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Skills", exact: true }).click();
    // Settings may still be on the skill's page.
    const row = page.getByTestId("skills-page").getByRole("button", { name: /^tide-table/ });
    const title = page.locator("#b-section-title", { hasText: "tide-table" });
    await expect(row.or(title).first()).toBeVisible();
    if (await row.isVisible()) await row.click();
    await expect(page.locator("#b-section-title")).toHaveText("tide-table");
  };
  const field = page.getByTestId("skill-edit").getByRole("textbox", { name: "Instructions" });
  await add("High water first.");
  await open();
  await page.getByRole("button", { name: "Edit tide-table" }).click();
  await field.fill("Low water first, then high.");
  await remove();
  await skills.getByRole("button", { name: "Undo" }).click();
  await expect(skills.getByRole("button", { name: /^tide-table/ })).toBeVisible();
  await open();
  await expect(field).toHaveValue("Low water first, then high.");
  // Removed again, and another made under its name.
  await remove();
  await add("Springs and neaps.");
  await open();
  await expect(page.getByTestId("skill-says")).toContainText("Springs and neaps.");
  await expect(field).toHaveCount(0);
  await expect.poll(() => kept(page)).not.toContain("Low water first");
});
