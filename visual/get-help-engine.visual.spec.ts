// Get help on the engine (#1649), in the fixture mode: the failed message's Get help opens the
// panel with the engine's checks, put in words by the engine client
// (packages/engine-client/src/commands/help.ts) from a made-up engine's answer
// (apps/desktop/src/fixture/engine-help.ts): Claude Code signed out, and the run failed for it.
// Dark, at 1440 and phone width; then each other state once, at 1440, with its repair as the
// person may make it, or what is said in its place. Every name here is made up.
import type { ConnectionState, RunError } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

async function openHelp(
  page: Page,
  {
    state,
    access = "admin",
    owner,
    more = "",
  }: { state?: string; access?: string; owner?: boolean; more?: string } = {},
  theme: Theme = "dark",
) {
  const asked = state === undefined ? "" : `&enginehelp=${state}`;
  await openFixture(
    page,
    `scene=not-run-sign-in&${OTTO_DISK}&panel=closed&access=${access}${asked}${more}`,
    theme,
  );
  await onEngine(page);
  // The owner's own app, or someone's on another device: only the first confirms a moved folder.
  if (owner !== undefined)
    await page.evaluate((owner) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const others = state.connection.scopes.filter((scope) => scope !== "owner");
        const connection = owner
          ? { ...state.connection, scopes: [...others, "owner"] }
          : { ...state.connection, scopes: others, computer: "Studio" };
        return { ...state, connection };
      });
    }, owner);
  await page.getByTestId("turn-error").getByRole("button", { name: "Get help" }).click();
  const panel = page.getByTestId("get-help-panel");
  await expect(panel.getByTestId("help-engine")).toBeVisible();
  return panel;
}

const MAC = "&engine=on&platform=darwin";

for (const size of SHOWN) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`report ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#5792: the Mac shows the whole problem report and explains who can see it", async ({
        page,
      }) => {
        const panel = await openHelp(page, { state: "two", more: MAC }, theme);
        const open = panel.getByRole("button", { name: "Report a problem…" });
        const suffix = `${theme}-${size.name}.png`;
        await picture(panel, `get-help-report-offer-${suffix}`);
        await open.press("Enter");
        await expect(panel.getByRole("heading", { name: "Report a problem" })).toBeFocused();
        const email = panel.getByRole("link", { name: "Email hello@sideband.studio" });
        await expect(email).toHaveAccessibleDescription("Goes to the Clawtrate team.");
        await expect(email).toHaveAttribute(
          "href",
          "mailto:hello@sideband.studio?subject=Clawtrate%20problem%20report",
        );
        const link = panel.getByRole("link", { name: "Open the GitHub form" });
        const warning = "Anyone can read it, with your username. Needs a GitHub account.";
        await expect(link).toHaveAccessibleDescription(warning);
        await expect(link).toHaveAttribute(
          "href",
          "https://github.com/sidebandstudio/clawtrate/issues/new?template=bug.yml",
        );
        await expect(panel.getByText(warning)).toBeInViewport({ ratio: 1 });
        const boxes = await panel
          .getByRole("checkbox")
          .evaluateAll((inputs) => inputs.map((input) => input.getBoundingClientRect().left));
        expect(new Set(boxes).size).toBe(2);
        await picture(panel, `get-help-report-full-${suffix}`);
        await panel.getByRole("checkbox", { name: "Subscription check" }).press("Space");
        await expect(panel.getByLabel("Report preview")).not.toContainText("usage limit");
        await picture(panel, `get-help-report-edited-${suffix}`);
        await panel.getByRole("button", { name: "Back" }).click();
        await expect(open).toBeFocused();
      });
    });
  }
}

for (const size of SHOWN) {
  test.describe(`dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1649: Get help on the engine says why a run failed", async ({ page }) => {
      const panel = await openHelp(page);
      await expect(panel.getByTestId("help-program")).toContainText(
        "Claude Code is signed out on this Mac.",
      );
      await expect(panel.getByTestId("help-program-fix")).toHaveText("Sign in");
      await settle(page);
      await expect(page).toHaveScreenshot(`get-help-engine-dark-${size.name}.png`);
    });
  });
}

/**
 * Each other state, once: the row its line stands in, that line, and its repair button or what is
 * said in its place (null: neither).
 */
const STATES: {
  state: string;
  title: string;
  /** The issue its check is of, where that isn't #1649. */
  issue?: string;
  row: string;
  line: string;
  reason?: string;
  fix?: string;
  instead?: string;
  access?: string;
  owner?: boolean;
}[] = [
  {
    state: "missing",
    title: "a program that isn't installed offers its install",
    row: "program",
    line: "Claude Code isn't installed on this Mac.",
    fix: "Install Claude Code",
  },
  {
    state: "limit",
    title: "a subscription at its usage limit offers another",
    row: "subscription",
    line: "Claude Code is at its usage limit.",
    fix: "Change subscription",
  },
  {
    state: "gone",
    title: "a subscription that is gone offers another",
    row: "subscription",
    line: "This bot's subscription is gone from the engine.",
    fix: "Change subscription",
  },
  {
    state: "moved",
    title: "a moved folder is confirmed on the owner's own app",
    row: "subscription",
    line: "Claude Code's folder moved or changed, so nothing starts on it.",
    fix: "Confirm folder",
    owner: true,
  },
  {
    state: "moved",
    title: "a moved folder, to someone who manages from another device, is done on that computer",
    row: "subscription",
    line: "Claude Code's folder moved or changed, so nothing starts on it.",
    instead: "Fix this on Studio.",
    owner: false,
  },
  {
    state: "folder",
    title: "a missing folder says where to put it back, as the chat does",
    row: "folder",
    line: "This bot's folder is missing.",
    instead: "Put it back at /Volumes/Work/Clawtrate/bots/otto, or remove Otto.",
  },
  {
    state: "model",
    title: "a run its model stopped offers another model",
    row: "attempt",
    line: "Claude Code wouldn't run this bot's model.",
    fix: "Change model",
  },
  {
    state: "away",
    title: "a bot on a computer that isn't connected says so",
    row: "computer",
    line: "This bot works on Spare laptop, which isn't connected.",
  },
  {
    state: "two-computers",
    title: "a bot on a computer two have connected as says so, and where to choose one",
    issue: "#2531",
    row: "computer",
    line: "Two computers have connected as Spare laptop, where this bot works.",
    reason: "Its runs wait until you choose one in Settings › Computers.",
  },
  {
    state: "there-signed-out",
    title: "a program signed out on the bot's own computer is signed in there",
    row: "program",
    line: "Claude Code is signed out on Spare laptop.",
    instead: "Fix this on Spare laptop.",
  },
  {
    state: "elsewhere",
    title: "a bot on another computer, to someone not told which, says only that",
    row: "program",
    line: "This bot works on another computer. You can't check Claude Code there from this device.",
    access: "write",
  },
  {
    state: "space",
    title: "the engine's computer almost out of space says so",
    row: "space",
    line: "This Mac is almost out of space.",
  },
  {
    state: "well",
    title: "all well, every line is fine",
    row: "space",
    line: "This Mac has room for the bots' work.",
  },
  {
    state: "unknown",
    title: "a look that didn't finish is not known",
    row: "program",
    line: "The engine couldn't tell whether Claude Code is ready.",
  },
  {
    state: "two",
    title: "two problems at once, each with its own repair in the panel's order",
    row: "program",
    line: "Claude Code is signed out on this Mac.",
    fix: "Sign in",
  },
  {
    state: "older",
    title: "an engine from before these checks says to update it",
    row: "engine",
    line: "This Mac runs an older Clawtrate that can't do these checks. Update it, then choose Check again.",
  },
  {
    state: "offline",
    title: "an engine out of reach offers Reconnect",
    row: "engine",
    line: "Clawtrate isn't connected to your bots' engine.",
    fix: "Reconnect",
  },
  {
    state: "limit",
    title: "a repair someone can't make says who can",
    row: "subscription",
    line: "Claude Code is at its usage limit.",
    instead: "Only someone who can change this bot's settings can fix this.",
    access: "write",
  },
];

test.describe("each state", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  for (const each of STATES) {
    test(`${each.issue ?? "#1649"}: on the engine, ${each.title}`, async ({ page }) => {
      const panel = await openHelp(page, {
        state: each.state,
        ...(each.access && { access: each.access }),
        ...(each.owner !== undefined && { owner: each.owner }),
      });
      const row = panel.getByTestId(`help-${each.row}`);
      await expect(row).toContainText(each.line);
      if (each.reason) await expect(row).toContainText(each.reason);
      if (each.fix) await expect(panel.getByTestId(`help-${each.row}-fix`)).toHaveText(each.fix);
      else await expect(panel.getByTestId(`help-${each.row}-fix`)).toHaveCount(0);
      if (each.instead)
        await expect(panel.getByTestId(`help-${each.row}-instead`)).toHaveText(each.instead);
      if (each.state === "two") {
        // In the panel's order: the program's Sign in, then the subscription's Change subscription.
        await expect(
          panel.getByRole("button", { name: /^(Sign in|Change subscription)$/ }),
        ).toHaveText(["Sign in", "Change subscription"]);
        await expect(panel.getByTestId("help-space")).toContainText(
          "This Mac is almost out of space.",
        );
      }
      await settle(page);
      const name = [each.state, each.owner && "owner", each.access].filter(Boolean).join("-");
      await expect(page).toHaveScreenshot(`get-help-engine-${name}-dark-1440.png`);
    });
  }
});

/**
 * The bots as an engine that lets one check another has them: Otto on Claude Code, which is signed
 * out, and the rest on Codex, signed in or, with `none`, signed out too. With `limit`, Claude Code is
 * at its limit instead; with `ready`, it is signed in.
 */
const withTakers = (
  page: Page,
  {
    none = false,
    limit = false,
    ready = false,
  }: { none?: boolean; limit?: boolean; ready?: boolean } = {},
) =>
  page.evaluate(
    ({ none, limit, ready }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const [account] = state.accounts.accounts;
        const [binding] = state.accounts.bindings;
        const own = (agent: "claude" | "codex", status: string) => ({
          ...account!,
          ...{ id: `${agent}:${agent}`, provider: agent, status, subscription: agent },
        });
        return {
          ...state,
          connection: { ...state.connection, checksBots: true, canManage: true },
          accounts: {
            ...state.accounts,
            accounts: [
              limit
                ? {
                    ...own("claude", "ok"),
                    out: { until: Date.parse("2026-11-16T19:20:00-05:00") },
                  }
                : own("claude", ready ? "ok" : "missing"),
              own("codex", none ? "missing" : "ok"),
            ],
            bindings: state.bots.map((bot) => {
              const agent = bot.id === "otto" ? "claude" : "codex";
              return {
                ...binding!,
                ...{ botId: bot.id, provider: agent, account: `${agent}:${agent}` },
                ...{ model: "default", mode: "account" as const },
              };
            }),
          },
        };
      });
    },
    { none, limit, ready },
  );

/** The failed run's reason, as the engine recorded it. */
const recorded = (page: Page, error: Partial<RunError>) =>
  page.evaluate((error) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const { key, runId } = state.help!.subject!.run!;
      const chat = state.transcripts[key]!;
      const runs = chat.runs.map((run) =>
        run.id === runId ? { ...run, error: { message: "", kind: "other", ...error } } : run,
      );
      return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, runs } } };
    });
  }, error);

const OPENS = "Asking opens a new chat with Otto, without attaching the error.";
/** What the panel says of a failed run, by what the engine recorded of it. */
const WHY: {
  name: string;
  title: string;
  error: Partial<RunError>;
  line: string;
  instead?: string;
  opens: string;
}[] = [
  {
    name: "rules",
    title: "a run stopped for the bot's rules says so, and where to change them",
    error: { kind: "other", rules: true },
    line: "The agent couldn't enforce the bot's rules for this run.",
    instead: "Review Rules in the bot's settings, then try again.",
    opens: `${OPENS} The message includes “The agent couldn't enforce the bot's rules for that run.”`,
  },
  {
    name: "free-models",
    title: "a run at the limit for free models says so, and what to do next",
    error: { kind: "usage-limit", free: true },
    line: "This run reached the limit for free models.",
    instead: "Try again later or choose a model from another provider.",
    opens: `${OPENS} The message includes “That run reached the limit for free models.”`,
  },
  {
    name: "no-reason",
    title: "a run with no recorded reason is said to have none, with no guess",
    error: { kind: "other" },
    line: "Get help couldn't determine why this run failed.",
    opens: OPENS,
  },
];

for (const size of SHOWN) {
  test.describe(`a bot takes over, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1649: Get help offers a bot that can answer to fix the problem", async ({ page }) => {
      const panel = await openHelp(page);
      await expect(panel.getByTestId("help-ask")).toHaveCount(0);
      await withTakers(page);
      await expect(panel.getByTestId("help-ask")).toHaveText("Ask Juniper to fix this");
      // One white button: the panel's own repair, with the bot to ask beside it in grey.
      await expect(panel.getByTestId("help-program-fix")).toHaveAttribute(
        "data-variant",
        "primary",
      );
      await expect(panel.getByTestId("help-ask")).not.toHaveAttribute("data-variant");
      await settle(page);
      await expect(page).toHaveScreenshot(`get-help-engine-ask-dark-${size.name}.png`);
    });

    test("#1649: on a limit, Get help says until when and what else the bot could use", async ({
      page,
    }) => {
      const panel = await openHelp(page, { state: "limit" });
      await withTakers(page, { limit: true });
      await expect(panel.getByTestId("help-subscription-note")).toHaveText(
        "The limit lasts until 7:20 PM. Otto could use Codex.",
      );
      await expect(panel.getByTestId("help-ask")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`get-help-engine-limit-other-dark-${size.name}.png`);
    });

    for (const { name, title, error, line, instead, opens } of WHY)
      test(`#6495: ${title}`, async ({ page }) => {
        const state = error.free ? "free-models" : "failed";
        const panel = await openHelp(page, { state });
        await withTakers(page, { ready: true });
        await recorded(page, error);
        await panel.getByTestId("help-check").click();
        await expect(panel.getByTestId("help-attempt")).toContainText(line);
        const next = panel.getByTestId("help-attempt-instead");
        if (instead) await expect(next).toHaveText(instead);
        else await expect(next).toHaveCount(0);
        await expect(panel.getByTestId("help-ask-opens")).toHaveText(opens);
        await expect(panel.getByTestId("help-ask")).toHaveText("Ask Otto to fix this");
        await picture(panel, `get-help-engine-${name}-dark-${size.name}.png`);
      });

    test("#1649: Get help says when no bot can answer, and keeps its own repairs", async ({
      page,
    }) => {
      const panel = await openHelp(page);
      await withTakers(page, { none: true });
      await expect(panel.getByTestId("help-ask-none")).toHaveText(
        "No bot can answer right now. Fix this here first.",
      );
      await expect(panel.getByTestId("help-ask")).toHaveCount(0);
      await expect(panel.getByTestId("help-program-fix")).toHaveText("Sign in");
      await settle(page);
      await expect(page).toHaveScreenshot(`get-help-engine-ask-none-dark-${size.name}.png`);
    });
  });
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#1649: Check again asks the engine again, and Help on the engine offers no gateway prompt", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    await expect(panel.getByTestId("help-attempt")).toContainText(
      "Claude Code was signed out for this run.",
    );
    await expect(panel.getByTestId("help-prompt")).toHaveCount(0);
    await expect(panel.getByTestId("help-repair")).toHaveCount(0);
    await panel.getByTestId("help-check").click();
    await expect(panel.getByTestId("help-attempt")).toBeVisible();
    const sent = await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter((command) =>
        command.type.startsWith("help"),
      ),
    );
    // Check again names no subject: it checks the run the panel opened about.
    expect(sent).toEqual([
      { type: "helpCheck", subject: expect.objectContaining({ run: expect.any(Object) }) },
      { type: "helpCheck" },
    ]);
  });

  test("#1649: Ask to fix this starts one chat with that bot, and says why when it is refused", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    await withTakers(page);
    await page.evaluate(() => {
      const host = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        asked: Array<{ command: object; refuse: (failure: Error) => void }>;
      };
      const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
      host.asked = [];
      host.clawtrateFixture.invoke = (command) =>
        command.type === "createTask" && host.asked.length === 0
          ? new Promise((_, refuse) => host.asked.push({ command, refuse }))
          : invoke(command);
    });
    const ask = panel.getByTestId("help-ask");
    await ask.click();
    await expect(ask).toBeDisabled();
    await ask.click({ force: true });
    const pressed = await page.evaluate(() => {
      const { asked } = window as unknown as {
        asked: Array<{ command: object; refuse: (failure: Error) => void }>;
      };
      asked[0]!.refuse(new Error("Juniper used up its week."));
      return asked.map(({ command }) => command);
    });
    expect(pressed).toEqual([
      {
        type: "createTask",
        botId: "clawtrate-main-bot",
        text: `Get help found a problem with "Otto". Find out what's wrong, fix what you can and check that it worked.`,
        label: null,
      },
    ]);
    await expect(panel.getByTestId("help-status")).toHaveText("Juniper used up its week.");
    // Pressed again, it goes, and the chat takes the panel's place.
    await ask.click();
    await expect(panel).toHaveCount(0);
  });

  test("#1649: Sign in in Get help opens the agent's own page, as the failed run's Sign in does", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    // The engine's own row for Claude Code, which the agent's page shows.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        engineAgents: [
          {
            agent: "claude",
            state: "not-signed-in",
            canInstall: true,
            canSignIn: true,
            installCommand: null,
            installing: false,
            installUnfinished: false,
            signingIn: false,
            lastSignIn: null,
          },
        ],
      }));
    });
    await panel.getByTestId("help-program-fix").click();
    await expect(page.getByTestId("get-help-panel")).toHaveCount(0);
    await expect(page.getByTestId("first-run")).toBeVisible();
  });

  /** The connection as the engine client says it; `help`, the panel's checks gone with a fresh state. */
  const connection = (page: Page, status: ConnectionState["status"], help?: "gone") =>
    page.evaluate(
      ([status, help]) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          ...(help && { help: null }),
          connection: { ...state.connection, status },
        }));
      },
      [status, help] as const,
    );
  /** Reconnect's own answer in the fixture never lands: each state after the press is the test's. */
  const holdReconnect = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
    );
  const sent = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.map(
        (command) => command.type,
      ),
    );
  const NOT_CONNECTED = "Clawtrate isn't connected to your bots' engine.";

  test("#5792: only Copy writes the reviewed lines, even after a reconnect", async ({ page }) => {
    const panel = await openHelp(page, { state: "folder", more: MAC });
    const before = await sent(page);
    await page.evaluate(() => {
      Clipboard.prototype.writeText = async (text) => {
        document.body.dataset.copiedReport = text;
      };
    });
    const copied = () => page.evaluate(() => document.body.dataset.copiedReport);
    await panel.getByRole("button", { name: "Report a problem…" }).click();
    const preview = panel.getByLabel("Report preview");
    const copy = panel.getByRole("button", { name: "Copy report" });
    const folder = panel.getByRole("checkbox", { name: "Bot folder" });
    await folder.uncheck();
    await expect(copy).toBeDisabled();
    await expect(panel.getByRole("status")).toContainText("Include at least one problem");
    await folder.check();
    await panel.getByRole("checkbox", { name: "macOS version" }).uncheck();
    const expected = "Clawtrate 0.1.0\nClaude Code 2.1.9\nThe bot’s folder is missing.";
    expect(await preview.textContent()).toBe(expected);
    expect(await sent(page)).toEqual(before);
    await connection(page, "disconnected", "gone");
    await expect.poll(async () => (await sent(page)).length).toBeGreaterThan(before.length);
    await connection(page, "connected");
    expect(await copied()).toBeUndefined();
    await copy.click();
    await expect(panel.getByRole("status")).toHaveText("Report copied.");
    expect(await copied()).toBe(expected);
    expect(await preview.textContent()).toBe(expected);
    await panel.getByRole("checkbox", { name: "macOS version" }).check();
    await expect(panel.getByRole("status")).toBeEmpty();
  });

  test("#5792: an error shown in Get help never goes into the report", async ({ page }) => {
    const panel = await openHelp(page, { state: "failed", more: MAC });
    const message = "Private Willow /Volumes/Private/Willow user@example.test";
    await recorded(page, { kind: "other", message, detail: message });
    await expect(panel.getByTestId("help-attempt")).toContainText(message);
    await panel.getByRole("button", { name: "Report a problem…" }).click();
    await expect(panel.getByLabel("Report preview")).toContainText("The run failed.");
    await expect(panel).not.toContainText("Private");
  });

  test("#5792: when copying fails the offline report is selected for manual copy", async ({
    page,
  }) => {
    const panel = await openHelp(page, { state: "offline", more: MAC });
    await panel.getByRole("button", { name: "Report a problem…" }).click();
    await page.evaluate(() => {
      Clipboard.prototype.writeText = () => Promise.reject(new Error("Denied"));
      document.execCommand = () => false;
    });
    await panel.getByRole("button", { name: "Copy report" }).click();
    await expect(panel.getByRole("status")).toContainText("Press ⌘C");
    const preview = panel.getByLabel("Report preview");
    await expect(preview).toContainText("Clawtrate isn’t connected to the engine.");
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
      await preview.textContent(),
    );
  });

  test("#5792: checks that found no problem offer no report", async ({ page }) => {
    const panel = await openHelp(page, { state: "well", more: MAC });
    await expect(panel.getByRole("button", { name: "Report a problem…" })).toHaveCount(0);
  });

  test("#1649: Reconnect in Get help sends the window's own Reconnect once, says so, and the panel checks again when it is back", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    const engine = panel.getByTestId("help-engine");
    // The connection goes while the panel is open: what it says goes with it.
    await connection(page, "disconnected");
    await expect(engine).toContainText(NOT_CONNECTED);
    await holdReconnect(page);
    await panel.getByTestId("help-engine-fix").click();
    expect((await sent(page)).filter((type) => type === "retry")).toHaveLength(1);
    await connection(page, "connecting");
    await expect(panel.getByTestId("help-status")).toHaveText("Reconnecting…");
    // A try under way is never dropped for another.
    await panel.getByTestId("help-engine-fix").click();
    expect((await sent(page)).filter((type) => type === "retry")).toHaveLength(1);
    await connection(page, "connected");
    await expect(engine).toContainText("Clawtrate is connected to your bots' engine.");
    await expect(panel.getByTestId("help-engine-fix")).toHaveCount(0);
    await expect(panel.getByTestId("help-status")).toHaveText("");
    // The same run the panel was opened about.
    await expect(panel.getByTestId("help-attempt")).toContainText(
      "Claude Code was signed out for this run.",
    );
  });

  test("#1649: the panel's checks come back when connecting again starts the app's state afresh", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    await connection(page, "disconnected");
    await holdReconnect(page);
    await panel.getByTestId("help-engine-fix").click();
    await connection(page, "connecting", "gone");
    await expect(panel.getByTestId("help-engine")).toContainText(NOT_CONNECTED);
    await connection(page, "disconnected", "gone");
    await expect(panel.getByTestId("help-engine")).toContainText(NOT_CONNECTED);
    await expect(panel.getByTestId("help-status")).toHaveText("");
    await expect(panel.getByTestId("help-check")).toBeEnabled();
    // Closed, it checks nothing more.
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
    const before = (await sent(page)).filter((type) => type === "helpCheck").length;
    await connection(page, "connected", "gone");
    expect((await sent(page)).filter((type) => type === "helpCheck")).toHaveLength(before);
  });

  test("#1649: a check refused for a connection that was already replaced is made again for the new one", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: Fixture & { send(command: { type: string }): Promise<unknown> };
      };
      const send = clawtrateFixture.send.bind(clawtrateFixture);
      // Afresh, as connecting again leaves it; the check made for it comes too late.
      const afresh = () =>
        clawtrateFixture.setState((state) => ({
          ...state,
          help: null,
          connection: {
            ...state.connection,
            status: "disconnected",
            target: state.connection.target + 1,
          },
        }));
      clawtrateFixture.send = (command) => {
        if (command.type !== "helpCheck") return send(command);
        clawtrateFixture.send = send;
        setTimeout(afresh, 0);
        return Promise.reject(new Error("The connection changed."));
      };
      afresh();
    });
    await expect(panel.getByTestId("help-engine")).toContainText(NOT_CONNECTED);
    await expect(panel.getByTestId("help-status")).toHaveText("");
  });

  test("#1649: Reconnecting… isn't said once the app stopped trying by itself", async ({
    page,
  }) => {
    const panel = await openHelp(page);
    await connection(page, "reconnecting");
    await expect(panel.getByTestId("help-status")).toHaveText("Reconnecting…");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          wait: { since: Date.now(), failed: 1, gaveUp: { why: "sign-in-failed" } },
        },
      }));
    });
    await expect(panel.getByTestId("help-status")).toHaveText("");
    await expect(panel.getByTestId("help-engine-fix")).toHaveText("Reconnect");
  });

  test("#1649: Reconnect with the connection back already only checks again", async ({ page }) => {
    const panel = await openHelp(page, { state: "offline" });
    await panel.getByTestId("help-engine-fix").click();
    await expect
      .poll(async () => (await sent(page)).filter((type) => type === "helpCheck").length)
      .toBe(2);
    expect(await sent(page)).not.toContain("retry");
  });

  test("#1649: Confirm folder writes once, and why it was refused goes with the next check", async ({
    page,
  }) => {
    const panel = await openHelp(page, { state: "moved", owner: true });
    await page.evaluate(() => {
      const host = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        confirms: Array<(failure: Error) => void>;
      };
      const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
      host.confirms = [];
      host.clawtrateFixture.invoke = (command) =>
        command.type === "confirmAccountHome"
          ? new Promise((_, refuse) => host.confirms.push(refuse))
          : invoke(command);
    });
    const confirm = panel.getByTestId("help-subscription-fix");
    await confirm.click();
    await expect(confirm).toBeDisabled();
    await confirm.click({ force: true });
    const pressed = await page.evaluate(() => {
      const { confirms } = window as unknown as { confirms: Array<(failure: Error) => void> };
      confirms[0]!(new Error("That folder isn't there."));
      return confirms.length;
    });
    expect(pressed).toBe(1);
    await expect(panel.getByTestId("help-status")).toHaveText("That folder isn't there.");
    await expect(confirm).toBeEnabled();
    await panel.getByTestId("help-check").click();
    await expect(panel.getByTestId("help-status")).toHaveText("");
  });

  test("#1649: Change subscription in Get help opens the bot's Runs on sheet", async ({ page }) => {
    const panel = await openHelp(page, { state: "limit" });
    await panel.getByTestId("help-subscription-fix").click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId("runs-on")).toBeVisible();
  });

  test("#1649: Change model in Get help opens the bot's model menu", async ({ page }) => {
    const panel = await openHelp(page, { state: "model" });
    await expect(panel.getByTestId("help-attempt")).toContainText(
      "Claude Code wouldn't run this bot's model.",
    );
    await panel.getByTestId("help-attempt-fix").click();
    await expect(panel).toHaveCount(0);
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitemradio").first()).toBeVisible();
  });

  test("#5230: Change model in Get help opens the chat's own model menu where the chat has one", async ({
    page,
  }) => {
    const panel = await openHelp(page, { state: "model", more: "&taskmodel=own" });
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot["otto"]!.map((task) => ({
            ...task,
            modelOverride: "scripted/dev-2",
          })),
        },
      }));
    });
    await panel.getByTestId("help-check").click();
    await expect(panel.getByTestId("help-attempt")).toContainText(
      "Claude Code wouldn't run this chat's model.",
    );
    await panel.getByTestId("help-attempt-fix").click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId("task-model-select")).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("menu").getByRole("menuitemradio").first()).toBeVisible();
    await expect(page.getByTestId("model-select")).toHaveCount(0);
  });
});
