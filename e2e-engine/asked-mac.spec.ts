// What a bot may do on the Mac its engine runs on, changed when the person asks for it in the chat
// (#3873, #4657), on the engine with scripted agents (asked-in-chat.ts). The Mac is a stand-in that
// answers at once: no screen is looked at, and nothing is clicked or typed.

import { expect, test } from "@playwright/test";
import { startAccountsEngine } from "./accounts-engine.ts";
import { askingPip } from "./asked-in-chat.ts";
import { settingsPage } from "./settings-page.ts";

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

test("#6456: a Mac that is locked is named on another device, one press looks again, and a no to the card after it gives no access", async ({
  page,
}) => {
  let found: "locked" | "ready" = "locked";
  const looks: string[] = [];
  const performed: string[] = [];
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    {
      mac: {
        installation: {
          async inspect() {
            looks.push(found);
            return found;
          },
        },
        async perform({ action }) {
          performed.push(action);
          return { status: "ready" };
        },
        close() {},
      },
    },
  );
  try {
    const { ask, card, transcript } = await askingPip(page, engine, { paired: true });
    await ask(["computer", { action: "screenshot" }]);
    await expect(card.getByRole("heading")).toHaveText("studio is locked");
    found = "ready";
    expect(looks).toEqual(["locked"]);
    await card.getByRole("button", { name: "Check again" }).click();
    await expect(card.getByRole("heading")).toHaveText("Pip wants to use studio");
    expect(looks).toEqual(["locked", "ready"]);
    await card.getByRole("button", { name: "Don't allow" }).click();
    await expect(transcript.getByText("Access to studio wasn't allowed.")).toBeVisible();
    await expect(card).toHaveCount(0);
    expect(performed).toEqual([]);
  } finally {
    await engine.remove();
  }
});

for (const paired of [false, true]) {
  const mac = paired ? "studio" : "this Mac";
  test(`#6463: a yes for one run on ${paired ? "a paired Mac" : "this Mac"} asks again next time, one for the task doesn't, and Settings takes that back`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine(
      { claude: true, codex: true },
      {
        mac: {
          ...(paired && { installation: { inspect: async () => "ready" as const } }),
          perform: async ({ action }) =>
            action === "screenshot"
              ? { status: "picture", width: 160, height: 90, png: "AAAA" }
              : { status: "ready" },
          close() {},
        },
      },
    );
    try {
      const { ask, card, said, botId, transcript } = await askingPip(page, engine, { paired });
      const allowedFor = (long: string) =>
        transcript.getByText(`Pip was allowed in Clawtrate to use ${mac} ${long}.`, {
          exact: true,
        });
      const tasks = () =>
        engine.owner.state.tasksByBot[botId]!.filter((each) => each.mayUseMac === true).length;
      const look = ["computer", { action: "screenshot" }] as const;
      const saw = said("Screenshot, 160 by 90 pixels.");
      const asks = async (allow: string) => {
        await expect(card.getByRole("heading")).toHaveText(`Pip wants to use ${mac}`);
        await expect(card.getByRole("button", { name: /allow/iu })).toHaveText([
          "Allow for this run",
          "Allow for this task",
          "Always allow",
          "Don't allow",
        ]);
        await card.getByRole("button", { name: allow }).click();
        await expect(card).toHaveCount(0);
      };
      await ask(look);
      await asks("Allow for this run");
      await expect(saw).toHaveCount(1);
      await expect(allowedFor("for this run")).toBeVisible();
      await ask(look);
      await asks("Allow for this task");
      await expect(allowedFor("for this task")).toBeVisible();
      await expect(saw).toHaveCount(2);
      // The task's own yes: nothing asks in the run after it.
      await ask(look);
      await expect(saw).toHaveCount(3);
      await expect(card).toHaveCount(0);
      expect(tasks()).toBe(1);

      // Settings says so in an app that opens again too.
      await page.reload();
      await expect(saw).toHaveCount(3);
      await page.keyboard.press("ControlOrMeta+,");
      await settingsPage(page).getByRole("button", { name: "Computer use" }).click();
      const settings = page.getByTestId("computer-use");
      const allowed = settings.getByRole("group", { name: "Tasks allowed without asking" });
      await expect(settings.getByText("Asks, except in 1 task", { exact: true })).toBeVisible();
      await expect(allowed.getByText(`Pip may use ${mac} in this task.`)).toBeVisible();
      await allowed.getByRole("button", { name: /^Remove access from / }).click();
      await expect(allowed).toHaveCount(0);
      expect(tasks()).toBe(0);
      expect(engine.owner.bot(botId)?.canUseMac).toBe(false);
      await page.keyboard.press("Escape");
      await expect(settingsPage(page)).toHaveCount(0);
      await ask(look);
      await asks("Allow for this run");
      await expect(saw).toHaveCount(4);
      expect(tasks()).toBe(0);
    } finally {
      await engine.remove();
    }
  });
}

for (const paired of [false, true]) {
  const mac = paired ? "studio" : "this Mac";
  test(`#6665: the card on ${paired ? "a paired Mac" : "this Mac"} says the bot could click and type, and View only there keeps the request for the screen alone`, async ({
    page,
  }) => {
    const performed: string[] = [];
    const engine = await startAccountsEngine(
      { claude: true, codex: true },
      {
        mac: {
          ...(paired && { installation: { inspect: async () => "ready" as const } }),
          perform: async ({ action }) => {
            if (action === "check") return { status: "ready" };
            performed.push(action);
            return action === "screenshot"
              ? { status: "picture", width: 160, height: 90, png: "AAAA" }
              : { status: "sent" };
          },
          close() {},
        },
      },
    );
    try {
      const { ask, card, said, botId } = await askingPip(page, engine, { paired });
      const bot = () => engine.owner.bot(botId);
      const scope = card.locator(".request-summary");
      await ask(["computer", { action: "screenshot" }]);
      await expect(card.getByRole("heading")).toHaveText(`Pip wants to use ${mac}`);
      await expect(scope).toHaveText([
        `See ${mac}’s screen, click and type`,
        "View only holds for Pip in every task until you change it. " +
          "It allows nothing by itself: Pip asks again to see the screen.",
      ]);
      await card.getByRole("button", { name: "View only", exact: true }).click();
      await expect(card.getByRole("heading")).toHaveText(`Pip wants to see ${mac}`);
      await expect(scope).toHaveText(`See ${mac}’s screen`);
      await expect(card.getByRole("button", { name: "View only", exact: true })).toHaveCount(0);
      expect(bot()).toMatchObject({ canUseMac: false, macLevel: "view" });
      expect(performed).toEqual([]);
      await card.getByRole("button", { name: "Allow for this task" }).click();
      await expect(said("Screenshot, 160 by 90 pixels.")).toHaveCount(1);
      await ask(["computer", { action: "click", x: 20, y: 20 }]);
      await expect(said("You can only look at")).toHaveCount(1);
      await expect(card).toHaveCount(0);
      expect(performed).toEqual(["screenshot"]);
      expect(bot()).toMatchObject({ canUseMac: false, macLevel: "view" });
    } finally {
      await engine.remove();
    }
  });
}

for (const paired of [false, true]) {
  const mac = paired ? "studio" : "this Mac";
  test(`#6456: with Accessibility missing on ${paired ? "a paired Mac" : "this Mac"}, a yes in the chat stays apart from what macOS still has to allow`, async ({
    page,
  }) => {
    let missing = true;
    const performed: string[] = [];
    const engine = await startAccountsEngine(
      { claude: true, codex: true },
      {
        mac: {
          ...(paired && { installation: { inspect: async () => "ready" as const } }),
          perform: async ({ action }) => {
            if (missing) return { status: "accessibility" };
            if (action !== "screenshot") return { status: "ready" };
            performed.push(action);
            return { status: "picture", width: 160, height: 90, png: "AAAA" };
          },
          close() {},
        },
      },
    );
    try {
      const { ask, card, said, transcript } = await askingPip(page, engine, { paired });
      await ask(["computer", { action: "screenshot" }]);
      await expect(card.getByRole("heading")).toHaveText(`Pip wants to use ${mac}`);
      await card.getByRole("button", { name: "Allow for this run" }).click();
      const receipt = `Pip was allowed in Clawtrate to use ${mac} for this run.`;
      await expect(transcript.getByText(receipt, { exact: true })).toBeVisible();
      await expect(card.getByRole("heading")).toHaveText("Allow Accessibility for Clawtrate");
      const waits = page.getByTestId("rail-need");
      await expect(waits).toHaveCount(1);
      await expect(waits).toHaveAccessibleName(
        "Mac setup: Allow Accessibility for Clawtrate macOS has to allow this on " +
          `${mac} before Pip can go on. From Pip · Main. Opens the task to answer.`,
      );
      expect(performed).toEqual([]);
      missing = false;
      await expect(said("Screenshot, 160 by 90 pixels.")).toBeVisible();
      await expect(card).toHaveCount(0);
      await expect(transcript.getByText(receipt, { exact: true })).toBeVisible();
    } finally {
      await engine.remove();
    }
  });
}
