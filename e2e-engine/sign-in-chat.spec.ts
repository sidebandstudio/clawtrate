import { expect, test } from "@playwright/test";
import type { BridgeClientMessage } from "../packages/core/src/index.ts";
import { REPLY, startAccountsEngine } from "./accounts-engine.ts";
import { turnEnded } from "./turn-ended.ts";

test("#6507: Sign in checks Codex again, Back keeps the failed request and draft, and only Try again resends", async ({
  page,
}) => {
  const engine = await startAccountsEngine(
    { claude: false, codex: true },
    { notHere: ["claude"], signInHere: true },
  );
  try {
    const first = "Count the mugs.";
    const request = "Count the saucers.";
    const draft = "Leave the cups for later.";
    const answer = "Four saucers.";
    engine.plays.push((text) => {
      if (text !== request) return undefined;
      return engine.signed.codex
        ? [{ type: "say", pieces: [answer] }]
        : [{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }];
    });

    // Count attempts even if the engine refuses one before it reaches the scripted agent.
    const sends: string[] = [];
    page.on("websocket", (socket) => {
      if (!socket.url().includes("/bridge?")) return;
      socket.on("framesent", ({ payload }) => {
        const { command } = JSON.parse(String(payload)) as BridgeClientMessage;
        if (
          command.type === "sendMessage" ||
          command.type === "sendAgain" ||
          command.type === "retryNotRun"
        )
          sends.push(command.key);
      });
    });
    const { made } = await engine.owner.command("bot.create", {
      name: "Wren",
      agent: "codex",
      job: "Keeps the inventory.",
    });
    const bot = made[0]!;
    await expect
      .poll(() => engine.owner.bot(bot))
      .toMatchObject({ status: "ready", agent: "codex", subscription: "codex" });
    await engine.openAsOwner(page, { ownMac: true });
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Wren(,|$)/ })
      .click();
    const codex = () =>
      engine.ownerHost().client.state.engineAgents?.find((each) => each.agent === "codex");
    const chat = page.getByTestId("transcript");
    const field = page.getByTestId("composer-input");
    const send = async (text: string) => {
      await field.fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).click();
    };
    await send(first);
    await expect(chat.getByText(REPLY, { exact: true })).toBeVisible();
    await turnEnded(page, "Wren");

    // Only the stand-in knows it signed out. No refresh from Settings or from the test.
    expect(codex()).toMatchObject({ state: "ready", lookedAt: expect.any(Number) });
    const stale = codex()!.lookedAt!;
    const task = sends[0];
    expect(task).toBeTruthy();
    engine.signed.codex = false;
    await send(request);
    const card = chat.getByTestId("agent-missing");
    const repair = card.getByRole("button", { name: "Sign in", exact: true });
    const retry = card.getByRole("button", { name: "Try again", exact: true });
    await expect(card).toContainText("Codex isn't signed in");
    await expect(repair).toBeVisible();
    await expect(retry).toHaveCount(0);
    const run = await card.getAttribute("data-run");
    expect(run).toBeTruthy();
    await field.fill(draft);
    expect(codex()).toMatchObject({ state: "ready", lookedAt: stale });

    const dialog = page.getByRole("dialog");
    const signIn = dialog.getByRole("button", { name: "Sign in", exact: true });
    // The existing setup dialog calls the way back to the chat Done.
    const back = dialog.getByRole("button", { name: /^(Back( to chat)?|Done)$/ });
    const unchanged = async () => {
      await expect(dialog).toHaveCount(0);
      await expect(card).toHaveAttribute("data-run", run!);
      await expect(chat.getByText(REPLY, { exact: true })).toBeVisible();
      await expect(chat.locator('.msg[data-role="user"]')).toHaveText([first, request]);
      await expect(field).toHaveValue(draft);
      expect(engine.turns.map((turn) => turn.text)).toEqual([first, request]);
      expect(sends).toEqual([task, task]);
    };

    await repair.click();
    await expect.poll(() => codex()?.state).toBe("not-signed-in");
    expect(codex()!.lookedAt).toBeGreaterThan(stale);
    await expect(dialog).toContainText("Codex");
    await expect(signIn).toBeVisible();
    await expect(signIn).toBeEnabled();
    await back.click();
    await unchanged();
    await expect(repair).toBeVisible();
    await expect(retry).toHaveCount(0);
    expect(engine.asked).toEqual([]);

    await repair.click();
    await signIn.click();
    await expect.poll(() => engine.here.length).toBe(1);
    expect(engine.asked).toEqual([{ agent: "codex", home: undefined, away: false }]);
    await expect.poll(() => codex()?.signingIn).toBe(true);
    expect(sends).toEqual([task, task]);
    // Back leaves this computer's sign-in running. Reopening must not start another one.
    await back.click();
    await unchanged();
    await expect(repair).toBeVisible();
    await expect(retry).toHaveCount(0);
    await repair.click();
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await expect(signIn).toHaveCount(0);
    expect(engine.here[0]!.stopped).toBe(false);
    expect(engine.asked).toHaveLength(1);
    expect(sends).toEqual([task, task]);
    engine.here[0]!.finish("codex");
    await expect.poll(() => codex()?.state).toBe("ready");
    await expect(dialog.getByText("Ready", { exact: true }).or(retry).first()).toBeVisible();
    if (await dialog.isVisible()) await back.click();
    await unchanged();
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(chat.getByText(answer, { exact: true })).toBeVisible();
    await turnEnded(page, "Wren");
    expect(sends).toEqual([task, task, task]);
    expect(engine.turns.map((turn) => turn.text)).toEqual([first, request, request]);
    await engine.close();
    expect(
      engine.record(
        `SELECT status, subscription_id FROM turns
         WHERE task_id = (SELECT task_id FROM turns WHERE status = 'failed')
         ORDER BY created_at`,
      ),
    ).toEqual([
      { status: "finished", subscription_id: "codex" },
      { status: "failed", subscription_id: "codex" },
      { status: "finished", subscription_id: "codex" },
    ]);
  } finally {
    await engine.remove();
  }
});
