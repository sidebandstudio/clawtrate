// More of a bot's identity on the engine, through the app: Edit picture changes only the bot's
// picture file, its own files left byte for byte; a bot made in New bot starts as itself, with its
// starting files, its name and picture, and no first-run file; and a bot renames itself through
// the engine's own tool, with its line and Undo, seen on a second app paired with the engine that
// sends no rename of its own. Each check has an engine of its own (accounts-engine.ts) with
// scripted agents; what happened is read from the engine's shell and its bots' folders while it
// runs, and from its record once it has stopped.

import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { choiceFromPicture } from "../packages/core/src/avatar.ts";
import { REPLY, startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

type AccountsEngine = Awaited<ReturnType<typeof startAccountsEngine>>;

/** The first request each bot here is made with, sent by New bot's Create and ask (#3734). */
const FIRST_ASK = "Say hello and tell me your name.";
const JOB = "Keeps my notes in order.";
/** The creature every bot here is made with in New bot. */
const CHOSEN = { family: "shellfolk", shell: "turret", color: "sky" };

/** A bot made as New bot makes one, so the next New bot is not the first run's. */
async function makeBot(url: string, name: string) {
  await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "default",
    effort: null,
    job: "Keeps the other notes.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
}

/**
 * A bot made through New bot, as a person makes one: its name, the creature `CHOSEN`, its job,
 * Claude Code's default account and a first request. Its id, once its first turn, that request,
 * has ended.
 */
async function newBot(page: Page, engine: AccountsEngine, name: string) {
  // ⌘N is the shell's once it can write, as the rail's New button is: pressed before, it's lost.
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("radio", { name: "Shellfolk" }).click();
  await dialog.getByRole("radio", { name: "Turret" }).click();
  await dialog.getByRole("radio", { name: "Sky" }).click();
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog
    .getByRole("radiogroup", { name: "Subscriptions" })
    .locator('[data-value="claude:claude"]')
    .click();
  await dialog.getByRole("textbox", { name: "First request" }).fill(FIRST_ASK);
  await dialog.getByRole("button", { name: "Create and ask" }).click();
  await expect(dialog).toHaveCount(0);
  const made = () => engine.owner.state.bots.find((each) => each.name === name);
  await expect.poll(() => made()?.id).toBeDefined();
  const botId = made()!.id;
  await expect
    .poll(() => (engine.owner.state.tasksByBot[botId] ?? []).map((task) => task.status))
    .toEqual(["done"]);
  return botId;
}

/** The bot's row in the rail. */
const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

/** The bot's folder under the engine's home. */
const folderOf = (engine: AccountsEngine, botId: string) =>
  join(realpathSync(engine.home), "bots", botId);

/** The bot's picture file as the engine reads it back, and the creature written in it. */
async function pictureOf(engine: AccountsEngine, botId: string) {
  const read = (await engine.owner.read("bot.picture", { botId })) as {
    file: string;
    bytes: string;
  } | null;
  if (read === null) return null;
  return {
    file: read.file,
    bytes: read.bytes,
    choice: choiceFromPicture(`data:image/png;base64,${read.bytes}`),
  };
}

/** Each file in the bot's folder but its picture and `bot.json`, byte for byte. */
const ownBytes = (engine: AccountsEngine, botId: string) => {
  const folder = folderOf(engine, botId);
  return Object.fromEntries(
    readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !/^picture\.|^bot\.json$/.test(entry.name))
      .map((entry) => [entry.name, readFileSync(join(folder, entry.name)).toString("base64")]),
  );
};

/** The bot's `bot.json`, as the engine wrote it. */
const botJson = (engine: AccountsEngine, botId: string) =>
  JSON.parse(readFileSync(join(folderOf(engine, botId), "bot.json"), "utf8")) as Record<
    string,
    unknown
  >;

test("F-037: Edit picture saves a new creature in the bot's picture file only, its own files byte for byte as they were, and the app draws it", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const botId = await newBot(page, engine, "Quillon");
    const before = await pictureOf(engine, botId);
    expect(before).toMatchObject({ file: "picture.png", choice: CHOSEN });
    expect(engine.owner.bot(botId)).toMatchObject({ picture: "picture.png", pictureRev: 1 });

    // The bot keeps an IDENTITY.md written its own way: a name of its own, CRLF and a byte-order
    // mark. The engine reads none of it, and a picture's save must leave it as it is.
    writeFileSync(
      join(folderOf(engine, botId), "IDENTITY.md"),
      "﻿# IDENTITY.md - Who Am I?\r\n\r\n- **Name:** Vale\r\n- **Creature:** a lantern moth\r\n" +
        "- **Theme:** dusk\r\n\r\nI wrote this myself. Keep it.\r\n",
    );
    const files = ownBytes(engine, botId);
    expect(Object.keys(files).sort()).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "IDENTITY.md",
      "MEMORY.md",
      "SOUL.md",
    ]);
    const kept = botJson(engine, botId);
    const { pictureRev: _rev, ...shell } = engine.owner.bot(botId)!;

    // The bot is open; its picture in the Work pane opens Edit picture.
    await expect(botRow(page, "Quillon")).toHaveAttribute("aria-current", "true");
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await page.getByRole("button", { name: "Change Quillon's picture" }).click();
    const edit = page.getByTestId("edit-picture");
    await expect(edit.getByRole("radio", { name: "Turret" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await edit.getByRole("radio", { name: "Lanterns" }).click();
    await edit.getByRole("radio", { name: "Reach" }).click();
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toHaveCount(0);

    // The engine has the new creature in the bot's picture file, and nothing else changed.
    const lantern = { family: "lantern", body: "round", lure: "reach", eyes: "two", color: "sky" };
    await expect.poll(() => engine.owner.bot(botId)?.pictureRev).toBe(2);
    const after = await pictureOf(engine, botId);
    expect(after).toMatchObject({ file: "picture.png", choice: lantern });
    expect(after!.bytes).not.toBe(before!.bytes);
    expect(readFileSync(join(folderOf(engine, botId), "picture.png")).toString("base64")).toBe(
      after!.bytes,
    );
    const { pictureRev: _after, ...shellAfter } = engine.owner.bot(botId)!;
    expect(shellAfter).toEqual(shell);
    expect(botJson(engine, botId)).toEqual(kept);
    expect(ownBytes(engine, botId)).toEqual(files);

    // Drawn as the creature chosen, read back from the picture the engine keeps with the bot.
    await expect(
      botRow(page, "Quillon").locator('svg.creature[data-family="lantern"]'),
    ).toBeVisible();
    await expect(botRow(page, "Quillon").locator("img")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Change Quillon's picture" }).locator("svg.creature"),
    ).toHaveAttribute("data-family", "lantern");

    // In the record: the file it names, its second picture, and its own name.
    await engine.close();
    expect(
      engine.record("SELECT name, picture_json, picture_rev FROM bots WHERE id = ?", botId),
    ).toEqual([{ name: "Quillon", picture_json: '"picture.png"', picture_rev: 2 }]);
  } finally {
    await engine.remove();
  }
});

test("F-520: a bot made in New bot starts as itself: its starting files and no first-run file, its name and job told to its agent, its name and picture kept", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const botId = await newBot(page, engine, "Marrow");

    // Its identity is its name and the picture chosen, as the engine keeps them.
    expect(engine.owner.bot(botId)).toMatchObject({
      name: "Marrow",
      picture: "picture.png",
      nameBy: null,
      previousName: null,
    });
    expect((await pictureOf(engine, botId))?.choice).toEqual(CHOSEN);
    expect(botJson(engine, botId)).toMatchObject({ name: "Marrow", picture: "picture.png" });
    // Its starting files: its job in SOUL.md, empty instructions and memory, and no first-run file.
    const folder = folderOf(engine, botId);
    const text = (name: string) => readFileSync(join(folder, name), "utf8");
    expect(text("SOUL.md")).toBe(`${JOB}\n`);
    expect(text("AGENTS.md")).toBe("");
    expect(text("MEMORY.md")).toBe("");
    expect(text("CLAUDE.md")).toBe("@AGENTS.md\n");
    expect(existsSync(join(folder, "BOOTSTRAP.md"))).toBe(false);
    const files = ownBytes(engine, botId);

    // Its first run, the request New bot sent: its agent was told its name and its job in its own
    // folder, and given no first-run sequence.
    const given = engine.sessions.filter((each) => each.cwd === folder);
    expect(given).toHaveLength(1);
    const { instructions } = given[0]!;
    expect(instructions.startsWith(`${JOB}\n`)).toBe(true);
    expect(instructions).toMatch(
      /You are \S*Marrow\S*, a bot in Clawtrate\. That is your name, whatever your own files say\./,
    );
    expect(instructions).not.toMatch(/BOOTSTRAP/);
    expect(engine.turns.map((each) => each.text)).toEqual([FIRST_ASK]);
    await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toHaveCount(1);

    // The app shows it as itself: selected, by its name, drawn as the creature chosen.
    await expect(botRow(page, "Marrow")).toHaveAttribute("aria-current", "true");
    await expect(
      botRow(page, "Marrow").locator('svg.creature[data-family="shellfolk"]'),
    ).toBeVisible();
    await expect(page.locator(".title-pill-name")).toHaveText("Marrow");

    // After its run: the same name, picture and files.
    expect(engine.owner.bot(botId)).toMatchObject({ name: "Marrow", pictureRev: 1 });
    expect((await pictureOf(engine, botId))?.choice).toEqual(CHOSEN);
    expect(ownBytes(engine, botId)).toEqual(files);
    expect(existsSync(join(folder, "BOOTSTRAP.md"))).toBe(false);

    await engine.close();
    expect(
      engine.record(
        "SELECT name, picture_json, name_by, previous_name FROM bots WHERE id = ?",
        botId,
      ),
    ).toEqual([
      { name: "Marrow", picture_json: '"picture.png"', name_by: null, previous_name: null },
    ]);
    expect(
      engine.record(
        `SELECT turns.status, messages.role, messages.text FROM turns
           JOIN tasks ON tasks.id = turns.task_id
           JOIN messages ON messages.id = turns.message_id WHERE tasks.bot_id = ?`,
        botId,
      ),
    ).toEqual([{ status: "finished", role: "person", text: FIRST_ASK }]);
  } finally {
    await engine.remove();
  }
});

test("F-552: a bot renames itself through the engine, with its own line and Undo, on both apps; the second app sends no rename of its own", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const engine = await startAccountsEngine({ claude: true, codex: true });
  const second = await browser.newPage();
  try {
    // "#take-name <name>": the bot calls the engine's rename_bot with that name, then says so.
    engine.plays.push((text) => {
      const name = /^#take-name (.+)$/.exec(text)?.[1];
      if (name === undefined) return undefined;
      return [
        { type: "tool", id: "rename", tool: "rename_bot", input: { name } },
        { type: "say", pieces: [`${name} it is.`] },
      ];
    });
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const botId = await newBot(page, engine, "Bramwell");
    const picture = await pictureOf(engine, botId);
    expect(picture?.choice).toEqual(CHOSEN);
    const files = ownBytes(engine, botId);

    // A second app, on another computer, paired with the engine, Bramwell's conversation open.
    const { frames } = await engine.openPaired(second);
    await botRow(second, "Bramwell").click();
    const secondTranscript = second.getByTestId("transcript");
    await expect(
      secondTranscript.locator('.msg[data-role="user"]').getByText(FIRST_ASK),
    ).toBeVisible();

    // Renamed at once, by the engine, with the bot's own line and Undo naming the name it puts back.
    const field = page.getByTestId("composer-input");
    await field.fill("#take-name Corvina");
    await field.press("Enter");
    const line = page.getByTestId("engine-line");
    await expect(line.getByRole("status")).toHaveText("Bramwell renamed itself to Corvina.");
    await expect(
      page.getByTestId("transcript").getByText("Corvina it is.", { exact: true }),
    ).toBeVisible();
    const renamed = engine.owner.bot(botId)!;
    expect(renamed).toMatchObject({
      name: "Corvina",
      nameBy: "bot",
      previousName: "Bramwell",
      pictureRev: 1,
    });
    expect(renamed.renameId).not.toBeNull();
    expect(botJson(engine, botId)).toMatchObject({ name: "Corvina", picture: "picture.png" });
    // Only the name: the picture and the bot's own files as they were.
    expect(await pictureOf(engine, botId)).toEqual(picture);
    expect(ownBytes(engine, botId)).toEqual(files);
    await expect(page.locator(".title-pill-name")).toHaveText("Corvina");
    await expect(botRow(page, "Corvina")).toBeVisible();

    // The second app shows the same line and the new name.
    const secondLine = second.getByTestId("engine-line");
    await expect(secondLine.getByRole("status")).toHaveText("Bramwell renamed itself to Corvina.");
    await expect(botRow(second, "Corvina")).toBeVisible();

    // Undo puts the name back in the engine, and both apps say so.
    await line.getByRole("button", { name: "Undo: back to Bramwell" }).click();
    await expect(line.getByRole("status")).toHaveText("Back to Bramwell.");
    await expect.poll(() => engine.owner.bot(botId)?.name).toBe("Bramwell");
    expect(engine.owner.bot(botId)).toMatchObject({ nameBy: "person", previousName: null });
    expect(botJson(engine, botId)).toMatchObject({ name: "Bramwell", picture: "picture.png" });
    expect(await pictureOf(engine, botId)).toEqual(picture);
    expect(ownBytes(engine, botId)).toEqual(files);
    await expect(line.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
    await expect(page.locator(".title-pill-name")).toHaveText("Bramwell");
    await expect(secondLine.getByRole("status")).toHaveText("Back to Bramwell.");
    await expect(secondLine.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
    await expect(botRow(second, "Bramwell")).toBeVisible();

    // A fresh rename to the same name is a new one: applied again, with a line of its own.
    await field.fill("#take-name Corvina");
    await field.press("Enter");
    await expect(page.getByTestId("transcript").getByText("Corvina it is.")).toHaveCount(2);
    await expect(line.last().getByRole("status")).toHaveText("Bramwell renamed itself to Corvina.");
    await expect(line.first().getByRole("status")).toHaveText("Back to Bramwell.");
    await expect.poll(() => engine.owner.bot(botId)?.name).toBe("Corvina");
    await expect(secondLine).toHaveCount(2);
    await expect(secondLine.last().getByRole("status")).toHaveText(
      "Bramwell renamed itself to Corvina.",
    );

    // Throughout, the second app only read and followed: it sent the engine no rename, Undo or
    // other change of the bot, and no command at all. Its only call names the agent kinds it
    // reads, once as each of its connections is welcomed (pairing, then its own session): that
    // changes nothing in the engine's record.
    const sent = frames.map((frame) => JSON.parse(frame) as { t: string; kind?: string });
    expect(sent.some((frame) => frame.t === "follow")).toBe(true);
    expect(sent.some((frame) => frame.t === "read" && frame.kind === "bot.picture")).toBe(true);
    expect(sent.filter((frame) => frame.t === "command")).toEqual([]);
    expect(
      sent.filter((frame) => frame.t === "call" && frame.kind !== "connection.understands"),
    ).toEqual([]);

    await engine.close();
    expect(
      engine.record("SELECT name, name_by, previous_name FROM bots WHERE id = ?", botId),
    ).toEqual([{ name: "Corvina", name_by: "bot", previous_name: "Bramwell" }]);
    // The two lines of its own renames in its task, the first undone.
    expect(
      engine
        .record(
          `SELECT messages.line_json FROM messages JOIN tasks ON tasks.id = messages.task_id
             WHERE tasks.bot_id = ? AND messages.line_json IS NOT NULL ORDER BY messages.rowid`,
          botId,
        )
        .map((row) => JSON.parse(String(row.line_json)))
        .map(({ kind, from, to, undone }) => ({ kind, from, to, undone })),
    ).toEqual([
      { kind: "bot-renamed", from: "Bramwell", to: "Corvina", undone: true },
      { kind: "bot-renamed", from: "Bramwell", to: "Corvina", undone: false },
    ]);
  } finally {
    await second.close();
    await engine.remove();
  }
});
