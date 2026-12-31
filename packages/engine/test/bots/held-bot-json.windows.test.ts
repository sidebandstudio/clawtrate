// A bot's `bot.json` that another program really holds open on Windows, as a virus scanner or a backup
// does (#8612): the bot keeps what it was given, for no use until the file can be opened again.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { checkBots, createBot, createBotResolver } from "../../src/index.ts";
import { heldOpen } from "../held-open.ts";
import { recordPath, testConnection, testRecord } from "../helpers.ts";
import { keepFolderHelper } from "../socket.ts";

keepFolderHelper();

const botId = "bot-1";

/** A bot in a real folder, with an account it may read and a linked Slack conversation. */
function given() {
  const botsRoot = tempDir("bots-");
  createBot(botsRoot, { id: botId, name: "Bot", job: "Helps.", agent: "codex", at: 0 });
  const path = recordPath();
  const record = testRecord(path, { botsRoot, newId: randomUUID });
  const { connectionId } = testConnection(record, botId);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("UPDATE connections SET subject_key = 'known'");
  db.exec(`INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id, sender_id,
    person_id, bot_id, audience, name, linked_at)
    VALUES ('link-1', 'slack', 'slack:W1', 'W1', 'U1', 'U1', 'me', '${botId}', 'private', '', 1)`);
  return {
    ...{ record, botsRoot },
    file: join(botsRoot, botId, "bot.json"),
    resolve: createBotResolver({ record, botsRoot, rules: "" }),
    has: () => ({
      grants: record.shell().connections![0]!.grants.length,
      links: db.prepare("SELECT id FROM chat_links").all().length,
      use: record.view((state) => state.grantUse(connectionId, botId, "read")),
    }),
  };
}

describe.runIf(process.platform === "win32")("bot.json held open on Windows", () => {
  it("#8612: a run while another program holds bot.json takes nothing from the bot for good", async () => {
    const f = given();
    expect(await f.resolve(botId)).not.toHaveProperty("withoutAccounts");
    const held = await heldOpen(f.file, "None");
    expect(await f.resolve(botId)).toMatchObject({ withoutAccounts: true });
    expect(f.has()).toEqual({ grants: 1, links: 1, use: "held" });
    await held.release();
    expect(await f.resolve(botId)).not.toHaveProperty("withoutAccounts");
    expect(f.has()).toEqual({ grants: 1, links: 1, use: "allow" });
  }, 60_000);

  it("#8612: a start of the engine while another program holds bot.json takes nothing from the bot for good", async () => {
    const f = given();
    const held = await heldOpen(f.file, "None");
    await checkBots(f);
    expect(f.has()).toEqual({ grants: 1, links: 1, use: "held" });
    await held.release();
    await checkBots(f);
    expect(f.has()).toEqual({ grants: 1, links: 1, use: "allow" });
  }, 60_000);
});
