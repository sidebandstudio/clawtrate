// What a bot changes under Providers, General and its own limits when the person asks it to in the
// chat (#3873), on the engine with scripted agents (asked-in-chat.ts). The installer of an agent is
// made up: nothing is fetched, installed or signed in.

import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";
import { askingPip } from "./asked-in-chat.ts";

const NOT_ASKED = "only when the person asks you to in the chat.";

test("#3873: a bot renames a subscription and moves where new bots start, each with Undo, removes it after a card, and installs an agent", async ({
  page,
}) => {
  const engine = await startAccountsEngine(
    { claude: true, codex: false },
    { signInHere: true, notHere: ["codex"] },
  );
  try {
    const { ask, said, card, allow, undone, final, status } = await askingPip(page, engine);
    await ask(["add_subscription", { agent: "claude", name: "Work" }]);
    const work = () =>
      engine.owner.subscriptions()?.find((each) => each.agent === "claude" && !each.isDefault);
    await expect.poll(() => work()?.name).toBe("Work");
    const subscription = work()!.id;

    await ask(["rename_subscription", { subscription, name: "Client" }]);
    const renamed = "Pip renamed Claude Code · Work to Claude Code · Client.";
    await expect(status(renamed)).toBeVisible();
    await expect.poll(() => work()?.name).toBe("Client");
    await undone(renamed, "Claude Code · Client is called Claude Code · Work again.");
    await expect.poll(() => work()?.name).toBe("Work");

    await ask(["set_new_bots_start", { agent: "claude", subscription }]);
    await expect.poll(() => work()?.startsHere).toBe(true);
    await undone(
      "New Claude Code bots now use Claude Code · Work.",
      "New Claude Code bots use Claude Code again.",
    );
    await expect.poll(() => work()?.startsHere).toBeUndefined();

    await ask(["remove_subscription", { subscription }]);
    await expect(card).toBeVisible();
    expect(work()?.name).toBe("Work");
    await allow("Remove Claude Code · Work?", "This can't be undone.");
    await final("Pip removed Claude Code · Work.");
    await expect.poll(work).toBeUndefined();

    await ask(["install_agent", { agent: "codex" }]);
    await expect.poll(() => engine.here).toHaveLength(1);
    engine.here[0]!.installed("codex");
    await final("Pip installed Codex. It isn't signed in yet.");
    await expect(
      page.getByTestId("engine-line").getByRole("button", { name: "Open agent setup" }),
    ).toBeVisible();
    await ask(["install_agent", { agent: "codex" }]);
    await expect(said("Codex is on the bot's computer already.")).toBeVisible();
    expect(engine.here).toHaveLength(1);
  } finally {
    await engine.remove();
  }
});

test("#3873: a bot sets how long replies may take and its own limits, each with Undo, and another bot's message sets none", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const { ask, undone, status, botId, unasked } = await askingPip(page, engine);
    const bot = () => engine.owner.bot(botId);

    await ask(["set_run_time_limit", { minutes: 45 }]);
    await expect.poll(() => engine.owner.state.turnLimitMinutes).toBe(45);
    await undone(
      "Replies stop after 45 minutes now, for every bot. It was 50.",
      "Replies stop after 50 minutes again, for every bot.",
    );
    await expect.poll(() => engine.owner.state.turnLimitMinutes).toBe(50);

    await ask(["set_run_limit", { runs_a_day: 20 }]);
    await expect(status("Pip set its daily run limit to 20.")).toBeVisible();
    await expect.poll(() => bot()?.runsADay).toBe(20);
    await undone("Pip set its daily run limit to 20.", "Pip's daily run limit is off again.");
    await expect.poll(() => bot()?.runsADay ?? null).toBeNull();

    await ask(["set_week_limit", { tokens: 5_000_000 }]);
    await expect(status("Pip set its weekly limit to 5,000,000 tokens.")).toBeVisible();
    await expect.poll(() => bot()?.weekLimit?.tokens).toBe(5_000_000);
    await undone("Pip set its weekly limit to 5,000,000 tokens.", "Pip has no weekly limit again.");
    await expect.poll(() => bot()?.weekLimit ?? null).toBeNull();

    await unasked("set_run_limit", { runs_a_day: 1 }, NOT_ASKED);
    expect(bot()?.runsADay ?? null).toBeNull();
  } finally {
    await engine.remove();
  }
});
