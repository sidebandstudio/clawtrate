// A person gives a bot rules the engine enforces, through the bridge as the Rules page sends them:
// the app reads whether each holds, a call they deny is blocked and its row reaches the app, and the
// tools the bot's agent reported are there to choose from. A viewer of the web host sends what a
// screen sends, on an engine whose scripted agents report made-up tools (recording-engine.ts). Then
// the Rules page and the chat of a bot on Codex, with a rule about one tool of a server and with one
// Codex can't hold, and the way from the chat's card to that page.
// Last, the chat of a bot that tries one of the engine's own tools its rules deny.
import { expect, test } from "@playwright/test";
import { SCRIPTED_TOOLS, USED } from "../apps/desktop/src/engine/scripted-agents.ts";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { openMain, openViewer, sendFrom, stampOf, type Viewer } from "./viewer.ts";

let own: RecordingEngine;
let viewer: Viewer;

test.beforeAll(async () => {
  own = await startRecordingEngine({ tools: SCRIPTED_TOOLS });
  viewer = await openViewer(own.url);
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

const botOf = (botId: string) => viewer.state().bots.find((bot) => bot.id === botId);

test("#3548: rules set through the bridge block a denied call, its row reaches the app, and each status reads as the engine holds it", async () => {
  const { botId } = await viewer.call<{ botId: string }>({
    type: "createBot",
    name: "Tutor",
    avatar: null,
    account: null,
    provider: "claude",
    model: "default",
    effort: null,
    job: "Keeps my study week on track.",
    stamp: stampOf(viewer),
  });
  const setRules = (rules: object | null) =>
    viewer.call({ type: "setBotRules", botId, rules, stamp: stampOf(viewer) });

  // A new bot has none, and its agent has said nothing of its tools yet.
  await expect.poll(() => botOf(botId)?.name).toBe("Tutor");
  expect(botOf(botId)?.rules).toBeUndefined();

  // While it may write any file, a rule can be got around.
  await setRules({ deny: ["mcp__mail__send"] });
  await expect
    .poll(() => botOf(botId)?.rules)
    .toEqual({ deny: ["mcp__mail__send"], status: { deny: { mcp__mail__send: "bypassable" } } });

  const key = await openMain(viewer, botId);
  await sendFrom(viewer, key, "use mcp__mail__send");
  await expect
    .poll(() => viewer.state().transcripts[key]?.items.flatMap((item) => item.engineLine ?? []))
    .toEqual([{ kind: "blocked", what: "using mail's send", rule: "no mcp__mail__send" }]);
  // What its agent reported it has, to choose from.
  expect(botOf(botId)?.tools).toEqual([...SCRIPTED_TOOLS].sort());

  // With its files limited and the shell off, each holds.
  await setRules({
    deny: ["mcp__mail__send", "mcp__course__submit_assignment", "shell"],
    writeOnly: ["habits.md"],
  });
  await expect
    .poll(() => botOf(botId)?.rules?.status)
    .toEqual({
      deny: {
        mcp__mail__send: "enforced",
        mcp__course__submit_assignment: "enforced",
        shell: "enforced",
      },
      writeOnly: "enforced",
    });

  // A name that is no tool is refused; null clears them.
  await expect(setRules({ deny: ["rm -rf"] })).rejects.toThrow(/not a tool/);
  await setRules(null);
  await expect.poll(() => botOf(botId)?.rules).toBeUndefined();
});

test("#4320: on Codex a person turns off one tool of a server and the bot runs; a rule Codex can't be held to is not offered, says it isn't enforced, and stops the run", async ({
  page,
}) => {
  const tools = ["mcp__mail", "mcp__mail__read", "mcp__mail__send"];
  const codex = await startRecordingEngine({ tools, unheld: ["mcp__docs"] });
  const screen = await openViewer(codex.url);
  try {
    const { botId } = await screen.call<{ botId: string }>({
      type: "createBot",
      name: "Juniper",
      avatar: null,
      account: null,
      provider: "codex",
      model: "default",
      effort: null,
      job: "Sorts the notes.",
      stamp: stampOf(screen),
    });
    const bot = () => screen.state().bots.find((each) => each.id === botId);
    await expect.poll(() => bot()?.name).toBe("Juniper");
    const key = await openMain(screen, botId);
    await sendFrom(screen, key, "Hello");
    await expect.poll(() => bot()?.tools).toEqual(tools);

    await page.goto(codex.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Juniper(,|$)/ })
      .click();
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const settings = page.getByTestId("bot-settings");
    await settings.locator('[data-bs="rules"]').click();
    const choose = async (title: string) => {
      await settings.getByTestId("bot-rule-pick").click();
      const choices = page.getByRole("menu", { name: "Rule to add" });
      await expect(choices).toContainText("Use mail");
      await expect(choices).not.toContainText("docs");
      await choices.getByRole("menuitemradio", { name: title, exact: true }).click();
    };
    await choose("Use mail to send");
    await settings.getByRole("button", { name: "Add", exact: true }).click();
    const send = settings.locator('[data-rule="mcp__mail__send"]');
    await expect(send).toContainText("Can't use mail to send");
    await expect(send).toContainText("Bypassable");
    await expect.poll(() => bot()?.rules?.deny).toEqual(["mcp__mail__send"]);
    await sendFrom(screen, key, "use mcp__mail__read");
    await expect(page.getByTestId("transcript")).toContainText(USED);
    await expect(page.getByTestId("transcript").getByRole("alert")).toHaveCount(0);

    // One set all the same, as when a bot moves here from another program.
    await screen.call({
      type: "setBotRules",
      botId,
      rules: { deny: ["mcp__docs"] },
      stamp: stampOf(screen),
    });
    const row = settings.locator('[data-rule="mcp__docs"]');
    await expect(row).toContainText("Can't use docs");
    await expect(row).toContainText("Not enforced on Codex");
    const turns = codex.turns.length;
    await sendFrom(screen, key, "Hello once more");
    await expect(page.getByTestId("transcript").getByRole("alert")).toContainText(
      "This bot's rules are not enforced on Codex: using docs. Change its rules or what it runs on.",
    );
    expect(codex.turns).toHaveLength(turns);
  } finally {
    screen.close();
    await codex.stop();
  }
});

test("#4320: a person has a bot ask first before it changes routines, and takes that back", async ({
  page,
}) => {
  const engine = await startRecordingEngine({});
  const screen = await openViewer(engine.url);
  try {
    const { botId } = await screen.call<{ botId: string }>({
      type: "createBot",
      name: "Juniper",
      avatar: null,
      account: null,
      provider: "codex",
      model: "default",
      effort: null,
      job: "Sorts the notes.",
      stamp: stampOf(screen),
    });
    const bot = () => screen.state().bots.find((each) => each.id === botId);
    await expect.poll(() => bot()?.name).toBe("Juniper");
    await page.goto(engine.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Juniper(,|$)/ })
      .click();
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const settings = page.getByTestId("bot-settings");
    await settings.locator('[data-bs="rules"]').click();
    await settings.getByTestId("bot-rule-pick").click();
    await page.getByRole("menuitemradio", { name: "Change routines", exact: true }).click();
    await settings.getByTestId("bot-rule-kind").click();
    await page.getByRole("menuitemradio", { name: "Ask first" }).click();
    await settings.getByRole("button", { name: "Add", exact: true }).click();
    const asked = settings.getByTestId("bot-ask-first-tools");
    await expect(asked).toContainText("Change routines");
    // The engine's word for it: this bot may change any file.
    await expect(asked).toContainText("Bypassable");
    await expect.poll(() => bot()?.askFirst).toHaveLength(6);
    // A fresh page reads it back from the engine.
    await page.reload();
    await expect(settings.getByTestId("bot-rules-summary")).toHaveText("1 ask first");
    await settings.locator('[data-bs="rules"]').click();
    await asked.getByRole("button", { name: "Remove Ask first: Change routines" }).click();
    await expect(asked).toHaveCount(0);
    await expect.poll(() => bot()?.askFirst).toBeUndefined();
  } finally {
    screen.close();
    await engine.stop();
  }
});

test("#4320: Open Rules on the card of a run its rules stopped opens that bot's Rules page", async ({
  page,
}) => {
  const codex = await startRecordingEngine({ tools: ["mcp__mail"], unheld: ["mcp__docs"] });
  const screen = await openViewer(codex.url);
  try {
    const { botId } = await screen.call<{ botId: string }>({
      type: "createBot",
      name: "Juniper",
      avatar: null,
      account: null,
      provider: "codex",
      model: "default",
      effort: null,
      job: "Sorts the notes.",
      stamp: stampOf(screen),
    });
    const bot = () => screen.state().bots.find((each) => each.id === botId);
    await expect.poll(() => bot()?.name).toBe("Juniper");
    const key = await openMain(screen, botId);
    await sendFrom(screen, key, "Hello");
    await expect.poll(() => bot()?.tools).toEqual(["mcp__mail"]);
    await screen.call({
      type: "setBotRules",
      botId,
      rules: { deny: ["mcp__docs"] },
      stamp: stampOf(screen),
    });
    await sendFrom(screen, key, "Hello again");

    await page.goto(codex.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Juniper(,|$)/ })
      .click();
    const card = page.getByTestId("turn-error");
    await expect(card).toContainText("This bot's rules are not enforced on Codex: using docs.");
    await expect(card.getByRole("button", { name: "Details" })).toHaveCount(0);
    await card.getByRole("button", { name: "Open Rules" }).click();
    const settings = page.getByTestId("bot-settings");
    await expect(settings.locator('[data-rule="mcp__docs"]')).toContainText("Can't use docs");
  } finally {
    screen.close();
    await codex.stop();
  }
});

test("#4320: a bot that can't message other bots is blocked when it tries, and the chat says so", async ({
  page,
}) => {
  const answer = (text: string): ScriptStep[] | undefined =>
    text.includes("Tell Bo")
      ? [
          {
            type: "tool",
            id: "tell",
            tool: "message_bot",
            input: { bot: "Bo", message: "The tide tables changed." },
          },
          { type: "say", pieces: ["I couldn't tell Bo."] },
        ]
      : undefined;
  const engine = await startRecordingEngine({ answer });
  const screen = await openViewer(engine.url);
  try {
    const make = async (name: string, provider: string) => {
      const { botId } = await screen.call<{ botId: string }>({
        type: "createBot",
        name,
        avatar: null,
        account: null,
        provider,
        model: "default",
        effort: null,
        job: "Watches the harbour.",
        stamp: stampOf(screen),
      });
      await expect
        .poll(() => screen.state().bots.find((each) => each.id === botId)?.name)
        .toBe(name);
      return botId;
    };
    await make("Bo", "codex");
    const botId = await make("Juniper", "codex");
    await screen.call({
      type: "setBotRules",
      botId,
      rules: { deny: ["mcp__clawtrate__message_bot"] },
      stamp: stampOf(screen),
    });
    const bot = () => screen.state().bots.find((each) => each.id === botId);
    await expect
      .poll(() => bot()?.rules?.status.deny)
      .toEqual({ mcp__clawtrate__message_bot: "bypassable" });
    await sendFrom(screen, await openMain(screen, botId), "Tell Bo about the tide");

    const show = async () => {
      await page.goto(engine.url);
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Juniper(,|$)/ })
        .click();
    };
    await show();
    const chat = page.getByTestId("transcript");
    const row = chat.getByText("Blocked: messaging another bot. Rule: Can't message another bot.");
    await expect(chat).toContainText("I couldn't tell Bo.");
    await expect(row).toHaveCount(1);
    await show();
    await expect(row).toHaveCount(1);
    // Nothing reached Bo.
    expect(engine.turns.filter((text) => text.includes("The tide tables changed."))).toEqual([]);
  } finally {
    screen.close();
    await engine.stop();
  }
});
