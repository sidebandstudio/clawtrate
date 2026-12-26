// What a bot may do on the Mac its engine runs on, changed when the person asks for it in the chat
// (#3873, #4657), on the engine with scripted agents (asked-in-chat.ts). The Mac is a stand-in that
// answers at once: no screen is looked at, and nothing is clicked or typed.

import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";
import { askingPip } from "./asked-in-chat.ts";

test("#3873: a bot goes to View only and back to asking before it uses the Mac at once, each with Undo, and gets more only after a card", async ({
  page,
}) => {
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    {
      mac: {
        perform: async ({ action }) => ({ status: action === "check" ? "ready" : "sent" }),
        close() {},
      },
    },
  );
  try {
    const { ask, allow, undone, status, botId, unasked } = await askingPip(page, engine);
    const bot = () => engine.owner.bot(botId);

    const viewOnly = "Pip changed itself to View only in Computer use.";
    await ask(["set_mac_level", { level: "view_only" }]);
    await expect(status(viewOnly)).toBeVisible();
    await expect.poll(() => bot()?.macLevel).toBe("view");
    await undone(viewOnly, "Pip is back to View and control in Computer use.");
    await expect.poll(() => bot()?.macLevel).toBe("control");

    await ask(["set_mac_level", { level: "view_only" }]);
    await expect.poll(() => bot()?.macLevel).toBe("view");
    await ask(["set_mac_level", { level: "view_and_control" }]);
    await allow("Let Pip control this Mac?");
    await expect.poll(() => bot()?.macLevel).toBe("control");

    await ask(["set_mac_access", { without_asking: true }]);
    await allow("Let Pip use this Mac without asking?");
    await expect(status("Pip may use this Mac without asking.")).toBeVisible();
    await expect.poll(() => bot()?.canUseMac).toBe(true);
    await ask(["set_mac_access", { without_asking: false }]);
    const asks = "From now on Pip asks before it uses this Mac.";
    await expect(status(asks)).toBeVisible();
    await expect.poll(() => bot()?.canUseMac).toBe(false);
    await undone(asks, "Pip may use this Mac without asking, as before.");
    await expect.poll(() => bot()?.canUseMac).toBe(true);

    await unasked(
      "set_mac_access",
      { without_asking: false },
      "You can change this only when the person asks you to in the chat.",
    );
    expect(bot()?.canUseMac).toBe(true);
  } finally {
    await engine.remove();
  }
});
