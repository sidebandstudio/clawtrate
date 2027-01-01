// What a bot does to the person's bots, and to its own access, when they ask it to in the chat
// (#3873), on the engine with scripted agents (asked-in-chat.ts).

import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";
import { askingPip } from "./asked-in-chat.ts";

const NOT_ASKED = "You can change this only when the person asks you to in the chat.";

test("#3873: a bot copies one of the person's bots and deletes one after a card, Undo takes each back, and another bot's message does neither", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const { ask, card, allow, undone, status, row, unasked } = await askingPip(page, engine, {
      more: ["Moss"],
    });
    await ask(["copy_bot", { bot: "Moss", name: "Fern" }]);
    const copied = "Pip made a copy of Moss, called Fern.";
    await expect(status(copied)).toBeVisible();
    await expect(row("Fern")).toHaveCount(1);
    await page
      .getByTestId("engine-line")
      .filter({ hasText: copied })
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(status("Fern was removed.")).toBeVisible();
    await expect(row("Fern")).toHaveCount(0);

    await ask(["delete_bot", { bot: "Moss" }]);
    await expect(card).toBeVisible();
    await expect(row("Moss")).toHaveCount(1);
    await allow("Delete Moss?", "You can put it back in Settings on your computer.");
    await expect(status("Pip deleted Moss.")).toBeVisible();
    await expect(row("Moss")).toHaveCount(0);
    await undone("Pip deleted Moss.", "Moss is back.");
    await expect(row("Moss")).toHaveCount(1);

    await unasked("delete_bot", { bot: "Moss" }, NOT_ASKED);
    await expect(row("Moss")).toHaveCount(1);
  } finally {
    await engine.remove();
  }
});

test("#9152: asked for a deleted bot, any bot puts it back at once with no card, and another bot's message doesn't", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const { ask, open, allow, card, status, row, said, unasked } = await askingPip(page, engine, {
      more: ["Moss"],
    });
    await ask(["delete_bot", { bot: "Moss" }]);
    await allow("Delete Moss?");
    await expect(row("Moss")).toHaveCount(0);
    await unasked("put_back_bot", { bot: "Moss" }, "You can put a bot back only when the person");
    await expect(row("Moss")).toHaveCount(0);

    await open("Kit");
    await ask(["put_back_bot", { bot: "moss" }]);
    const line = page.getByTestId("engine-line").filter({ hasText: "Kit put Moss back." });
    await expect(line).toBeVisible();
    await expect(row("Moss")).toHaveCount(1);
    await expect(card).toHaveCount(0);
    await expect(said("Moss is back, with its chats, memory and files.")).toBeVisible();
    // The line of its delete in the other chat says so too.
    await open("Pip");
    await expect(status("Moss is back.")).toBeVisible();
  } finally {
    await engine.remove();
  }
});

test("#9117: asked to delete itself, a bot goes after one press on its card, and Undo right after is for that delete alone", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const { ask, card, row, transcript, botId } = await askingPip(page, engine);
    await ask(["delete_bot", { bot: "Pip" }]);
    await expect(card).toContainText("Delete Pip?");
    await expect(row("Pip")).toHaveCount(1);
    // What is typed and not sent is there again after Undo.
    await page.getByTestId("composer-input").fill("Water the beds");
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(row("Pip")).toHaveCount(0);
    const notice = page.locator(".rail-notice").filter({ hasText: "Pip was deleted" });
    await notice.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(row("Pip")).toHaveCount(1);
    await expect(transcript).toContainText("#call delete_bot");
    await expect(page.getByTestId("composer-input")).toHaveValue("Water the beds");

    // Deleted from elsewhere with the same chat open, the old yes on its card offers nothing.
    await expect(notice).toHaveCount(0);
    await engine.owner.command("bot.remove", { botId, stopWork: true });
    await expect(row("Pip")).toHaveCount(0);
    await expect(row("Kit")).toHaveCount(1);
    await expect(notice).toHaveCount(0);
  } finally {
    await engine.remove();
  }
});

test("#3873: a bot stops taking other bots' messages, stops reading About you and asks again before a command, each with Undo, and gets more access back only after a card", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  const command = "sprinkler --zone back";
  engine.plays.push((text) =>
    text === "Water the back beds"
      ? [
          {
            ...{ type: "ask", id: "sprinkler", kind: "approval", prompt: "Run the sprinkler?" },
            options: [
              { id: "accept", label: "Allow once" },
              { id: "decline", label: "Deny" },
            ],
            action: { kind: "command", command, exact: true },
          },
        ]
      : undefined,
  );
  try {
    const { ask, send, card, allow, undone, status, botId, unasked } = await askingPip(
      page,
      engine,
      { asks: true },
    );
    const bot = () => engine.owner.bot(botId);

    await ask(["set_messages_from", { on: false }]);
    const closed = "Pip no longer takes messages from other bots.";
    await expect(status(closed)).toBeVisible();
    await expect.poll(() => bot()?.closedTo).toBe("all");
    await undone(closed, "Pip takes messages from Kit again.");
    await expect.poll(() => bot()?.closedTo ?? null).toBeNull();

    await ask(["set_reads_about_you", { on: false }]);
    const stopped = "Pip no longer reads About you.";
    await expect(status(stopped)).toBeVisible();
    await expect.poll(() => bot()?.usesProfile).toBe(false);
    await undone(stopped, "Pip reads About you again.");
    await expect.poll(() => bot()?.usesProfile).toBe(true);
    await ask(["set_reads_about_you", { on: false }]);
    await expect.poll(() => bot()?.usesProfile).toBe(false);
    await ask(["set_reads_about_you", { on: true }]);
    await expect(card).toBeVisible();
    expect(bot()?.usesProfile).toBe(false);
    await allow("Let Pip read About you?");
    await expect.poll(() => bot()?.usesProfile).toBe(true);

    // The person said Always allow to a command once.
    await send("Water the back beds");
    await card.getByRole("button", { name: "Always allow" }).click();
    await expect.poll(() => bot()?.allowed).toMatchObject([{ kind: "command", command }]);
    await ask(["ask_again", { action: command }]);
    const again = `Pip asks again before running ${command}.`;
    await expect(status(again)).toBeVisible();
    await expect.poll(() => bot()?.allowed ?? []).toEqual([]);
    await undone(again, `Pip may run ${command} without asking, as before.`);
    await expect.poll(() => bot()?.allowed).toMatchObject([{ kind: "command", command }]);

    await unasked("set_messages_from", { on: false }, NOT_ASKED);
    expect(bot()?.closedTo ?? null).toBeNull();
  } finally {
    await engine.remove();
  }
});
