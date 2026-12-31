import { expect, test, type Page } from "@playwright/test";
import { openBotSettings } from "./bot-settings-page.ts";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot, seedWriteMemory } from "./seed.ts";
import { openViewer } from "./viewer.ts";

test("#8114: Share and Undo focus Stop sharing with the team announced once, and a second window can stop it", async ({
  page,
  context,
}) => {
  const selected = "Use the west entrance.";
  const other = "Leave the bike downstairs.";
  const received: string[] = [];
  const own = await startRecordingEngine({
    answer: (_text, opened, words) => {
      if (words === "Check the entrance") {
        received.push(opened);
        return [{ type: "say", pieces: ["Checked."] }];
      }
      if (words === "Ask once" || words === "Ask again")
        return [
          {
            type: "tool",
            id: "ask",
            tool: "message_bot",
            input: { bot: "June", message: "Check the entrance" },
          },
          { type: "say", pieces: ["Asked."] },
        ];
      return [{ type: "say", pieces: ["Done."] }];
    },
  });
  const viewer = await openViewer(own.url);
  try {
    const moss = await seedBot(own.url, "Moss", "full");
    const june = await seedBot(own.url, "June", "full");
    await seedWriteMemory(own.url, moss, "MEMORY.md", `- ${selected}\n- ${other}`);
    const openMoss = async (window: Page) => {
      await window.goto(own.url);
      await window
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Moss(,|$)/ })
        .and(window.getByTestId("bot"))
        .click();
    };
    const openNote = async (window: Page) => {
      await openMoss(window);
      const toggle = window.getByRole("button", { name: /^(Show|Hide) work panel$/ });
      await expect(toggle).toBeVisible();
      if ((await toggle.getAttribute("aria-label")) === "Show work panel") await toggle.click();
      await openBotSettings(window);
      await window.getByRole("button", { name: "Memory", exact: true }).click();
      const note = window
        .getByTestId("memory-page")
        .getByRole("listitem")
        .filter({ hasText: selected });
      await expect(note).toBeVisible();
      return note;
    };
    const note = await openNote(page);
    const memory = page.getByTestId("memory-page");
    const share = note.getByRole("button", { name: "Share with a team" });
    await expect(memory.getByRole("button", { name: "Share with a team" })).toHaveCount(0);

    const { gatewayId, target } = viewer.state().connection;
    const stamp = { gatewayId, target };
    const createTeam = (name: string) =>
      viewer.call<{ teamId: string }>({
        type: "createBotTeam",
        team: {
          name,
          leadBotId: moss,
          goal: "",
          example: "",
          route: "lead",
          members: [moss, june].map((botId) => ({ botId, role: "" })),
        },
        stamp,
      });
    const { teamId } = await createTeam("Research");
    await viewer.call({ type: "openBotTeamChat", teamId, stamp });

    const stop = (name: string) =>
      note.getByRole("button", { name: `Shared with ${name}. Stop sharing`, exact: true });
    const focused = async (name: string) => {
      await expect(stop(name)).toBeFocused();
      await expect(note.getByText(`Shared with ${name}`, { exact: true })).toBeVisible();
      await expect(stop(name)).toHaveAccessibleDescription("");
      await expect(stop(name)).toHaveCSS("outline-style", "solid");
      await expect(stop(name)).toHaveCSS("border-radius", /[1-9]/);
      await expect(
        page.locator('[role="status"], [aria-live]').filter({ hasText: `Shared with ${name}` }),
      ).toHaveCount(0);
      await expect(note.locator(".memory-sharing[tabindex]")).toHaveCount(0);
    };
    await expect(share).toBeVisible();
    const line = "Clawtrate gives these only to Moss, except the ones you share.";
    await expect(memory.getByText(line, { exact: true })).toBeVisible();
    await share.press("Enter");
    await expect(
      note.getByText(
        "June gets this note when it works in Research, and so do bots you add later. Clawtrate gives them none of Moss's other notes. Sharing doesn't change which files your bots can open.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(note.getByRole("button", { name: "Share", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await focused("Research");
    await expect(memory.getByText(line, { exact: true })).toBeVisible();
    await note.getByRole("button", { name: "Forget", exact: true }).click();
    const missing = memory.getByText(
      "A note shared with Research is missing. If it comes back, sharing resumes.",
      { exact: true },
    );
    await expect(missing).toBeVisible();
    const undo = memory.getByRole("button", { name: "Undo", exact: true });
    await undo.press("Enter");
    await expect(missing).toHaveCount(0);
    await focused("Research");
    await createTeam("Writing");
    await share.press("Enter");
    await note.getByRole("button", { name: "Share", exact: true }).press("Enter");
    await focused("Writing");
    const stops = note.getByRole("button", { name: /^Shared with .*\. Stop sharing$/ });
    await expect(stops).toHaveCount(2);
    await note.getByRole("button", { name: "Forget", exact: true }).press("Enter");
    await expect(missing).toBeVisible();
    await undo.press("Enter");
    await expect(stops).toHaveCount(2);
    await expect(stops.first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(stops.last()).toBeFocused();
    await stop("Writing").press("Enter");
    await expect(stop("Writing")).toHaveCount(0);
    await expect(stop("Research")).toBeVisible();
    const second = await context.newPage();
    const shared = await openNote(second);
    await openMoss(page);
    await page
      .getByRole("list", { name: "Moss's tasks" })
      .getByRole("button", { name: "Research", exact: true })
      .click();
    const ask = async (text: string, count: number) => {
      const box = page.getByTestId("composer-input");
      await box.fill(text);
      await box.press("Enter");
      await expect.poll(() => received.length).toBe(count);
      await expect(page.getByTestId("transcript").getByText("Asked.", { exact: true })).toHaveCount(
        count,
      );
    };
    await ask("Ask once", 1);
    expect(received[0]).toContain(selected);
    expect(received[0]).not.toContain(other);
    await shared.getByRole("button", { name: "Stop sharing" }).press("Enter");
    await expect(shared).toContainText(
      "Clawtrate stops giving them this note. A chat that already had it may still remember it.",
    );
    await ask("Ask again", 2);
    expect(received[1]).not.toContain(selected);
    expect(received[1]).not.toContain(other);
  } finally {
    viewer.close();
    await own.stop();
  }
});
