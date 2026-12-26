// Settings › Allowed without asking on the engine (#4315): each bot's Always allows with their days
// and Remove, the row for the Mac, an empty page, and the bots that never ask, each a way to its
// Rules. What the bots are allowed is made up, as the engine's shell gives it
// (packages/engine/src/bots/record.ts).

import { test, type Page } from "@playwright/test";
import type { Bot, KeptRules } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

type Allows = Record<
  string,
  Pick<Bot, "allowed" | "allowedAt" | "keptAlways" | "canUseMac" | "permissions">
>;

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => NOW.getTime() - days * DAY;

const ONE = { kind: "command", command: "git status" } as const;

const TWO: Allows = {
  otto: {
    canUseMac: true,
    allowed: [ONE, { kind: "file_change", path: "/bots/otto/notes.md" }],
    allowedAt: [at(8), at(400)],
  },
  pip: {
    allowed: [
      { kind: "tool", tool: "WebSearch" },
      { kind: "tool", tool: "WebFetch" },
    ],
    allowedAt: [at(1), null],
  },
};

/** What Claude Code kept in Otto's folder, as its settings file has it. */
const KEPT: Record<string, KeptRules> = {
  otto: {
    rules: ["Bash(npm test)", "WebFetch(domain:example.com)", "Bash(npm run *)"],
    hash: "a".repeat(64),
  },
};

/**
 * The page over the fixture's bots, all asking first and allowed nothing but as `allows` says, with
 * what was `kept` in their folders. The fixture takes each away as the engine does, and keeps what
 * it was sent in `window.sent`. With `changed`, Otto's file is that by the time one is removed, and
 * none is taken.
 */
async function allowedPage(
  page: Page,
  allows: Allows,
  kept: Record<string, KeptRules> = {},
  changed?: KeptRules,
) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on`, "dark");
  const given = { allows, kept, changed };
  await page.evaluate(({ allows, kept, changed }) => {
    type Command = { type: string; botId?: string; action?: unknown; index?: number };
    const shown = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: Command): Promise<unknown> };
      sent: Command[];
    };
    const fixture = shown.clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) => {
        const { allowed: _, allowedAt: __, canUseMac: ___, ...rest } = bot;
        return { ...rest, permissions: "ask" as const, ...allows[bot.id] };
      }),
    }));
    shown.sent = [];
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const folder = kept[command.botId ?? ""];
      if (command.type === "listKeptRules" && folder) return folder;
      if (command.type === "removeKeptRule" && folder) {
        shown.sent.push(command);
        if (changed) {
          kept[command.botId!] = changed;
          throw new Error("That file has just changed. This is what's in it now.");
        }
        const rules = folder.rules.filter((_, index) => index !== command.index);
        return (kept[command.botId!] = { ...folder, rules });
      }
      if (command.type !== "removeAllowedAction" && command.type !== "setBotComputer")
        return invoke(command);
      shown.sent.push(command);
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => {
          if (bot.id !== command.botId) return bot;
          if (command.type === "setBotComputer") return { ...bot, canUseMac: false };
          const gone = (bot.allowed ?? []).findIndex(
            (each) => JSON.stringify(each) === JSON.stringify(command.action),
          );
          const { allowed = [], allowedAt = [], ...rest } = bot;
          const left = allowed.filter((_, index) => index !== gone);
          return left.length === 0
            ? rest
            : { ...rest, allowed: left, allowedAt: allowedAt.filter((_, index) => index !== gone) };
        }),
      }));
    };
  }, given);
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Allowed without asking" }).click();
  const section = page.getByTestId("allowed-section");
  await expect(section).toBeVisible();
  return section;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`Allowed without asking ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });
    const name = (state: string) => `allowed-without-asking-${state}-dark-${size.name}.png`;

    test("#4315: lists what two bots do without asking, and Remove takes one away and keeps the keyboard", async ({
      page,
    }) => {
      const section = await allowedPage(page, TWO);
      const otto = section.getByRole("list", { name: "Otto" });
      const pip = section.getByRole("list", { name: "Pip" });
      await expect(otto.locator(".b-row-main > span")).toHaveText([
        "Use this Mac",
        "Run a command",
        "Change notes.md",
      ]);
      await expect(otto.locator(".b-allowed-at")).toHaveText(["Nov 8", "Oct 12, 2025"]);
      await expect(pip.locator(".b-row-main")).toHaveText([
        "Search the webEvery search.",
        "Open web pagesEvery site.",
      ]);
      await expect(pip.locator(".b-allowed-at")).toHaveText(["Nov 15", "Earlier"]);
      await picture(page, name("two"));

      await otto
        .getByRole("button", { name: "Remove from Otto: Run a command: git status" })
        .click();
      await expect(otto.getByRole("listitem")).toHaveCount(2);
      const next = otto.getByRole("button", { name: /^Remove from Otto: Change notes\.md/u });
      await expect(next).toBeFocused();
      await otto.getByRole("button", { name: "Remove from Otto: Use this Mac" }).click();
      await expect(next).toBeFocused();
      await next.click();
      await expect(otto).toHaveCount(0);
      expect(
        await page.evaluate(() =>
          (window as unknown as { sent: { type: string; botId: string }[] }).sent.map((each) => [
            each.type,
            each.botId,
          ]),
        ),
      ).toEqual([
        ["removeAllowedAction", "otto"],
        ["setBotComputer", "otto"],
        ["removeAllowedAction", "otto"],
      ]);
    });

    test("#4315: after the last Remove a person may press, the keyboard goes to the heading, never to one that's off", async ({
      page,
    }) => {
      const section = await allowedPage(page, { otto: { ...TWO.otto!, allowed: [ONE] } });
      // A paired device that may change bots, but not whether one uses the Mac.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            scopes: ["read", "operate", "manage"],
            macComputer: false,
          },
        }));
      });
      await expect(section.getByRole("button", { name: /^Remove from Otto: Use/u })).toBeDisabled();
      await section
        .getByRole("button", { name: "Remove from Otto: Run a command: git status" })
        .click();
      await expect(section.getByRole("listitem")).toHaveCount(1);
      await expect(page.locator("#b-section-title")).toBeFocused();
    });

    test("#2531: with an action allowed on another computer each says where it counts, and Remove takes that one away", async ({
      page,
    }) => {
      const section = await allowedPage(page, {
        otto: { allowed: [ONE, { ...ONE, on: "studio" }], allowedAt: [at(8), at(1)] },
      });
      await page.evaluate((lastSeenAt) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, computer: "this Mac" },
          workMachines: [{ id: "studio", name: "studio", connected: true, lastSeenAt }],
        }));
      }, NOW.getTime());
      const rows = section.getByRole("list", { name: "Otto" }).locator(".b-row-main");
      await expect(rows).toHaveText([
        "Run a commandgit statusOnly on this Mac",
        "Run a commandgit statusOnly on studio",
      ]);
      await picture(page, name("there"));
      await section
        .getByRole("button", {
          name: "Remove from Otto: Run a command: git status (Only on studio)",
        })
        .click();
      await expect(rows).toHaveText(["Run a commandgit status"]);
    });

    test("#4315: with nothing allowed it says when something will show", async ({ page }) => {
      const section = await allowedPage(page, {});
      await expect(section).toHaveText("Nothing yet. When you answer Always allow, it shows here.");
      await picture(page, name("empty"));
    });

    test("#4315: says that Claude Code may keep things of its own, also under a bot with nothing else", async ({
      page,
    }) => {
      const section = await allowedPage(page, {
        otto: { ...TWO.otto!, keptAlways: ["claude"] },
        pip: { keptAlways: ["claude"] },
      });
      const line = (name: string) =>
        `Claude Code may also keep things you always allowed ${name} in an older Clawtrate. They aren't listed here.`;
      await expect(section.locator("p.b-hint")).toHaveText([line("Otto"), line("Pip")]);
      await expect(section.getByRole("list", { name: "Pip" })).toHaveCount(0);
      await expect(section.getByText("Nothing yet")).toHaveCount(0);
      await picture(page, name("kept"));
    });

    test("#4443: lists what Claude Code kept in a bot's folder, and Remove takes one away and keeps the keyboard", async ({
      page,
    }) => {
      const section = await allowedPage(
        page,
        { otto: { ...TWO.otto!, keptAlways: ["claude"] } },
        KEPT,
      );
      const list = section.getByRole("list", {
        name: "Kept by Claude Code in Otto's folder, from an older Clawtrate or written there by hand.",
      });
      await expect(list.locator(".b-row-main")).toHaveText([
        "Run a commandnpm test",
        "Open web pagesOnly on example.com.",
        "Another ruleBash(npm run *)",
      ]);
      await expect(section.getByText("They aren't listed here.")).toHaveCount(0);
      await expect(
        section.getByText("These no longer count while Otto asks before changes.", { exact: true }),
      ).toBeVisible();
      const lead = section.locator("p.b-lead");
      await expect(lead).toHaveText(
        "Answered with Always allow in Clawtrate. Remove one and that bot asks again.",
      );
      await picture(page, name("folder"));

      const remove = (row: string) =>
        list.getByRole("button", { name: `Remove from Otto: ${row}`, exact: true });
      await remove("Run a command: npm test").click();
      await expect(list.getByRole("listitem")).toHaveCount(2);
      await expect(page.getByText("Removed from Otto's folder", { exact: true })).toBeAttached();
      await expect(remove("Open web pages: Only on example.com.")).toBeFocused();
      await remove("Another rule: Bash(npm run *)").click();
      await remove("Open web pages: Only on example.com.").click();
      await expect(list).toHaveCount(0);
      await expect(lead).toHaveText(
        "Answered with Always allow. Remove one and that bot asks again.",
      );
      const sent = await page.evaluate(() =>
        (window as unknown as { sent: { type: string; index: number }[] }).sent.map((each) => [
          each.type,
          each.index,
        ]),
      );
      expect(sent).toEqual([
        ["removeKeptRule", 0],
        ["removeKeptRule", 1],
        ["removeKeptRule", 0],
      ]);
    });

    test("#4443: a file that changed since it was listed says so, and lists what is there now", async ({
      page,
    }) => {
      const now = { rules: ["Bash(npm run lint)", "WebSearch"], hash: "b".repeat(64) };
      const section = await allowedPage(page, { otto: { keptAlways: ["claude"] } }, KEPT, now);
      await section.getByRole("button", { name: /Run a command/u }).click();
      await expect(section.getByRole("alert")).toHaveText(
        "That file has just changed. This is what's in it now.",
      );
      await expect(section.locator(".b-row-main")).toHaveText([
        "Run a commandnpm run lint",
        "Search the webEvery search.",
      ]);
    });

    test("#4315: names the bots that never ask, and a name opens that bot's Rules", async ({
      page,
    }) => {
      const section = await allowedPage(page, {
        otto: TWO.otto!,
        pip: { permissions: "full" },
        marlow: { permissions: "full" },
      });
      const line = section.getByTestId("never-ask");
      await expect(line).toHaveText(
        /^(Marlow and Pip|Pip and Marlow) never ask: Ask before changes is off for them\.$/u,
      );
      await picture(page, name("never-ask"));
      await line.getByRole("button", { name: "Pip" }).click();
      const rules = page.getByTestId("bot-settings");
      await expect(rules.getByRole("heading", { name: "Rules", level: 3 })).toBeFocused();
      await expect(rules.getByText("Clawtrate stops Pip from doing these")).toBeVisible();
      await expect(section).toHaveCount(0);
    });
  });
}
