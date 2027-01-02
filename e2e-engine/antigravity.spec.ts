// Antigravity in the app, on an engine of its own (opencode-engine.ts), offered there as every
// released build offers it. The engine runs its own Antigravity adapter on a made-up `agy`
// (`fake-antigravity.mjs` in the agents package): no real Antigravity runs. Not on the computer, it
// is folded under More agents with its maker's own install line to run, which the engine never
// runs, and Check again finds it once it is there. Signed out, its row shows its own sign-in,
// `agy login`, for the person to run. An editor's launcher named `agy` is no Antigravity: only its
// version is asked, and its row says Antigravity isn't there. A bot made on it in New bot runs on
// `agy acp` on Antigravity's own model, answers, asks before a command, lists Antigravity's models
// in its settings and runs on the one chosen; it shows no Ask before changes, which waits until
// Antigravity's asking is checked on the real program, and Your plan says it reports no limits. A
// message whose first word is a slash command is refused by the engine in its own words, and
// nothing reaches the program.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { startAcpEngine } from "./opencode-engine.ts";
import { settingsPage } from "./settings-page.ts";
import { openBotSettings } from "./bot-settings-page.ts";

/**
 * A bot made from the first run, on the subscription `account`, asked one first request;
 * `chosen` sees it chosen.
 */
async function makeBot(
  page: Page,
  name: string,
  account: string,
  chosen: (choice: Locator) => Promise<void> = async () => {},
) {
  await page
    .getByTestId("first-run")
    .getByRole("button", { name: "Set up your first bot" })
    .click();
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the notes in order.");
  const choice = dialog.locator(`[data-value="${account}"]`);
  await choice.click();
  await chosen(choice);
  // A first request with Create and ask, so the bot answers once as it opens (#3734).
  await dialog.getByRole("textbox", { name: "First request" }).fill("Say hello.");
  await dialog.getByRole("button", { name: "Create and ask" }).click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

/** Its maker's own install line for macOS and Linux. */
const INSTALL = "curl -fsSL https://antigravity.google/cli/install.sh | bash";
/** Above its command, under Other ways. */
const RUN = "Run Google's command in Terminal, then press Check again.";
const SLASH = "Antigravity bots don't take slash commands. Start your message with a word.";
/** What the made-up program answers, on the model and in the mode it ran in. */
const ran = (model: string) => `On ${model}, in auto.`;

test("#6989: not on the computer, Antigravity is folded under More agents with its maker's own install line to run, and Check again finds it", async ({
  page,
}) => {
  const engine = await startAcpEngine("antigravity", "not-found");
  try {
    await engine.open(page);
    const first = page.getByTestId("first-run");
    await expect(first.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await expect(first.locator('[data-agent="antigravity"]')).toHaveCount(0);
    const more = first.getByRole("button", { name: "More agents" });
    await more.click();
    // Folded in their fixed order, after the agents listed: last of the agents a released build
    // offers.
    const rows = first.locator("[data-agent]");
    await expect(rows).toHaveCount(6);
    await expect(rows.nth(5)).toHaveAttribute("data-agent", "antigravity");
    const row = first.locator('[data-agent="antigravity"]');
    await expect(row).toHaveAttribute("data-state", "not-found");
    await expect(row.getByText("Antigravity", { exact: true })).toBeVisible();
    // Its maker's page first, then its command under Other ways.
    await expect(row.getByRole("button", { name: "Get Antigravity" })).toBeVisible();
    await expect(row).toContainText(RUN);
    await expect(row.locator("code")).toHaveText(INSTALL);
    // The engine installs nothing of it: the line is the person's to run.
    await expect(row.getByRole("button", { name: "Set up" })).toHaveCount(0);
    expect(engine.starts()).toEqual([]);

    // Installed and signed in by the person: Check again finds it, and it moves up.
    engine.set("ready");
    await row.getByRole("button", { name: "Check again" }).click();
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row.getByText("Your Antigravity plan")).toBeVisible();
    await expect(row).not.toHaveAttribute("data-fold");
    await expect(row.locator("code")).toHaveCount(0);
  } finally {
    await engine.close();
  }
});

test("#6989: signed out, Antigravity's row shows its own sign-in, `agy login`, to run, and Check again finds it signed in", async ({
  page,
}) => {
  const engine = await startAcpEngine("antigravity", "signed-out");
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="antigravity"]');
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(row).toContainText("Clawtrate can't start Antigravity's sign-in here.");
    await expect(row).toContainText(RUN);
    await expect(row.locator("code")).toHaveText("agy login");
    // The sign-in is the person's: the engine starts none.
    await expect(row.getByRole("button", { name: "Sign in" })).toHaveCount(0);
    engine.set("ready");
    await row.getByRole("button", { name: "Check again" }).click();
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row.getByText("Your Antigravity plan")).toBeVisible();
    // Its version, then whether it is signed in, each time; never its sign-in.
    const starts = engine.starts();
    expect(starts.slice(0, 2)).toEqual(["--version", "login --status"]);
    expect(starts).not.toContain("login");
  } finally {
    await engine.close();
  }
});

test("#6989: an editor's launcher named agy is no Antigravity: only its version is asked, and its row says Antigravity isn't there", async ({
  page,
}) => {
  const engine = await startAcpEngine("antigravity", "launcher");
  try {
    await engine.open(page);
    const first = page.getByTestId("first-run");
    await expect(first.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await first.getByRole("button", { name: "More agents" }).click();
    const row = first.locator('[data-agent="antigravity"]');
    await expect(row).toHaveAttribute("data-state", "not-found");
    await expect(row.locator("code")).toHaveText(INSTALL);
    const looked = engine.starts().length;
    await row.getByRole("button", { name: "Check again" }).click();
    await expect.poll(() => engine.starts().length).toBeGreaterThan(looked);
    await expect(row).toHaveAttribute("data-state", "not-found");
    // Never started with `acp`, nor with anything but `--version`.
    expect(new Set(engine.starts())).toEqual(new Set(["--version"]));
  } finally {
    await engine.close();
  }
});

test("#6989: a bot made on Antigravity runs on `agy acp` on its own model, asks before a command, offers its models, and shows Antigravity in Runs on and Your plan", async ({
  page,
}) => {
  const engine = await startAcpEngine("antigravity", "ready");
  try {
    await engine.open(page);
    await makeBot(page, "Ada", "antigravity:antigravity", async (choice) => {
      await expect(choice).toContainText("Antigravity");
    });

    // Its first message runs on Antigravity's own model, at full access, in the mode it has.
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText(ran("gemini-neon"), { exact: true })).toBeVisible();
    expect(engine.opened.filter((each) => each.agent === "antigravity")[0]).toEqual({
      agent: "antigravity",
      model: "gemini-neon",
      permissionMode: "full-access",
    });
    expect(engine.starts()).toContain("acp");

    // A command it asks about first: allowed once, it runs.
    const field = page.getByTestId("composer-input");
    await field.fill("Run the shell");
    await field.press("Enter");
    const approval = page.getByTestId("approval-card");
    await expect(approval).toContainText("npm run test");
    // One-time choices only, so no rule to keep: the card's yes is a plain Allow.
    await expect(approval.getByRole("button", { name: "Always allow" })).toHaveCount(0);
    await expect(approval.getByRole("button", { name: "Allow once" })).toHaveCount(0);
    await approval.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(transcript.getByText("I ran it.", { exact: true })).toBeVisible();

    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const tab = page.getByTestId("bot-settings");
    await expect(tab.locator('[data-bs="subscription"]')).toHaveAccessibleName(
      /^Runs on, Antigravity\b/,
    );
    // Not offered until Antigravity's asking is checked on the real program.
    await expect(tab.getByTestId("bot-ask-first")).toHaveCount(0);
    // Its models, as its program lists them, and the one chosen is the next run's.
    const model = tab.getByTestId("model-select");
    await expect(model).toHaveAccessibleName("Model: gemini-neon");
    await model.click();
    const menu = page.getByRole("menu", { name: "Model" });
    await expect(menu.getByRole("menuitemradio", { name: "gemini-neon" })).toBeVisible();
    await menu.getByRole("menuitemradio", { name: "gemini-helium" }).click();
    await expect(model).toHaveAccessibleName("Model: gemini-helium");
    await field.fill("Which model?");
    await field.press("Enter");
    await expect(transcript.getByText(ran("gemini-helium"), { exact: true })).toBeVisible();

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    await expect(page.getByTestId("limit-never")).toHaveText(
      "Antigravity doesn't report its limits.",
    );
  } finally {
    await engine.close();
  }
});

test("#6989: a message to an Antigravity bot whose first word is a slash command is refused in the engine's words, and nothing reaches the program", async ({
  page,
}) => {
  const engine = await startAcpEngine("antigravity", "ready");
  try {
    await engine.open(page);
    await makeBot(page, "Ada", "antigravity:antigravity");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText(ran("gemini-neon"), { exact: true })).toBeVisible();
    const turns = engine.turns.length;
    const field = page.getByTestId("composer-input");
    await field.fill("/usage");
    await field.press("Enter");
    await expect(page.getByRole("group", { name: "Notifications" })).toContainText(SLASH);
    await expect(field).toHaveValue("/usage");
    await expect(transcript.getByText("/usage", { exact: true })).toHaveCount(0);
    expect(engine.turns.length).toBe(turns);
    // A message that starts with a path goes as written, and is answered.
    await field.fill("/etc/hosts has a bad line");
    await field.press("Enter");
    await expect(transcript.getByText("/etc/hosts has a bad line", { exact: true })).toBeVisible();
    await expect(transcript.getByText(ran("gemini-neon"), { exact: true })).toHaveCount(2);
    expect(engine.turns.map((turn) => turn.text)).not.toContain("/usage");
  } finally {
    await engine.close();
  }
});
