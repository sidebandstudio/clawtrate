import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import type { AgentAdapter } from "../packages/agents/src/index.ts";
import { joinHome, setWork, startWork } from "../packages/engine/src/work.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { startComputer } from "./joined-engines.ts";
import { openBot, say, transcript } from "./searching.ts";
import { seedBot } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

test("#8363: a bot on another computer replies, asks for approval, stops and runs a waiting message once after a disconnect, before the computer is removed", async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "bot-elsewhere-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const { engine, owner, serve } = await startComputer(dir, "studio", stops);
    const home = join(dir, "work");
    setWork(home, { on: true });
    const { code } = (await owner.call("machine.code.create", {})) as { code: string };
    const address = `ws://127.0.0.1:${engine.port}`;
    await joinHome(home, { address, engineId: engine.engineId }, code, "Spare laptop");
    const laptop = await startComputer(dir, "laptop", stops, home);

    // Count starts there too: the same run handed over twice would still be one run here.
    const starts: string[] = [];
    const scripted = scriptedAgents().get("codex")!;
    const codex: AgentAdapter = {
      ...scripted,
      look: async () => ({ found: true, signedIn: true }),
      capabilities: () => ({ ...scripted.capabilities(), permissionModes: ["ask"] }),
      async openSession(input) {
        const session = await scripted.openSession(input);
        return {
          ...session,
          startTurn(turn) {
            starts.push(turn.turnId);
            return session.startTurn(turn);
          },
        };
      },
    };
    const connect = () => {
      const link = new AbortController();
      const { done } = startWork({
        home,
        own: laptop.engine.own!,
        agents: new Map([["codex", codex]]),
        env: {},
        signal: link.signal,
      });
      return () => {
        link.abort();
        return done;
      };
    };
    let disconnect = connect();
    stops.unshift(() => disconnect());

    const url = await serve();
    const botId = await seedBot(url, "Wren");
    await openBot(page, url, "Wren");
    const main = () => owner.state.tasksByBot[botId]?.find((each) => each.isMain)?.key;
    await expect.poll(main).toBeDefined();
    const task = main()!;
    owner.follow(task);
    const turns = () => owner.record(task)?.turns ?? [];
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const worksOn = page.getByTestId("works-on");
    await worksOn.click();
    const choice = page.getByRole("menuitemradio", { name: /^Spare laptop/ });
    await expect(choice).toContainText("Connected");
    await choice.click();
    await page.getByRole("button", { name: "Move to Spare laptop" }).click();
    await expect(worksOn).toHaveAccessibleName("Works on: Spare laptop");

    const chat = transcript(page);
    await say(page, "Say hello");
    await expect(chat.getByText("Hello from the scripted bot.", { exact: true })).toBeVisible();
    await say(page, "Ask for approval");
    const approval = page.getByTestId("approval-card");
    await expect(approval).toContainText("Turn on the hose?");
    await approval.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(chat.getByText("The hose is on.", { exact: true })).toBeVisible();

    await say(page, "Please wait");
    const working = chat.getByText("Working on it.", { exact: true });
    await expect(working).toBeVisible();
    await page.getByRole("button", { name: "Stop Wren" }).click();
    await expect(chat.getByTestId("stop-note")).toContainText("Stopped");

    await say(page, "Please wait again");
    await expect(working).toHaveCount(2);
    await disconnect();
    await expect(chat.getByTestId("cut-off-note")).toHaveText(
      "Spare laptop disconnected. We couldn't confirm how this run ended. Check what Wren did before you send it again.",
    );
    await expect(page.getByTestId("status-strip")).toContainText("Spare laptop isn't connected");

    await say(page, "Point at row 4");
    const waiting = page.getByTestId("shelf-row");
    await expect(waiting).toContainText("Sends when Spare laptop is back");
    await expect(waiting).toContainText("Point at row 4");
    const statuses = () => turns().map(({ status }) => status);
    const previous = ["finished", "finished", "stopped", "failed"];
    await expect.poll(statuses).toEqual([...previous, "queued"]);
    const queued = turns()[4]!.id;
    expect(starts).toHaveLength(4);

    disconnect = connect();
    await expect(chat.getByText("See row 4.", { exact: true })).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await expect.poll(statuses).toEqual([...previous, "finished"]);
    expect(turns()[4]!.id).toBe(queued);
    expect(starts).toEqual(turns().map(({ id }) => id));

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings
      .getByRole("button", { name: /^Computers/ })
      .first()
      .click();
    const row = settings.locator('[data-machine="work"]').filter({ hasText: "Spare laptop" });
    await expect(row).toContainText("Connected");
    await row.locator(".mh-open").click();
    await settings.getByRole("button", { name: /^Remove Spare laptop from/ }).click();
    const sheet = page.getByTestId("work-machine-remove");
    await expect(sheet.getByTestId("work-remove-bots")).toContainText("Wren");
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(settings.getByTestId("machine-removed")).toContainText("Removed Spare laptop");
    await expect(row).toHaveCount(0);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});
