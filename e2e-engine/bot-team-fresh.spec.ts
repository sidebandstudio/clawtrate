// Only the original chat has read mail. Model that read in the engine's record without
// connecting to Google, then use the actual proposal, review and save path in a new chat.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { teamAsk } from "../apps/desktop/src/engine/scripted-agents.ts";
import { openRecord } from "../packages/engine/src/index.ts";
import { briefWords } from "./brief-words.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer } from "./viewer.ts";

test("#6514 #4322 #4325: a fresh proposal leads to an empty Team chat, June returns its file and Main keeps its draft", async ({
  page,
}) => {
  const request = "Have June check the listing and send it back.";
  const brief = "Check the number of rooms.";
  const answer = "The flat has three rooms.";
  const closing = "June confirmed three rooms.";
  const change = "Change the bot team Homes so that we look near the park.";
  const goal = "Find a flat near the park.";
  let target: { team: string; revision: number } | undefined;
  const own = await startScriptEngine({
    answer(turn) {
      if (turn.text === request)
        return [
          {
            type: "tool",
            id: "ask-june",
            tool: "message_bot",
            input: { bot: "June", message: brief, files: turn.files.map((file) => file.path) },
          },
        ];
      if (briefWords(turn).includes(brief))
        return [
          {
            type: "tool",
            id: "return-listing",
            tool: "send_file",
            input: { path: "received/listing.txt" },
          },
          { type: "say", pieces: [answer] },
        ];
      if (briefWords(turn).includes(answer)) return [{ type: "say", pieces: [closing] }];
      if (turn.text === change && target)
        return [
          { type: "tool", id: "teams", tool: "list_bot_teams", input: {} },
          { type: "tool", id: "revise", tool: "propose_bot_team", input: { ...target, goal } },
          { type: "say", pieces: ["Review the new goal."] },
        ];
      return undefined;
    },
  });
  try {
    const pip = await seedBot(own.url, "Pip", "full");
    const june = await seedBot(own.url, "June", "full");
    await own.drop();
    const record = openRecord(join(own.home, "record.sqlite"));
    try {
      const main = record.view((state) => state.mainTask(pip))!.id;
      record.markGmailRead(pip, main);
      expect(record.view((state) => state.googleReadIn(main))).toEqual(["mail"]);
    } finally {
      record.close();
    }
    await own.back();
    const viewer = await openViewer(own.url);
    try {
      await page.goto(own.url);
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Pip(,|$)/ })
        .click();
      const tasks = page.getByRole("list", { name: "Pip's tasks" });
      const main = tasks.getByTestId("main-task");
      await expect(main).toHaveAttribute("aria-current", "true");
      const box = page.getByTestId("composer-input");
      const words = "Keep the supplier note here.";
      await box.fill(words);
      const chips = page.locator(".composer .attachments .chip > b");
      const paste = async (name: string, contents: string) => {
        await box.evaluate(
          (input, file) => {
            const data = new DataTransfer();
            data.items.add(new File([file.contents], file.name, { type: "text/plain" }));
            input.dispatchEvent(
              new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
            );
          },
          { name, contents },
        );
        await expect(chips).toHaveText([name]);
        await expect(page.locator(".composer .attachments [aria-busy]")).toHaveCount(0);
      };
      await paste("private.txt", "Keep this separate.");
      await page.keyboard.press("ControlOrMeta+,");
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Bot teams", exact: true })
        .click();
      await page.getByTestId("describe-team").click();
      const sheet = page.getByTestId("describe-team-sheet");
      await sheet.getByTestId("describe-team-bot").click();
      await page.getByRole("menuitemradio", { name: "Pip" }).click();
      await sheet.getByTestId("describe-new-chat").click();
      await expect(box).toBeFocused();
      await expect(box).toHaveValue("Set up a bot team to ");
      await expect(chips).toHaveCount(0);
      const selected = tasks.locator('[data-testid="task"][aria-current="true"]');
      await expect(selected).toHaveCount(1);
      const proposalKey = await selected.getAttribute("data-key");
      expect(proposalKey).toBeTruthy();
      expect(own.turns).toHaveLength(0);

      await page.keyboard.type("find a flat, with Pip and June");
      await box.press("Enter");
      const card = page.getByTestId("transcript").getByTestId("team-proposal");
      await expect(card.getByRole("heading")).toHaveText("New bot team: Homes");
      expect(own.turns).toHaveLength(1);
      expect(own.turns[0]!.text).toBe(teamAsk("Pip", "June"));
      expect(own.turns[0]!.files).toEqual([]);
      expect(own.turns[0]!.history ?? "").not.toContain(words);
      expect(own.turns[0]!.context ?? "").not.toContain(words);
      expect(viewer.state().botTeams).toEqual([]);
      await card.getByRole("button", { name: "Review" }).click();
      const review = page.getByTestId("bot-team-sheet");
      await review.getByRole("radio", { name: "Team chat" }).check();
      await review.getByRole("button", { name: "Create team" }).click();
      await expect(card).toContainText("Created the bot team Homes.");
      await expect
        .poll(() => viewer.state().botTeams)
        .toMatchObject([
          {
            name: "Homes",
            leadBotId: pip,
            route: "open",
            chatKey: null,
            members: [
              { botId: pip, role: "Plans the week" },
              { botId: june, role: "Reads the listings" },
            ],
          },
        ]);
      const team = viewer.state().botTeams![0]!;
      await card.getByTestId("open-team").click();
      await page.getByTestId("open-team-chat").click();
      await expect(page.locator(".team-start h2")).toHaveText("Homes");
      await expect(box).toHaveValue("");
      await expect(chips).toHaveCount(0);
      await expect(card).toHaveCount(0);
      const chat = await selected.getAttribute("data-key");
      expect(chat).toBeTruthy();
      expect(chat).not.toBe(proposalKey);
      await expect.poll(() => viewer.state().botTeams?.[0]?.chatKey).toBe(chat);
      expect(own.turns).toHaveLength(1);

      const listing = "Rooms: 3\nPrice: 800\n";
      await box.fill(request);
      await paste("listing.txt", listing);
      await box.press("Enter");
      const transcript = page.getByTestId("transcript");
      const juneReply = transcript.getByRole("article", { name: "June", exact: true });
      await expect(juneReply).toContainText(answer);
      await expect(transcript.locator("[data-closing]")).toContainText(closing);
      await expect
        .poll(() =>
          Object.values(viewer.state().tasksByBot)
            .flat()
            .filter((task) => task?.startedByBot === pip)
            .map((task) => task?.botId),
        )
        .toEqual([june]);
      expect(own.turns).toHaveLength(4);
      expect(own.turns[1]!.text).toBe(request);
      expect(own.turns[1]!.files.map((file) => file.name)).toEqual(["listing.txt"]);
      const helper = own.turns[2]!;
      expect(briefWords(helper).split("\n")[0]).toBe(brief);
      expect(helper.files).toMatchObject([{ fromBot: true, name: "listing.txt" }]);
      expect(readFileSync(helper.files[0]!.path, "utf8")).toBe(listing);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        juneReply.getByRole("button", { name: "Save listing.txt" }).click(),
      ]);
      expect(readFileSync((await download.path())!, "utf8")).toBe(listing);

      // A change starts in another empty task. Saving just the goal keeps the team and chat.
      await page.getByTestId("team-heading").click();
      await page.getByTestId("who-can-see").getByRole("button", { name: "Bot teams" }).click();
      await page.getByTestId("ask-team-new-chat").click();
      await expect(box).toHaveValue("Change the bot team Homes so that ");
      await expect(chips).toHaveCount(0);
      const changeKey = await selected.getAttribute("data-key");
      expect(changeKey).toBeTruthy();
      expect([proposalKey, chat]).not.toContain(changeKey);
      expect(own.turns).toHaveLength(4);
      target = { team: team.id, revision: team.revision };
      await box.fill(change);
      await box.press("Enter");
      await expect(card.getByRole("heading")).toHaveText("Bot team change: Homes");
      await card.getByTestId("review-team").click();
      await expect(review.getByRole("radio", { name: "Team chat" })).toBeChecked();
      expect(viewer.state().botTeams).toEqual([{ ...team, chatKey: chat }]);
      await review.getByRole("button", { name: "Save changes" }).click();
      await expect(card).toContainText("Updated the bot team Homes.");
      await expect
        .poll(() => viewer.state().botTeams)
        .toEqual([{ ...team, chatKey: chat, goal, revision: team.revision + 1 }]);
      expect(own.turns[4]!.text).toBe(change);
      expect(own.turns[4]!.files).toEqual([]);
      for (const turn of own.turns) {
        expect(JSON.stringify(turn)).not.toContain(words);
        expect(JSON.stringify(turn)).not.toContain("private.txt");
      }

      // A newly pasted file belongs to this web page. Check the actual return to
      // Main and its bytes here, before reloading the proposal receipt.
      if ((await main.count()) === 0) await tasks.locator(".show-all").click();
      await main.click();
      await expect(box).toHaveValue(words);
      await expect(chips).toHaveText(["private.txt"]);
      expect(own.turns).toHaveLength(5);
      await expect(main).toHaveAttribute("aria-current", "true");
      await expect(card).toHaveCount(0);

      // Only this separate send from Main may deliver the note and the attachment.
      await box.press("Enter");
      await expect.poll(() => own.turns.length).toBe(6);
      const sent = own.turns[5]!;
      expect(sent.text).toBe(words);
      expect(sent.files.map((file) => [file.name, readFileSync(file.path, "utf8")])).toEqual([
        ["private.txt", "Keep this separate."],
      ]);
      const proposal = tasks.locator(`[data-key="${proposalKey}"]`);
      if ((await proposal.count()) === 0) await tasks.locator(".show-all").click();
      await proposal.click();
      await expect(card).toContainText("Created the bot team Homes.");
      await page.reload();
      await expect(card).toContainText("Created the bot team Homes.");
      await expect(page.getByTestId("transcript")).not.toContainText(words);
      expect(own.turns).toHaveLength(6);
    } finally {
      viewer.close();
    }
  } finally {
    await own.stop();
  }
});
