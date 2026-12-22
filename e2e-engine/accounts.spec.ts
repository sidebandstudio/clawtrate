// Accounts on the engine, through the app: a bot moved to Claude Code runs on its default
// subscription; New bot lists two named subscriptions of one agent and makes a bot on the second,
// which runs in that subscription's own folder; and the sign-ins by code a paired app starts (a
// link with the code pasted back, and a short code), each into the agent's default subscription,
// taken, refused and tried again. Each check has an engine of its own (accounts-engine.ts) with
// scripted agents; what happened is read from the engine's shell while it runs and from its
// record once it has stopped.

import { expect, test, type Page } from "@playwright/test";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import {
  COMPUTER,
  DEVICE_PAGE,
  PASTED,
  REPLY,
  SHORT_CODE,
  SIGN_IN_ADDRESS,
  startAccountsEngine,
} from "./accounts-engine.ts";
import { STARTER_BOTS } from "../packages/core/src/starter-bots.ts";
import { command } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

/** The first request New bot's Create and ask sends the bot it makes (#3734). */
const FIRST_ASK = "Plan this week with me.";

/** A bot made as New bot makes one, on the agent's default subscription; its id. */
async function makeBot(url: string, name: string, provider: "claude" | "codex") {
  const { botId } = await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider,
    model: "default",
    effort: null,
    job: "Keeps the notes in order.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  return botId;
}

/** Says `text` in the open conversation, and waits for the scripted reply. */
async function say(page: Page, text: string) {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
  await expect(
    page.getByTestId("transcript").getByText(REPLY, { exact: true }).last(),
  ).toBeVisible();
}

/** The turns of `botId`'s tasks, with the subscription each ran on. */
const turnsOf = (engine: Awaited<ReturnType<typeof startAccountsEngine>>, botId: string) =>
  engine.record(
    `SELECT turns.status, turns.subscription_id AS subscription FROM turns
       JOIN tasks ON tasks.id = turns.task_id WHERE tasks.bot_id = ?`,
    botId,
  );

test("F-679: a bot moved to Claude Code from its Runs on sheet is on Claude Code's default subscription, and its next turn runs there", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const url = await engine.openAsOwner(page);
    const botId = await makeBot(url, "Tamsin", "codex");
    await expect
      .poll(() => engine.owner.bot(botId))
      .toMatchObject({ agent: "codex", subscription: "codex" });

    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Tamsin(,|$)/ })
      .click();
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const settings = page.getByTestId("bot-settings");
    const runsOn = settings.locator('[data-bs="subscription"]');
    await expect(runsOn).toHaveAccessibleName(/^Runs on, Your ChatGPT plan\b/);
    await runsOn.click();
    const sheet = page.getByTestId("runs-on");
    await expect(sheet.getByRole("heading", { name: "Tamsin runs on" })).toBeVisible();
    // Claude Code's default subscription, the one its program signs in to by itself.
    const claude = sheet.locator('[data-account="claude:claude"]');
    await expect(claude).toHaveAttribute("aria-checked", "false");
    await expect(sheet.locator('[data-account="codex:codex"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await claude.click();
    await expect(sheet).toHaveCount(0);
    await expect
      .poll(() => engine.owner.bot(botId))
      .toMatchObject({ agent: "claude", subscription: "claude", model: null });
    await expect(runsOn).toHaveAccessibleName(/^Runs on, Your Claude plan\b/);

    // Its next turn: Claude Code, on its own folder, the default's.
    await say(page, "Morning, Tamsin.");
    expect(engine.opened).toEqual([{ agent: "claude", home: undefined }]);

    await engine.close();
    expect(
      engine.record("SELECT agent, subscription, model FROM bots WHERE id = ?", botId),
    ).toEqual([{ agent: "claude", subscription: "claude", model: null }]);
    expect(turnsOf(engine, botId)).toEqual([{ status: "finished", subscription: "claude" }]);
  } finally {
    await engine.remove();
  }
});

test("F-034 F-472 F-476: New bot lists two named subscriptions of one agent, makes the bot on the second, and its first turn runs in that subscription's own folder", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    // Two subscriptions of Claude Code, each given a folder of its own by the engine.
    const added: Record<string, string> = {};
    for (const name of ["Home", "Work"]) {
      await engine.owner.command("subscription.add", { agent: "claude", name, home: null });
      const named = () => engine.owner.subscriptions()?.find((each) => each.name === name);
      await expect.poll(() => named()?.id).toBeDefined();
      added[name] = named()!.id;
    }
    const url = await engine.openAsOwner(page);
    // A bot already there: New bot is the one with a Runs on step.
    await makeBot(url, "Pell", "codex");

    // ⌘N is the shell's once it can write, as the rail's New button is: pressed before, it's lost.
    await expect(page.getByTestId("composer-input")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Wrenna");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Plans the week.");
    await dialog.getByRole("button", { name: "Next" }).click();
    const choices = dialog.getByRole("radiogroup", { name: "Subscriptions" });
    const home = choices.locator(`[data-value="claude:${added.Home}"]`);
    const work = choices.locator(`[data-value="claude:${added.Work}"]`);
    // Told apart by their names after their plan's, each through Claude Code on the engine's computer.
    await expect(home).toHaveAccessibleName(/^Your Claude plan\s·\sHome\b/);
    await expect(work).toHaveAccessibleName(/^Your Claude plan\s·\sWork\b/);
    await expect(home).toContainText("Through Claude Code on");
    await expect(work).toContainText("Through Claude Code on");
    await expect(choices.locator('[data-value="claude:claude"]')).toBeVisible();
    await work.click();
    await expect(work).toHaveAttribute("aria-checked", "true");
    await expect(home).toHaveAttribute("aria-checked", "false");
    await dialog.getByRole("textbox", { name: "First request" }).fill(FIRST_ASK);
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog).toHaveCount(0);

    const wrenna = () => engine.owner.state.bots.find((each) => each.name === "Wrenna");
    await expect.poll(() => wrenna()?.id).toBeDefined();
    const botId = wrenna()!.id;
    expect(engine.owner.bot(botId)).toMatchObject({ agent: "claude", subscription: added.Work });

    // Its first turn is the request Create and ask sent, and nothing else is sent.
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: /^Wrenna(,|$)/ }),
    ).toHaveAttribute("aria-current", "true");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.locator('.msg[data-role="user"]')).toHaveText([FIRST_ASK]);
    await expect(transcript.getByText(REPLY, { exact: true })).toHaveCount(1);
    // Settled in the engine: its one task's turn has ended.
    await expect
      .poll(() => (engine.owner.state.tasksByBot[botId] ?? []).map((task) => task.status))
      .toEqual(["done"]);
    // It ran on Claude Code, in Work's own folder, which the engine made in its home.
    const folder = join(realpathSync(engine.home), "subscriptions", added.Work!);
    expect(engine.opened).toEqual([{ agent: "claude", home: folder }]);

    await engine.close();
    expect(engine.record("SELECT agent, subscription FROM bots WHERE id = ?", botId)).toEqual([
      { agent: "claude", subscription: added.Work },
    ]);
    expect(
      engine.record(
        "SELECT name, home, home_made FROM subscriptions WHERE agent = 'claude' ORDER BY name",
      ),
    ).toEqual([
      {
        name: "Home",
        home: join(realpathSync(engine.home), "subscriptions", added.Home!),
        home_made: 1,
      },
      { name: "Work", home: folder, home_made: 1 },
    ]);
    // One turn, finished on Work, for the request New bot sent.
    expect(
      engine.record(
        `SELECT turns.status, turns.subscription_id AS subscription, messages.role, messages.text
           FROM turns JOIN tasks ON tasks.id = turns.task_id
           JOIN messages ON messages.id = turns.message_id WHERE tasks.bot_id = ?`,
        botId,
      ),
    ).toEqual([{ status: "finished", subscription: added.Work, role: "person", text: FIRST_ASK }]);
  } finally {
    await engine.remove();
  }
});

type AccountsEngine = Awaited<ReturnType<typeof startAccountsEngine>>;

/** The engine's own row for `agent`, as its shell last said it. */
const agentRow = (engine: AccountsEngine, agent: "claude" | "codex") =>
  engine.owner.state.engineAgents?.find((each) => each.agent === agent);

/** The engine's account for `agent`'s default subscription, as its shell last said it. */
const defaultAccount = (engine: AccountsEngine, agent: "claude" | "codex") =>
  engine.owner.state.accounts.accounts.find((each) => each.id === `${agent}:${agent}`);

/** The first run of a paired app, on the engine's computer, with both agents signed out. */
async function pairedFirstRun(page: Page, engine: AccountsEngine) {
  const paired = await engine.openPaired(page);
  const first = page.getByTestId("first-run");
  await expect(first.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
  await expect(first.getByText(`On ${COMPUTER}`, { exact: true })).toBeVisible();
  const rows = {
    claude: first.locator('[data-agent="claude"]'),
    codex: first.locator('[data-agent="codex"]'),
  };
  for (const row of Object.values(rows)) {
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(row.getByText("Not signed in", { exact: true })).toBeVisible();
  }
  return { ...paired, first, rows };
}

test("F-474 F-476: from a paired app, a sign-in with a code and one with a link each say where they sign in, and the code's ends signed in on the default subscription", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: false, codex: false });
  try {
    const { rows } = await pairedFirstRun(page, engine);

    // Codex's code: shown with OpenAI's page, for the engine's computer.
    await rows.codex.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(rows.codex.getByText(`Sign in on ${COMPUTER}`, { exact: true })).toBeVisible();
    await expect(rows.codex.getByText("Enter this code on OpenAI's page.")).toBeVisible();
    await expect(rows.codex.locator(".fr-code code")).toHaveText(SHORT_CODE);
    await expect(rows.codex.getByRole("link", { name: "Open the page" })).toHaveAttribute(
      "href",
      DEVICE_PAGE,
    );
    await expect(rows.codex.getByText("Waiting for you to enter the code")).toBeVisible();
    // Started for Codex's default subscription, its program's own folder, by code.
    await expect.poll(() => agentRow(engine, "codex")?.signingIn).toBe(true);
    expect(engine.asked).toEqual([{ agent: "codex", home: undefined, away: true }]);

    // Entered on the page: the engine looks again, and the app shows what it found.
    engine.endDevice("completed");
    await expect
      .poll(() => agentRow(engine, "codex"))
      .toMatchObject({
        state: "ready",
        signingIn: false,
        lastSignIn: "finished",
      });
    expect(defaultAccount(engine, "codex")?.status).toBe("ok");
    await expect(rows.codex).toHaveAttribute("data-state", "ready");
    await expect(rows.codex.getByRole("status")).toHaveText("Ready");
    await expect(rows.codex.getByText("Your ChatGPT plan", { exact: true })).toBeVisible();

    // Claude Code's link: its own sign-in page, opened at the address its sign-in printed.
    await rows.claude.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(rows.claude.getByText(`Sign in on ${COMPUTER}`, { exact: true })).toBeVisible();
    await expect(rows.claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
    await expect.poll(() => engine.openedPages(page)).toEqual([SIGN_IN_ADDRESS]);
    await expect.poll(() => agentRow(engine, "claude")?.signingIn).toBe(true);
    expect(engine.asked.at(-1)).toEqual({ agent: "claude", home: undefined, away: true });
    expect(agentRow(engine, "claude")?.state).toBe("not-signed-in");
  } finally {
    await engine.remove();
  }
});

test("F-474: from a paired app, the code pasted back reaches Claude Code's sign-in once, and the app shows it signed in once the engine has looked", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: false, codex: false });
  try {
    // Every frame the page receives, from before it opens.
    const received: string[] = [];
    page.on("websocket", (socket) =>
      socket.on("framereceived", (frame) => received.push(String(frame.payload))),
    );
    const { rows, frames } = await pairedFirstRun(page, engine);
    await rows.claude.getByRole("button", { name: "Sign in", exact: true }).click();
    const field = rows.claude.getByRole("textbox", { name: "Paste the code" });
    await expect(field).toBeVisible();
    await expect.poll(() => engine.openedPages(page)).toEqual([SIGN_IN_ADDRESS]);
    await field.fill(PASTED);
    await field.press("Enter");
    // Sent once: the field goes, and nothing can send it again.
    await expect(field).toHaveCount(0);
    await expect
      .poll(() => agentRow(engine, "claude"))
      .toMatchObject({
        state: "ready",
        signingIn: false,
        lastSignIn: "finished",
      });
    // The code reached the sign-in of Claude Code's default subscription, once, in one frame.
    expect(engine.asked).toEqual([{ agent: "claude", home: undefined, away: true }]);
    expect(engine.written).toEqual([`${PASTED}\n`]);
    const sent = frames.filter((frame) => frame.includes(PASTED));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!)).toMatchObject({
      kind: "agent.sign-in.code",
      payload: { agent: "claude", code: PASTED },
    });
    expect(defaultAccount(engine, "claude")?.status).toBe("ok");
    await expect(rows.claude).toHaveAttribute("data-state", "ready");
    await expect(rows.claude.getByRole("status")).toHaveText("Ready");
    await expect(rows.claude.getByText("Your Claude plan", { exact: true })).toBeVisible();
    // Nothing sent the code back to the page.
    expect(received.length).toBeGreaterThan(0);
    expect(received.filter((frame) => frame.includes(PASTED))).toEqual([]);
  } finally {
    await engine.remove();
  }
});

test("F-474: from a paired app, a refused sign-in shows the engine's state with a way to try again, and the next try signs in", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: false, codex: false });
  try {
    const { rows } = await pairedFirstRun(page, engine);

    // Claude Code takes the code and is still signed out.
    engine.paste.takes = false;
    await rows.claude.getByRole("button", { name: "Sign in", exact: true }).click();
    let field = rows.claude.getByRole("textbox", { name: "Paste the code" });
    await field.fill(PASTED);
    await field.press("Enter");
    await expect
      .poll(() => agentRow(engine, "claude"))
      .toMatchObject({
        state: "not-signed-in",
        signingIn: false,
        lastSignIn: "code-refused",
      });
    expect(defaultAccount(engine, "claude")?.status).toBe("missing");
    await expect(
      rows.claude.getByText("That code didn't work. Open the sign-in page again for a new one."),
    ).toBeVisible();
    await expect(rows.claude).toHaveAttribute("data-state", "not-signed-in");
    // The way back: a new sign-in, its page opened again, and this time the code is taken.
    engine.paste.takes = true;
    await rows.claude.getByRole("button", { name: "Open sign-in page" }).click();
    field = rows.claude.getByRole("textbox", { name: "Paste the code" });
    await expect(field).toBeVisible();
    await expect.poll(() => engine.openedPages(page)).toEqual([SIGN_IN_ADDRESS, SIGN_IN_ADDRESS]);
    await field.fill(PASTED);
    await field.press("Enter");
    await expect
      .poll(() => agentRow(engine, "claude"))
      .toMatchObject({
        state: "ready",
        lastSignIn: "finished",
      });
    await expect(rows.claude).toHaveAttribute("data-state", "ready");
    expect(engine.written).toEqual([`${PASTED}\n`, `${PASTED}\n`]);

    // Codex's code that ends without a sign-in: said as the engine ended it, with Try again.
    await rows.codex.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(rows.codex.locator(".fr-code code")).toHaveText(SHORT_CODE);
    await expect.poll(() => agentRow(engine, "codex")?.signingIn).toBe(true);
    engine.endDevice("failed");
    await expect
      .poll(() => agentRow(engine, "codex"))
      .toMatchObject({
        state: "not-signed-in",
        signingIn: false,
        lastSignIn: "failed",
      });
    await expect(rows.codex.getByText("Sign-in didn't finish.")).toBeVisible();
    await expect(rows.codex).toHaveAttribute("data-state", "not-signed-in");
    await rows.codex.getByRole("button", { name: "Try again" }).click();
    await expect(rows.codex.locator(".fr-code code")).toHaveText(SHORT_CODE);
    await expect.poll(() => agentRow(engine, "codex")?.signingIn).toBe(true);
    expect(engine.asked.filter((each) => each.agent === "codex")).toEqual([
      { agent: "codex", home: undefined, away: true },
      { agent: "codex", home: undefined, away: true },
    ]);
  } finally {
    await engine.remove();
  }
});

test("F-676: the first New bot with Sol and Keeper ticked makes three bots, each starter's job saved, and runs nothing", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    await engine.openAsOwner(page);
    // The first run, both agents ready: Start goes on to the first New bot.
    const firstRun = page.getByTestId("first-run");
    await expect(firstRun.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await firstRun.getByRole("button", { name: "Start" }).click();
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
    await dialog
      .getByRole("radiogroup", { name: "Subscription" })
      .locator('[data-value="claude:claude"]')
      .click();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Odalys");
    const starters = dialog.getByRole("group", { name: "Add starter bots too" });
    await starters.getByRole("checkbox", { name: /^Sol\b/ }).check();
    await starters.getByRole("checkbox", { name: /^Keeper\b/ }).check();
    await expect(starters.getByRole("checkbox", { checked: true })).toHaveCount(2);
    await dialog.getByRole("button", { name: "Create 3 bots" }).click();
    await expect(dialog).toHaveCount(0);
    // The first bot's conversation opens, ready to write in.
    await expect(page.getByRole("textbox", { name: "Message Odalys" })).toBeFocused();

    // Three ready bots, each its own, all on the account and model the first was made on.
    const ready = () =>
      engine.owner.state.bots.filter((each) => engine.owner.bot(each.id)?.status === "ready");
    await expect
      .poll(() =>
        ready()
          .map((each) => each.name)
          .sort(),
      )
      .toEqual(["Keeper", "Odalys", "Sol"]);
    const ids = Object.fromEntries(ready().map((each) => [each.name, each.id]));
    expect(new Set(Object.values(ids)).size).toBe(3);
    const first = engine.owner.bot(ids.Odalys!)!;
    expect(first).toMatchObject({ agent: "claude", subscription: "claude", model: null });
    for (const name of ["Sol", "Keeper"]) {
      expect(engine.owner.bot(ids[name]!)).toMatchObject({
        agent: first.agent,
        subscription: first.subscription,
        model: first.model,
        effort: first.effort,
      });
    }
    // Each starter's job, as the engine reads a bot's job back.
    for (const starter of STARTER_BOTS.filter((each) => ["sol", "keeper"].includes(each.id))) {
      const job = (await engine.owner.read("bot.file", {
        botId: ids[starter.name]!,
        name: "SOUL.md",
      })) as { text: string };
      expect(job.text.replace(/\n$/, "")).toBe(starter.job);
    }
    // Settled, and nothing started on its own: no agent session, and in the engine no task of
    // theirs is busy or has a message.
    expect(engine.opened).toEqual([]);
    for (const id of Object.values(ids)) {
      for (const task of engine.owner.state.tasksByBot[id] ?? []) {
        expect(task.status).toBe("idle");
        expect(task.preview ?? "").toBe("");
      }
    }

    // Keeper's empty conversation says what to ask it, from its starter's job.
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Keeper(,|$)/ })
      .click();
    await expect(
      page.getByText("Ask Keeper about its computer’s disks, logs and backups.", { exact: true }),
    ).toBeVisible();

    // Settled, in the record: no message from anyone, and no turn of any status, queued included.
    await engine.close();
    expect(engine.opened).toEqual([]);
    expect(
      engine.record("SELECT id, status FROM bots ORDER BY name").map((each) => each.status),
    ).toEqual(["ready", "ready", "ready"]);
    expect(engine.record("SELECT id FROM messages")).toEqual([]);
    expect(engine.record("SELECT id, status FROM turns")).toEqual([]);
  } finally {
    await engine.remove();
  }
});
