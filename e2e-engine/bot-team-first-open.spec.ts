// The first Open chat of a team, against a real engine: the engine has made the chat and answered,
// and the window hears of it only later. One press opens that chat, not the older one of its name.
import { expect, test } from "@playwright/test";
import type { BridgeClientMessage, BridgeServerMessage } from "../packages/core/src/index.ts";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer, stampOf } from "./viewer.ts";

for (const route of ["lead", "open"] as const)
  test(`#6517: one press opens a new ${route === "lead" ? "private" : "shared"} team chat that is listed late, beside an older chat of its name`, async ({
    page,
  }) => {
    const own = await startRecordingEngine();
    const viewer = await openViewer(own.url);
    try {
      const pip = await seedBot(own.url, "Pip");
      const june = await seedBot(own.url, "June");
      const team = {
        ...{ name: "Stock count", goal: "Count the boxes.", example: "", leadBotId: pip },
        members: [pip, june].map((botId) => ({ botId, role: "" })),
      };
      // An older chat of the same team, left behind when the team's way of answering changed.
      const { teamId } = await viewer.call<{ teamId: string }>({
        ...{ type: "createBotTeam", team: { ...team, route: route === "lead" ? "open" : "lead" } },
        stamp: stampOf(viewer),
      });
      const older = await viewer.call<{ key: string }>({
        ...{ type: "openBotTeamChat", teamId, stamp: stampOf(viewer) },
      });
      const teamNow = () => viewer.state().botTeams?.find((each) => each.id === teamId);
      await expect.poll(() => teamNow()?.chatKey).toBe(older.key);
      await viewer.call({
        ...{ type: "updateBotTeam", teamId, revision: teamNow()!.revision },
        ...{ team: { ...team, route }, stamp: stampOf(viewer) },
      });
      await expect.poll(() => teamNow()?.chatKey).toBeNull();
      const keys = () => (viewer.state().tasksByBot[pip] ?? []).map((task) => task.key);
      const before = keys();

      // The answer passes at once. Everything the host says of its state after the press waits.
      const sent: string[] = [];
      const held: BridgeServerMessage[] = [];
      let tell = (_said: BridgeServerMessage) => {};
      let holding = false;
      let answer: { key: string; botId: string } | undefined;
      await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
        const server = ws.connectToServer();
        tell = (said) => ws.send(JSON.stringify(said));
        let opening: string | undefined;
        ws.onMessage((message) => {
          const { id, command } = JSON.parse(String(message)) as BridgeClientMessage;
          if (/^(openBotTeamChat|createBotTeam|updateBotTeam|new|create|send)/.test(command.type))
            sent.push(command.type);
          if (command.type === "openBotTeamChat") {
            opening = id;
            holding = true;
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const said = JSON.parse(String(message)) as BridgeServerMessage;
          if (holding && said.type !== "result") return void held.push(said);
          ws.send(message);
          if (said.type === "result" && said.id === opening && said.ok)
            answer = said.value as { key: string; botId: string };
        });
      });

      await page.goto(own.url);
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Pip(,|$)/ })
        .click();
      const box = page.getByTestId("composer-input");
      await box.fill("Keep these figures here.");
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles({ name: "boxes.csv", mimeType: "text/csv", buffer: Buffer.from("12,17\n") });
      const file = page.locator(".composer").getByText("boxes.csv");
      await expect(file).toBeVisible();

      await page.keyboard.press("ControlOrMeta+,");
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Bot teams", exact: true })
        .click();
      const settings = page.getByTestId("settings");
      const open = settings.getByTestId("open-team-chat");
      sent.length = 0;
      await open.click();
      await expect.poll(() => answer).toBeDefined();
      // The engine has the new chat, and another window lists it. This one hasn't heard.
      await expect.poll(() => teamNow()?.chatKey).toBe(answer!.key);
      await expect.poll(() => held.length).toBeGreaterThan(0);
      expect(answer!.key).not.toBe(older.key);
      const waits = async () => {
        await expect(open).toBeDisabled();
        await expect(settings.getByRole("alert")).toHaveCount(0);
      };
      await waits();
      // The team's own row first, naming the chat, and only then the task it names.
      const tasks: BridgeServerMessage[] = [];
      for (const said of held.splice(0)) {
        if (said.type !== "patch") throw new Error(`A ${said.type} was held, not a patch`);
        const { tasksByBot, ...rest } = said.patch;
        tell({ type: "patch", patch: rest });
        if (tasksByBot) tasks.push({ type: "patch", patch: { tasksByBot } });
      }
      expect(tasks).not.toEqual([]);
      await waits();
      for (const said of [...tasks, ...held.splice(0)]) tell(said);
      holding = false;
      await expect(settings).toHaveCount(0);
      await expect(page.locator('[data-testid="task"][aria-current="true"]')).toHaveAttribute(
        "data-key",
        answer!.key,
      );
      await expect(page.getByTestId("team-heading")).toContainText("Stock count");
      await expect(box).toHaveValue("");
      await expect(file).toHaveCount(0);
      expect(sent).toEqual(["openBotTeamChat"]);

      // One chat more, the older one as it was, one team, and no bot was asked anything.
      expect(keys().sort()).toEqual([...before, answer!.key].sort());
      const chats = viewer.state().tasksByBot[pip]!.filter((task) => task.teamChat);
      expect(
        Object.fromEntries(chats.map((task) => [task.key, [task.title, task.teamChat!.route]])),
      ).toEqual({
        [older.key]: ["Stock count", route === "lead" ? "open" : "lead"],
        [answer!.key]: ["Stock count", route],
      });
      expect(viewer.state().botTeams).toHaveLength(1);
      expect(own.turns).toEqual([]);

      await page.getByRole("list", { name: "Pip's tasks" }).getByTestId("main-task").click();
      await expect(page.getByTestId("team-heading")).toHaveCount(0);
      await expect(box).toHaveValue("Keep these figures here.");
      await expect(file).toBeVisible();
    } finally {
      viewer.close();
      await own.stop();
    }
  });
