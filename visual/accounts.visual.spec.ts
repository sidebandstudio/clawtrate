// Provider accounts (docs/design/bots.md) against approved baselines, in light
// and dark at 1440, 1100 and 800 px and at phone width: New bot's two steps,
// each sign-in kind's stages and endings, Settings → Accounts, and a bot's
// Account page in each state. The fixture's accounts are made up
// (apps/desktop/src/fixture/accounts.ts).
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  picture,
  OTTO_DISK,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

type Scene = { name: string; query: string; ready: (page: Page) => Promise<void> };

const ADMIN = `scene=main&${OTTO_DISK}&access=admin`;

const newBot = (page: Page) => page.getByTestId("new-bot");

/** Claude's tile: a key, or a setup token, alone, it waits behind Show more after the plans'. */
const claudeTile = async (page: Page) => {
  const grid = newBot(page).getByRole("list", { name: "Providers" });
  await expect(grid).toBeVisible();
  const more = newBot(page).getByRole("button", { name: "Show more" });
  if (await more.isVisible()) await more.click();
  return grid.getByRole("button", { name: /^Claude\b/ });
};

/** New bot, on its Account step. */
async function accountStep(page: Page) {
  await page.keyboard.press("ControlOrMeta+n");
  await expect(newBot(page)).toBeVisible();
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Account", level: 2 })).toBeVisible();
}

/** New bot, connecting an account, on the sign-in methods. */
async function connectStep(page: Page) {
  await accountStep(page);
  await page.getByRole("button", { name: "Connect another account" }).click();
  await expect(page.getByRole("heading", { name: "Connect an account", level: 2 })).toBeVisible();
}

/**
 * A sign-in started from a provider's tile, and its method by name when the tile has several,
 * waiting for `ready`.
 */
const signIn =
  (provider: string, method: string | null, ready: (page: Page) => Promise<void>) =>
  async (page: Page) => {
    await connectStep(page);
    await newBot(page)
      .getByRole("button", { name: new RegExp(`^${provider}\\b`) })
      .click();
    if (method) await newBot(page).getByRole("button", { name: method }).click();
    await ready(page);
  };

/** Settings, on Accounts. */
async function accounts(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Accounts", level: 3 })).toBeVisible();
}

/** The whole scrolled section in the picture: the view grows by what it holds past its height. */
async function wholeSection(page: Page) {
  const extra = await page
    .getByRole("dialog", { name: "Settings" })
    .locator(".b-section-body")
    .evaluate((body) => body.scrollHeight - body.clientHeight);
  const view = page.viewportSize()!;
  if (extra > 0) await page.setViewportSize({ width: view.width, height: view.height + extra });
}

/** The open bot's Account page, in the Work pane's Settings tab. */
async function accountPage(page: Page) {
  await page.getByRole("button", { name: /^Account: / }).click();
  await expect(page.getByRole("heading", { name: "Account", level: 3 })).toBeVisible();
}

/** The open bot's Connect an account, from its Account page. */
async function botConnect(page: Page) {
  await accountPage(page);
  await page.getByRole("button", { name: "Change account" }).click();
  await page.getByRole("button", { name: /^Connect an account/ }).click();
  await expect(page.getByRole("heading", { name: "Connect an account", level: 3 })).toBeVisible();
}

/** Claude's ways on the open bot's Connect, where the gateway found Claude Code (#934). */
async function claudeCodeWays(page: Page) {
  await botConnect(page);
  await page
    .getByRole("list", { name: "Providers" })
    .getByRole("button", { name: /^Claude\b/ })
    .click();
  await expect(page.getByRole("button", { name: /^Use Claude Code's sign-in/ })).toBeVisible();
}

/** The lock's own page, from the Account page's "Only this account" row. */
async function lockPage(page: Page) {
  await accountPage(page);
  await page.getByRole("button", { name: /^Only this account: / }).click();
  await expect(page.getByRole("heading", { name: "Only this account", level: 3 })).toBeVisible();
}

const PANE = `${OTTO_DISK}&panel=open&tab=settings`;
const page$ = (lock: string, access = "admin") =>
  `scene=main&${PANE}&access=${access}&lock=${lock}`;

const SCENES: Scene[] = [
  // New bot
  {
    name: "newbot-look",
    query: ADMIN,
    ready: async (page) => {
      await page.keyboard.press("ControlOrMeta+n");
      await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();
    },
  },
  {
    name: "newbot-account",
    query: ADMIN,
    ready: async (page) => {
      await accountStep(page);
      await page.getByRole("radio", { name: /^OpenAI · Home/ }).click();
    },
  },
  { name: "newbot-account-none-chosen", query: ADMIN, ready: accountStep },
  { name: "newbot-account-unlabelled", query: `${ADMIN}&labels=none`, ready: accountStep },
  {
    name: "newbot-account-default",
    query: `${ADMIN}&defacct=1`,
    ready: async (page) => {
      await accountStep(page);
      await expect(
        page.getByText("Chosen because the gateway's default model names it."),
      ).toBeVisible();
    },
  },
  {
    name: "newbot-account-admin-needed",
    query: `scene=main&${OTTO_DISK}&access=write`,
    ready: accountStep,
  },
  {
    name: "newbot-account-requested",
    query: `scene=main&${OTTO_DISK}&access=write`,
    ready: async (page) => {
      await accountStep(page);
      await page.getByRole("button", { name: "Request admin access" }).click();
      await expect(page.getByTestId("admin-bar")).toContainText("Waiting for the gateway's owner.");
    },
  },
  { name: "newbot-account-empty", query: `${ADMIN}&accounts=none`, ready: accountStep },
  {
    name: "newbot-account-loading",
    query: `${ADMIN}&accounts=loading`,
    ready: async (page) => {
      await accountStep(page);
      await expect(page.getByTestId("accounts-loading")).toBeVisible();
    },
  },
  {
    name: "newbot-account-failed",
    query: `${ADMIN}&accounts=error`,
    ready: async (page) => {
      await accountStep(page);
      await expect(page.getByText("Couldn't load the gateway's accounts.")).toBeVisible();
    },
  },
  {
    name: "newbot-create-failed",
    query: `${ADMIN}&create=failed`,
    ready: async (page) => {
      await accountStep(page);
      await page.getByRole("radio", { name: /^OpenAI · Work/ }).click();
      await page.getByTestId("create").click();
      await expect(page.getByTestId("create-failed")).toBeVisible();
    },
  },
  {
    name: "newbot-create-partial",
    query: `${ADMIN}&create=partial`,
    ready: async (page) => {
      await accountStep(page);
      await page.getByRole("radio", { name: /^OpenAI · Work/ }).click();
      await page.getByTestId("create").click();
      await expect(page.getByTestId("create-partial")).toBeVisible();
    },
  },
  {
    name: "newbot-create-slow",
    query: `${ADMIN}&create=slow`,
    ready: async (page) => {
      await accountStep(page);
      await page.getByRole("radio", { name: /^Let the gateway choose/ }).click();
      await page.getByTestId("create").click();
      await expect(page.getByText("Still creating. What you entered is kept.")).toBeVisible();
    },
  },
  // Connecting an account
  { name: "connect-methods", query: ADMIN, ready: connectStep },
  {
    name: "connect-more",
    query: ADMIN,
    ready: async (page) => {
      await connectStep(page);
      await newBot(page).getByRole("button", { name: "Show more" }).click();
      // The first tile behind it, Claude's key, takes the focus.
      await expect(newBot(page).getByRole("button", { name: /^Claude\b/ })).toBeFocused();
    },
  },
  {
    // On a gateway without the setup sign-in, Claude's tile takes an Anthropic key: it opens the
    // key's fields with Anthropic chosen.
    name: "connect-claude",
    query: `${ADMIN}&plan=0`,
    ready: async (page) => {
      await connectStep(page);
      await (await claudeTile(page)).click();
      await expect(page.getByTestId("api-key")).toBeFocused();
      await expect(page.getByText(/This replaces the Anthropic key/)).toBeVisible();
    },
  },
  {
    name: "connect-provider",
    query: ADMIN,
    ready: async (page) => {
      await connectStep(page);
      await newBot(page)
        .getByRole("button", { name: /^OpenAI\b/ })
        .click();
      await expect(page.getByRole("heading", { name: "OpenAI", level: 2 })).toBeVisible();
      // The pointer off the rows, so none is drawn hovered.
      await page.mouse.move(0, 0);
    },
  },
  {
    // Claude's ways: the plan's setup token first, the key second (#932).
    name: "connect-claude-ways",
    query: `${ADMIN}&plan=1`,
    ready: async (page) => {
      await connectStep(page);
      await (await claudeTile(page)).click();
      await expect(page.getByRole("heading", { name: "Claude", level: 2 })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    // The plan's step: the one thing to do outside the app, and a made-up token typed, masked.
    name: "signin-token",
    query: `${ADMIN}&plan=1`,
    ready: async (page) => {
      await connectStep(page);
      await (await claudeTile(page)).click();
      await newBot(page)
        .getByRole("button", { name: /^Paste a setup token/ })
        .click();
      await page.getByTestId("paste").fill("made-up-fake-token-for-a-picture");
      await expect(page.getByTestId("paste")).toHaveAttribute("type", "password");
    },
  },
  {
    // The plan connected: what changed on the bot, with Put back.
    name: "signin-token-done",
    query: `${ADMIN}&plan=1`,
    ready: async (page) => {
      await connectStep(page);
      await (await claudeTile(page)).click();
      await newBot(page)
        .getByRole("button", { name: /^Paste a setup token/ })
        .click();
      await page.getByTestId("paste").fill("made-up-fake-token-for-a-picture");
      await newBot(page).getByRole("button", { name: "Continue" }).click();
      await expect(page.getByTestId("model-change")).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "connect-plugin",
    query: `${ADMIN}&plugin=1`,
    ready: async (page) => {
      await connectStep(page);
      await newBot(page).getByRole("button", { name: "Show more" }).click();
      await expect(newBot(page).getByRole("button", { name: /^Nimbus Cloud/ })).toBeVisible();
    },
  },
  {
    name: "connect-kept",
    query: `${ADMIN}&kept=1`,
    ready: async (page) => {
      await connectStep(page);
      await expect(page.getByTestId("kept-note")).toBeVisible();
    },
  },
  {
    name: "connect-api-key",
    query: ADMIN,
    ready: async (page) => {
      await connectStep(page);
      await page.getByText("Use an API key instead").click();
      await page.getByRole("combobox", { name: "Provider" }).selectOption("anthropic");
      await expect(page.getByText(/This replaces the Anthropic key/)).toBeVisible();
    },
  },
  {
    name: "signin-starting",
    query: `${ADMIN}&signin=starting`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByText("Asking the gateway to start the sign-in…")).toBeVisible(),
    ),
  },
  {
    name: "signin-code",
    query: ADMIN,
    ready: signIn("xAI", null, (page) => expect(page.locator(".b-code")).toBeVisible()),
  },
  {
    name: "signin-saving",
    query: `${ADMIN}&signin=saving`,
    ready: signIn("OpenAI", "Use a device code", async (page) => {
      // Saving: the steps are done, and the waiting line says so.
      await expect(page.locator(".b-card-steps > li[data-done]")).toHaveCount(2);
      await expect(page.locator(".b-connect-wait")).toHaveText(
        "The gateway is saving the sign-in. It's too late to cancel.",
      );
    }),
  },
  {
    name: "signin-paste",
    query: ADMIN,
    ready: signIn("OpenAI", "Sign in with a browser", (page) =>
      expect(page.getByTestId("paste")).toBeVisible(),
    ),
  },
  {
    name: "signin-checking",
    query: `${ADMIN}&signin=checking`,
    ready: signIn("OpenAI", "Sign in with a browser", async (page) => {
      await page.getByTestId("paste").fill("made-up-code");
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByText(/Finishing the sign-in with OpenAI/)).toBeVisible();
    }),
  },
  {
    name: "signin-host",
    query: ADMIN,
    ready: signIn("OpenAI", "Sign in with ChatGPT", (page) =>
      expect(
        page.getByText(/Waiting for OpenAI to send your browser back to the gateway/),
      ).toBeVisible(),
    ),
  },
  {
    name: "signin-domain",
    query: ADMIN,
    ready: signIn("GitHub Copilot", "GitHub Enterprise", (page) =>
      expect(page.getByText("GitHub Enterprise address")).toBeVisible(),
    ),
  },
  {
    name: "signin-label",
    query: `${ADMIN}&signin=connected`,
    ready: signIn("OpenAI", "Use a device code", (page) =>
      expect(page.getByRole("heading", { name: "Connected to OpenAI" })).toBeVisible(),
    ),
  },
  {
    name: "signin-unsure-label",
    query: `${ADMIN}&signin=unsure`,
    ready: signIn("xAI", null, async (page) => {
      await page.getByTestId("reread").getByRole("button", { name: "Name it" }).click();
      await expect(page.getByRole("heading", { name: "xAI account found" })).toBeVisible();
    }),
  },
  {
    name: "signin-label-clash",
    query: `${ADMIN}&signin=connected`,
    ready: signIn("OpenAI", "Use a device code", async (page) => {
      // The step moves focus to its card a frame after it opens; typed into before that, Label
      // loses its focus again (#1953).
      await expect(page.getByTestId("connect-done").locator(".b-connect-head")).toBeFocused();
      await page.getByRole("textbox", { name: "Label" }).fill("work");
      await expect(
        page.getByText("Another OpenAI account is called Work. Choose a different label."),
      ).toBeVisible();
    }),
  },
  {
    name: "signin-failed",
    query: `${ADMIN}&signin=failed`,
    ready: signIn("xAI", null, (page) => expect(page.getByTestId("reread")).toBeVisible()),
  },
  {
    name: "signin-failed-saved",
    query: `${ADMIN}&signin=failed&saved=1`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByTestId("reread")).toContainText("It may not be ready to use."),
    ),
  },
  {
    name: "signin-expired",
    query: `${ADMIN}&signin=expired`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByRole("heading", { name: "The sign-in expired" })).toBeVisible(),
    ),
  },
  {
    name: "signin-cancelled",
    query: ADMIN,
    ready: signIn("xAI", null, async (page) => {
      await expect(page.locator(".b-code")).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("heading", { name: "Sign-in cancelled" })).toBeVisible();
    }),
  },
  {
    name: "signin-ended",
    query: `${ADMIN}&signin=ended`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByRole("heading", { name: "The sign-in ended" })).toBeVisible(),
    ),
  },
  {
    name: "signin-busy",
    query: `${ADMIN}&signin=busy`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByRole("heading", { name: "The gateway is busy" })).toBeVisible(),
    ),
  },
  {
    name: "signin-unverified",
    query: `${ADMIN}&signin=unverified`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByRole("heading", { name: "Signed in, not confirmed" })).toBeVisible(),
    ),
  },
  {
    name: "signin-several",
    query: `${ADMIN}&signin=several`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByTestId("several").getByRole("button")).toHaveCount(2),
    ),
  },
  {
    name: "connect-key-unverified",
    query: `${ADMIN}&keyread=fail`,
    ready: async (page) => {
      await connectStep(page);
      await page.getByText("Use an API key instead").click();
      await page.getByRole("combobox", { name: "Provider" }).selectOption("openai");
      await page.getByTestId("api-key").fill("made-up-key-for-a-check");
      await page.getByRole("button", { name: "Save key" }).click();
      await expect(page.getByRole("heading", { name: "Key sent, not confirmed" })).toBeVisible();
    },
  },
  {
    name: "signin-cancel-unknown",
    query: `${ADMIN}&signin=cancel-unknown`,
    ready: signIn("xAI", null, (page) => expect(page.getByTestId("cancel-unknown")).toBeVisible()),
  },
  {
    name: "bot-connect",
    query: `${page$("bound")}&kept=1`,
    ready: async (page) => {
      await accountPage(page);
      await page.getByRole("button", { name: "Change account" }).click();
      await page.getByRole("button", { name: /^Connect an account/ }).click();
      await expect(page.getByTestId("kept-note")).toBeVisible();
    },
  },
  {
    // Claude's ways where the gateway found Claude Code: its sign-in first, the key after (#934).
    name: "bot-connect-claude-code",
    query: `${page$("bound")}&claudecode=1`,
    ready: async (page) => {
      await claudeCodeWays(page);
      await page.mouse.move(0, 0);
    },
  },
  {
    // Its page: what the gateway does before it switches the bot, and Use.
    name: "bot-claude-code-offer",
    query: `${page$("bound")}&claudecode=1`,
    ready: async (page) => {
      await claudeCodeWays(page);
      await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
      await expect(page.getByRole("button", { name: "Use", exact: true })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    // The bot switched to it: what changed on the bot.
    name: "bot-claude-code-done",
    query: `${page$("bound")}&claudecode=1`,
    ready: async (page) => {
      await claudeCodeWays(page);
      await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
      await page.getByRole("button", { name: "Use", exact: true }).click();
      await expect(page.getByTestId("model-change")).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    // The gateway didn't answer, but its settings show the bot switched: unconfirmed, and done.
    name: "bot-claude-code-unconfirmed",
    query: `${page$("bound")}&claudecode=lost`,
    ready: async (page) => {
      await claudeCodeWays(page);
      await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
      await page.getByRole("button", { name: "Use", exact: true }).click();
      await expect(page.getByTestId("model-change")).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    // The gateway's yes, then another device's model over it: changed since, not switched.
    name: "bot-claude-code-since",
    query: `${page$("bound")}&claudecode=since`,
    ready: async (page) => {
      await claudeCodeWays(page);
      await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
      await page.getByRole("button", { name: "Use", exact: true }).click();
      await expect(page.getByTestId("model-change")).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    // A press after a reconnect sends nothing, and the page offers Choose again.
    name: "bot-claude-code-stale",
    query: `${page$("bound")}&claudecode=1`,
    ready: async (page) => {
      await claudeCodeWays(page);
      await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
      await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: {
              setState(f: (s: { connection: { connectedAt: number | null } }) => unknown): void;
            };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, connectedAt: (state.connection.connectedAt ?? 0) + 1 },
        })),
      );
      await page.getByRole("button", { name: "Use", exact: true }).click();
      await expect(page.getByRole("button", { name: "Choose again" })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "signin-unconfirmed",
    query: `${ADMIN}&signin=unconfirmed`,
    ready: signIn("xAI", null, (page) =>
      expect(page.getByRole("heading", { name: "Saved, not confirmed" })).toBeVisible(),
    ),
  },
  // Settings → Accounts
  { name: "settings-accounts", query: ADMIN, ready: accounts },
  { name: "settings-accounts-unlabelled", query: `${ADMIN}&labels=none`, ready: accounts },
  { name: "settings-accounts-read", query: `scene=main&${OTTO_DISK}&access=read`, ready: accounts },
  { name: "settings-accounts-empty", query: `${ADMIN}&accounts=none`, ready: accounts },
  // Marlow's and Pip's reads failed while the others answered: the note says whose (#1292).
  {
    name: "settings-accounts-partial",
    query: `${ADMIN}&accounts=partial`,
    ready: async (page) => {
      await accounts(page);
      await expect(page.getByTestId("accounts-partial")).toBeVisible();
    },
  },
  // No account read at all: the heading's words alone, never the gateway's sentence (#1292).
  {
    name: "settings-accounts-failed",
    query: `${ADMIN}&accounts=error`,
    ready: async (page) => {
      await accounts(page);
      // One line with Try again; Connect an account stays below it.
      const settings = page.getByRole("dialog", { name: "Settings" });
      await expect(settings.getByTestId("accounts-failed")).toBeVisible();
      await expect(settings.getByRole("button", { name: "Connect an account" })).toBeVisible();
    },
  },
  {
    name: "settings-account-page",
    query: ADMIN,
    ready: async (page) => {
      await accounts(page);
      await page.getByRole("button", { name: /^OpenAI · Work, / }).click();
      await expect(page.getByTestId("account-facts")).toBeVisible();
    },
  },
  {
    name: "settings-account-kept",
    query: ADMIN,
    ready: async (page) => {
      await accounts(page);
      await page.getByRole("button", { name: /^Anthropic · Pip's key, / }).click();
      await expect(page.getByTestId("account-facts")).toBeVisible();
    },
  },
  {
    name: "settings-disconnect",
    query: ADMIN,
    ready: async (page) => {
      await accounts(page);
      await page.getByRole("button", { name: /^OpenAI · Work, / }).click();
      await page.getByRole("button", { name: "Disconnect…" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  // A bot's settings
  {
    name: "bot-settings",
    query: page$("bound"),
    ready: (page) => expect(page.getByTestId("account-word")).toHaveText("Bound"),
  },
  { name: "bot-account-bound", query: page$("bound"), ready: accountPage },
  { name: "bot-account-locked", query: page$("locked"), ready: accountPage },
  { name: "bot-account-stale", query: page$("stale"), ready: accountPage },
  { name: "bot-account-gone", query: page$("gone"), ready: accountPage },
  { name: "bot-account-read-failed", query: page$("failed"), ready: accountPage },
  { name: "bot-account-multi", query: page$("multi"), ready: accountPage },
  { name: "bot-account-gateway", query: page$("gateway"), ready: accountPage },
  { name: "bot-account-retained", query: page$("retained"), ready: accountPage },
  { name: "bot-account-lost", query: page$("lost"), ready: accountPage },
  { name: "bot-account-none", query: page$("none"), ready: accountPage },
  { name: "bot-account-differs", query: page$("differs"), ready: accountPage },
  { name: "bot-account-configured", query: page$("configured"), ready: accountPage },
  { name: "bot-account-unavailable", query: page$("unavailable"), ready: accountPage },
  { name: "bot-account-elsewhere", query: page$("elsewhere"), ready: accountPage },
  { name: "bot-account-unwritten", query: page$("unwritten"), ready: accountPage },
  { name: "bot-account-read-only", query: page$("locked", "read"), ready: accountPage },
  // The lock's own page, in each state it has.
  { name: "bot-lock-bound", query: page$("bound"), ready: lockPage },
  { name: "bot-lock-locked", query: page$("locked"), ready: lockPage },
  { name: "bot-lock-stale", query: page$("stale"), ready: lockPage },
  { name: "bot-lock-gone", query: page$("gone"), ready: lockPage },
  { name: "bot-lock-read-failed", query: page$("failed"), ready: lockPage },
  { name: "bot-lock-multi", query: page$("multi"), ready: lockPage },
  { name: "bot-lock-configured", query: page$("configured"), ready: lockPage },
  { name: "bot-lock-unavailable", query: page$("unavailable"), ready: lockPage },
  { name: "bot-lock-read-only", query: page$("locked", "read"), ready: lockPage },
  // OpenClaw 2026.10.10 on changes a bot's account order only while the gateway is stopped.
  {
    name: "bot-account-bound-stopped",
    query: `${page$("bound")}&version=2026.11.10`,
    ready: accountPage,
  },
  {
    name: "bot-account-stale-stopped",
    query: `${page$("stale")}&version=2026.11.10`,
    ready: accountPage,
  },
  {
    name: "bot-lock-bound-stopped",
    query: `${page$("bound")}&version=2026.11.10`,
    ready: lockPage,
  },
  {
    name: "bot-lock-stale-stopped",
    query: `${page$("stale")}&version=2026.11.10`,
    ready: lockPage,
  },
  // Below admin the unlock and the clear stay the gateway's steps; with admin they are buttons.
  {
    name: "bot-account-unlock-stopped",
    query: `${page$("locked", "write")}&version=2026.11.10`,
    ready: async (page) => {
      await lockPage(page);
      await page.locator("details.b-disclosure", { hasText: "Unlock" }).locator("summary").click();
      await expect(page.getByTestId("stopped-steps")).toBeVisible();
    },
  },
  {
    name: "bot-account-retained-stopped",
    query: `${page$("retained", "write")}&version=2026.11.10`,
    ready: accountPage,
  },
  // Unlock with a button (F-592): its confirmation, and the page after the gateway's read.
  {
    name: "bot-account-unlock-confirm",
    query: `${page$("locked")}&version=2026.11.10`,
    ready: async (page) => {
      await lockPage(page);
      await page.getByRole("button", { name: "Unlock…" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  {
    name: "bot-account-unlocked",
    query: page$("locked"),
    ready: async (page) => {
      await lockPage(page);
      await page.getByRole("button", { name: "Unlock…" }).click();
      await page.getByRole("button", { name: "Unlock", exact: true }).click();
      await expect(page.getByTestId("clear-outcome")).toBeVisible();
    },
  },
  {
    name: "bot-change-account",
    query: page$("locked"),
    ready: async (page) => {
      await accountPage(page);
      await page.getByRole("button", { name: "Change account" }).click();
      await page.getByRole("radio", { name: /^OpenAI · Home/ }).click();
      await expect(page.getByText(/Otto is locked to OpenAI · Work\. After saving/)).toBeVisible();
    },
  },
  {
    name: "bot-change-provider",
    query: page$("bound"),
    ready: async (page) => {
      await accountPage(page);
      await page.getByRole("button", { name: "Change account" }).click();
      await page.getByRole("radio", { name: /^xAI · Personal/ }).click();
      await expect(page.getByText("Choose one of xAI's models for Otto.")).toBeVisible();
    },
  },
];

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of SCENES) {
        test(`accounts: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          await scene.ready(page);
          await settle(page);
          await picture(page, `${scene.name}-${theme}-${size.name}.png`);
        });
      }
      // At phone width, Settings › Accounts whole: it runs past the phone's height.
      if (size.phone)
        test("accounts: settings-accounts, the whole section", async ({ page }) => {
          await openFixture(page, ADMIN, theme);
          await accounts(page);
          await wholeSection(page);
          await picture(page, `settings-accounts-whole-${theme}-${size.name}.png`);
        });
    });
  }
}

test.describe("1440 dark", () => {
  test.use(contextFor(SIZES[0]!, "dark"));
  test("F-052: a slow create says it's still creating and a failed one to try again, keeping what was typed", async ({
    page,
  }) => {
    for (const [create, words] of [
      ["slow", "Still creating. What you entered is kept."],
      ["failed", "Could not create the bot. Please try again."],
    ] as const) {
      await openFixture(page, `${ADMIN}&create=${create}`);
      await accountStep(page);
      await page.getByRole("radio", { name: /^OpenAI · Work/ }).click();
      await page.getByTestId("create").click();
      await expect(newBot(page).getByText(words, { exact: true })).toBeVisible();
      await expect(newBot(page)).toBeVisible();
      if (create === "failed") {
        await newBot(page).getByRole("button", { name: "Back" }).click();
        await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("Viral");
        await expect(page.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
          "Keeps my notes in order.",
        );
      }
    }
  });

  test("F-679: a bot's Claude tile switches it to Claude Code's sign-in, and Done leaves it there", async ({
    page,
  }) => {
    type Fixture = {
      sent: { type: string }[];
      setState(
        f: (s: { accounts: { bindings: { botId: string; primary: string | null }[] } }) => unknown,
      ): void;
    };
    const sent = () =>
      page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
          .map(({ type }) => type)
          .filter((type) => type === "switchToClaudeCode" || type === "dismissSignIn"),
      );
    // Otto's model as the fixture's gateway holds it.
    const ottoModel = () =>
      page.evaluate(() => {
        let primary: string | null = null;
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => {
          primary = state.accounts.bindings.find((b) => b.botId === "otto")?.primary ?? null;
          return state;
        });
        return primary;
      });
    // No offer where the gateway didn't find Claude Code: the tile opens the key's fields.
    await openFixture(page, page$("bound"), "dark");
    await botConnect(page);
    await expect(
      page.getByRole("list", { name: "Providers" }).getByRole("button", { name: /^Claude\b/ }),
    ).toHaveCount(0);
    await openFixture(page, `${page$("bound")}&claudecode=1`, "dark");
    await claudeCodeWays(page);
    // The row opens its page; only Use switches the bot.
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    await expect(page.getByTestId("claude-code-offer")).toContainText(
      "The gateway found Claude Code on",
    );
    expect(await sent()).toEqual([]);
    expect(await ottoModel()).toBe("openai/gpt-5.5@openai:work");
    await page.getByRole("button", { name: "Use", exact: true }).click();
    // The pressed Use goes, so the result's title takes the focus when it shows.
    await expect(page.getByRole("heading", { name: "Switched to Claude Code" })).toBeFocused();
    // Activation doesn't say what it replaced: the earlier model is only the one Clawtrate last saw.
    await expect(page.getByTestId("model-change")).toHaveText(
      "Otto now uses Claude Opus 5.5. Before the switch, Clawtrate last saw Otto on GPT-5.5.",
    );
    expect(await ottoModel()).toBe("anthropic/claude-opus-5-5");
    // Activation doesn't say what it replaced, so nothing offers to write it back.
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { name: "Account", level: 3 })).toBeVisible();
    // The page started no sign-in, so Done dismisses none.
    expect(await sent()).toEqual(["switchToClaudeCode"]);
  });
  test("F-679: a switch the gateway didn't answer is unconfirmed, with Done and no second switch", async ({
    page,
  }) => {
    await openFixture(page, `${page$("bound")}&claudecode=lost`, "dark");
    await claudeCodeWays(page);
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    await page.getByRole("button", { name: "Use", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Switch not confirmed" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Otto wasn't switched" })).toHaveCount(0);
    await expect(page.getByText(/its settings show Otto on Claude Opus 5\.5/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  });
  test("F-679: a connection lost after the switch is sent says Switch not confirmed", async ({
    page,
  }) => {
    await openFixture(page, `${page$("bound")}&claudecode=dropped`, "dark");
    await claudeCodeWays(page);
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    await page.getByRole("button", { name: "Use", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Switch not confirmed" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Otto wasn't switched" })).toHaveCount(0);
    await expect(page.getByText(/before Clawtrate could confirm the change/)).toBeVisible();
    await expect(page.getByTestId("model-change")).toHaveCount(0);
  });
  test("F-679: a host reply lost after the switch is sent says Switch not confirmed", async ({
    page,
  }) => {
    await openFixture(page, `${page$("bound")}&claudecode=hostlost`, "dark");
    await claudeCodeWays(page);
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    await page.getByRole("button", { name: "Use", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Switch not confirmed" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Otto wasn't switched" })).toHaveCount(0);
    await expect(page.getByText(/before Clawtrate could confirm the change/)).toBeVisible();
  });
  test("F-679: a switch whose read after shows other settings says the settings changed since", async ({
    page,
  }) => {
    await openFixture(page, `${page$("bound")}&claudecode=since`, "dark");
    await claudeCodeWays(page);
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    await page.getByRole("button", { name: "Use", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Otto's settings changed since" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Switched to Claude Code" })).toHaveCount(0);
    await expect(page.getByText(/now runs on its sign-in/)).toHaveCount(0);
    await expect(page.getByTestId("model-change")).toContainText("Otto now uses");
    await expect(page.getByTestId("model-change")).not.toContainText("Claude Opus");
  });
  test("F-679: an offer from before a reconnect is found again before another press", async ({
    page,
  }) => {
    type Fixture = {
      setState(f: (s: { connection: { connectedAt: number | null } }) => unknown): void;
    };
    await openFixture(page, `${page$("bound")}&claudecode=1`, "dark");
    await claudeCodeWays(page);
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    // The connection is made again while the page is open: the offer it shows is the old one's.
    await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, connectedAt: (state.connection.connectedAt ?? 0) + 1 },
      })),
    );
    await page.getByRole("button", { name: "Use", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Otto wasn't switched" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await page.getByRole("button", { name: "Choose again" }).click();
    // The find of the new connection offers it again, and its press switches the bot.
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    await page.getByRole("button", { name: "Use", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Switched to Claude Code" })).toBeVisible();
  });
  test("F-679: an expired Claude Code sign-in leaves the bot as it was and offers Try again", async ({
    page,
  }) => {
    await openFixture(page, `${page$("bound")}&claudecode=auth`, "dark");
    await claudeCodeWays(page);
    await page.getByRole("button", { name: /^Use Claude Code's sign-in/ }).click();
    await page.getByRole("button", { name: "Use", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Otto wasn't switched" })).toBeVisible();
    await expect(page.getByText(/isn't signed in, or its sign-in has expired/)).toBeVisible();
    await expect(page.getByTestId("model-change")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });
  test("accounts: found on the gateway, after the accounts it holds", async ({ page }) => {
    await openFixture(page, `${ADMIN}&found=1`, "dark");
    // Settings on another section never asks the gateway's finder; Accounts does.
    const finds = () =>
      page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
          ).clawtrateFixture.sent.filter((command) => command.type === "findAccounts").length,
      );
    // Settings opens on Accounts the first time; then on the Gateway, the section shown last.
    await accounts(page);
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Gateway", exact: true }).click();
    await page.keyboard.press("Escape");
    const before = await finds();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(page.getByRole("heading", { name: "Gateway", level: 3 })).toBeVisible();
    expect(await finds()).toBe(before);
    await page.keyboard.press("Escape");
    await accounts(page);
    expect(await finds()).toBeGreaterThan(before);
    const found = page.getByTestId("found");
    await expect(found.locator("[data-found]")).toHaveCount(2);
    await found.scrollIntoViewIfNeeded();
    await settle(page);
    await picture(page, "settings-accounts-found-dark-1440.png");
  });
});

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark waiting binding`, () => {
    test.use(contextFor(size, "dark"));

    test("accounts: bot-settings-waiting", async ({ page }) => {
      await openFixture(page, page$("waiting"), "dark");
      await expect(page.getByTestId("account-word")).toHaveText("Waiting to apply");
      await expect(page.getByText("Waiting for the gateway to apply a change.")).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Model" })).toHaveCount(0);
      await settle(page);
      await picture(page, `bot-settings-waiting-dark-${size.name}.png`);
    });

    test("accounts: bot-account-waiting", async ({ page }) => {
      await openFixture(page, page$("waiting"), "dark");
      await accountPage(page);
      await expect(page.getByText("Waiting for the gateway to apply a change.")).toBeVisible();
      await expect(page.getByText("The gateway's default model.")).toHaveCount(0);
      await settle(page);
      await picture(page, `bot-account-waiting-dark-${size.name}.png`);
    });
  });
}
