// `/theme` in a bot's chat, on a real engine whose scripted agents answer a question as the check
// says: the app's own command, never a message. A theme is saved and in use and the task gains no
// message and no turn, read back from the engine and again after a reload; the app's `/theme`
// wins over the agent's own command of that name; a Copilot bot shows no refusal; Stop, the time
// limit and a refused answer keep the words; bare `/theme` opens Appearance; and on an engine from
// before the question call, `/theme x` is sent as a message, as it always was.
import { fullDesign } from "../packages/ui/test/studio-design.ts";
import { expect, test, type Page } from "@playwright/test";
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";
import {
  BOT_SAYS,
  COPILOT_MODEL,
  MODELS,
  startThemeEngine,
  type ThemeEngine,
} from "./theme-engine.ts";
import { openViewer } from "./viewer.ts";

let engine: ThemeEngine;
test.afterEach(async () => {
  await engine?.close();
});

const SIX = {
  background: "#101828",
  sidebar: "#0b1220",
  accent: "#d4a84b",
  messages: "#26334d",
  text: "#f2ede1",
  secondary: "#7d93c7",
};
const MIDNIGHT = {
  ...fullDesign,
  name: "Midnight Gold",
  light: { ...SIX, background: "#f7f3ea" },
  dark: SIX,
};

const field = (page: Page) => page.getByTestId("composer-input");
const ground = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
const userRows = (page: Page) =>
  page.getByTestId("transcript").locator('[data-testid="transcript-turn"][data-role="user"]');

/** A bot on `agent`, made as New bot makes one, and its chat open in `page`. */
async function chat(page: Page, agent: "codex" | "copilot", name = "Fern") {
  const model = agent === "copilot" ? COPILOT_MODEL.id : MODELS.codex!.id;
  const { botId } = await command<{ botId: string }>(engine.url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: agent,
    model,
    effort: null,
    job: "Looks after the garden.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  await page.goto(engine.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  await expect(field(page)).toBeVisible();
  return botId;
}

/** What the engine holds of the bot's chat: its messages and its runs, read by another viewer. */
async function heldBy(botId: string) {
  const viewer = await openViewer(engine.url);
  try {
    const { key } = await viewer.call<{ key: string }>({ type: "newMainTask", botId });
    await viewer.call({ type: "openSession", key });
    await expect.poll(() => viewer.state().transcripts[key] !== undefined).toBe(true);
    const transcript = viewer.state().transcripts[key]!;
    return { items: transcript.items.length, runs: transcript.runs.length };
  } finally {
    viewer.close();
  }
}

async function type(page: Page, words: string, count: number) {
  await field(page).fill(words);
  await field(page).press("Enter");
  await expect.poll(() => engine.asked.length).toBe(count);
  return engine.asked[count - 1]!;
}

test("F-776: /theme and words save a theme and put it in use, and the task gains nothing", async ({
  page,
}) => {
  engine = await startThemeEngine();
  const botId = await chat(page, "codex");
  const before = await ground(page);
  const asked = await type(page, "/theme midnight blue with soft gold accents", 1);
  expect(asked.input.prompt).toBe("midnight blue with soft gold accents");
  await expect(userRows(page)).toHaveText("/theme midnight blue with soft gold accents");
  // Waiting: the words held in the box, Stop offered, focus kept.
  await expect(field(page)).toHaveAttribute("readonly", "");
  await expect(field(page)).toHaveValue("/theme midnight blue with soft gold accents");
  await expect(page.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
  await expect(field(page)).toBeFocused();
  asked.answer(JSON.stringify(MIDNIGHT));
  await expect(page.getByTestId("theme-saved")).toContainText(
    "Created and saved Midnight Gold. Find it in Settings → Appearance.",
  );
  await expect(field(page)).toHaveValue("");
  await expect.poll(() => ground(page)).not.toBe(before);

  await expect(
    page.getByTestId("theme-exchange").getByRole("group", { name: "Studio" }),
  ).toContainText("Created and saved Midnight Gold. Find it in Settings → Appearance.");
  // Nothing reached the bot: no turn, and no message or run in the task, as the engine holds it.
  expect(engine.turns).toEqual([]);
  expect(await heldBy(botId)).toEqual({ items: 0, runs: 0 });
  await page.reload();
  await expect(field(page)).toBeVisible();
  await expect(userRows(page)).toHaveCount(0);
  expect(await heldBy(botId)).toEqual({ items: 0, runs: 0 });

  // The local exchange ends with the window. The saved theme stays in use.
  const designed = await ground(page);
  expect(designed).not.toBe(before);
});

test("exact theme commands answer locally and a longer description still asks Studio", async ({
  page,
}) => {
  engine = await startThemeEngine();
  const id = await chat(page, "codex");
  const ask = await type(page, "/theme midnight blue", 1);
  ask.answer(JSON.stringify(MIDNIGHT));
  await expect(page.getByTestId("theme-saved")).toBeVisible();
  const exchanges = page.getByTestId("theme-exchange");
  async function local(words: string, answer: string | RegExp) {
    const text = "/theme " + words;
    const next = exchanges.nth(await exchanges.count());
    await field(page).fill(text);
    await field(page).press("Enter");
    await expect(next.getByRole("group", { name: "You" })).toHaveText(text);
    await expect(next.getByRole("group", { name: "Studio" })).toContainText(answer);
    await expect(field(page)).toHaveValue("");
  }
  await local("list", /Midnight Gold/);
  await local("light", "Midnight Gold is in light mode.");
  await expect(page.getByTestId("theme-saved")).toHaveCount(1);
  await expect(exchanges.nth(1).getByRole("button")).toHaveCount(0);
  const light = exchanges.nth(2).getByRole("button", { name: "Undo light mode" });
  await expect(light).toBeVisible();
  await local("undo", "Undid the appearance change. Midnight Gold is active.");
  await expect(page.getByTestId("theme-saved")).toHaveCount(1);
  await expect(light).toHaveCount(0);
  await exchanges.last().getByRole("button", { name: "Undo going back to Midnight Gold" }).click();
  await expect(light).toBeVisible();
  await local("system", "Following your system appearance.");
  await expect(exchanges.last().getByRole("button")).toHaveAccessibleName(
    "Undo following the system",
  );
  await local("dark", "Midnight Gold is in dark mode.");
  await expect(exchanges.last().getByRole("button", { name: "Undo dark mode" })).toBeVisible();
  await local("reset", "Restored Clawtrate. Your saved themes are still here.");
  await expect(exchanges.last().getByRole("button", { name: "Undo reset" })).toBeVisible();
  await local("midnight gold", "Midnight Gold is active.");
  await expect(
    exchanges.last().getByRole("button", { name: "Undo switching to Midnight Gold" }),
  ).toBeVisible();
  await local("what is my current theme?", /Midnight Gold uses #101828/);
  await expect(exchanges.last().getByRole("button")).toHaveCount(0);
  expect(engine.asked).toHaveLength(1);
  expect(engine.turns).toEqual([]);
  expect(await heldBy(id)).toEqual({ items: 0, runs: 0 });
  const next = await type(page, "/theme Midnight Gold but darker", 2);
  expect(next.input.prompt).toBe("Midnight Gold but darker");
  next.answer(JSON.stringify({ ...MIDNIGHT, name: "Night Sky" }));
  await expect(page.getByTestId("theme-saved").last()).toContainText(
    "Created and saved Night Sky.",
  );
});

test("a bot reply stays between two Studio exchanges across a fresh engine snapshot", async ({
  page,
}) => {
  const held = Promise.withResolvers<void>();
  engine = await startThemeEngine({ beforeBotReply: held.promise });
  const botId = await chat(page, "codex");
  const { key } = await command<{ key: string }>(engine.url, () => ({
    type: "newMainTask",
    botId,
  }));
  const transcript = page.getByTestId("transcript");
  const rows = transcript.getByTestId("transcript-turn");
  for (const text of ["Hello", "/theme list", "/theme light"]) {
    await field(page).fill(text);
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("");
    if (text === "Hello") await expect.poll(() => engine.turns).toEqual(["Hello"]);
    if (text === "/theme list") {
      await expect(page.getByTestId("theme-exchange")).toContainText("Clawtrate");
      held.resolve();
      await expect(transcript.getByText(BOT_SAYS)).toBeVisible();
    }
  }
  const order = [
    /Hello/,
    /\/theme list/,
    /Clawtrate/,
    new RegExp(BOT_SAYS),
    /\/theme light/,
    /in light mode/,
  ];
  await expect(rows).toHaveText(order);
  expect(engine.hasTask(key)).toBe(true);
  engine.reloadTask(key);
  expect(engine.hasTask(key)).toBe(false);
  await expect.poll(() => engine.hasTask(key)).toBe(true);
  await expect(rows).toHaveText(order);
  await transcript.getByRole("button", { name: "Undo light mode" }).click();
  expect(engine.turns).toEqual(["Hello"]);
  expect(await heldBy(botId)).toEqual({ items: 2, runs: 1 });
});

test("a local exchange keeps its place between ordinary messages", async ({ page }) => {
  engine = await startThemeEngine();
  await chat(page, "codex");
  for (const text of ["First message", "/theme list", "Last message"]) {
    await field(page).fill(text);
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("");
    await expect(userRows(page).last()).toHaveText(text);
    if (text === "First message")
      await expect(page.getByTestId("transcript").getByText(BOT_SAYS)).toBeVisible();
  }
  await expect(userRows(page)).toHaveText(["First message", "/theme list", "Last message"]);
  await expect.poll(() => engine.turns).toEqual(["First message", "Last message"]);
  expect(engine.asked).toHaveLength(0);
});

test("F-776: Undo on the Studio reply puts back the theme that was in use", async ({ page }) => {
  engine = await startThemeEngine();
  await chat(page, "codex");
  const before = await ground(page);
  const asked = await type(page, "/theme midnight blue", 1);
  asked.answer(JSON.stringify(MIDNIGHT));
  const notice = page.getByTestId("theme-saved");
  await expect(notice).toContainText(
    "Created and saved Midnight Gold. Find it in Settings → Appearance.",
  );
  await notice.getByRole("button", { name: "Undo creating Midnight Gold" }).click();
  await expect.poll(() => ground(page)).toBe(before);
  await expect(notice).toHaveCount(0);
});

test("F-776: the app's /theme wins over the agent's own command of that name", async ({ page }) => {
  engine = await startThemeEngine();
  await chat(page, "codex");
  // A turn tells the agent's own commands, `theme` among them.
  await field(page).fill("hello");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText(BOT_SAYS)).toBeVisible();
  await field(page).fill("/");
  const rows = page.getByTestId("composer-menu-row");
  await expect(rows.first()).toHaveAttribute("data-name", "theme");
  await expect(rows.first()).toContainText("Design a theme from a description");
  await expect(page.locator('[data-testid="composer-menu-row"][data-name="theme"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="composer-menu-row"][data-name="review"]')).toHaveCount(
    1,
  );
  await rows.first().click();
  await expect(field(page)).toHaveValue("/theme ");
  await field(page).pressSequentially("midnight blue");
  await field(page).press("Enter");
  await expect.poll(() => engine.asked.length).toBe(1);
  engine.asked[0]!.answer(JSON.stringify(MIDNIGHT));
  await expect(page.getByTestId("theme-saved")).toContainText(
    "Created and saved Midnight Gold. Find it in Settings → Appearance.",
  );
  // Only the first message reached the bot.
  expect(engine.turns).toEqual(["hello"]);
});

test("F-776: on a Copilot bot, /theme shows no refusal and saves the theme", async ({ page }) => {
  engine = await startThemeEngine({ copilot: true });
  const botId = await chat(page, "copilot", "Ivy");
  const asked = await type(page, "/theme midnight blue", 1);
  asked.answer(JSON.stringify(MIDNIGHT));
  await expect(page.getByTestId("theme-saved")).toContainText(
    "Created and saved Midnight Gold. Find it in Settings → Appearance.",
  );
  await expect(page.getByText("Copilot bots don't take slash commands")).toHaveCount(0);
  expect(engine.turns).toEqual([]);
  expect(await heldBy(botId)).toEqual({ items: 0, runs: 0 });
});

test("F-787 F-776: Stop, the time limit and a refused answer each keep the words in the box", async ({
  page,
}) => {
  engine = await startThemeEngine();
  await chat(page, "codex");
  const words = "/theme midnight blue";

  const stopped = await type(page, words, 1);
  await page.getByRole("button", { name: "Stop creating theme" }).click();
  await expect.poll(() => stopped.stopped()).toBe(true);
  await expect(page.getByText("Theme creation stopped.", { exact: true })).toBeVisible();
  await expect(field(page)).toHaveValue(words);
  await expect(field(page)).not.toHaveAttribute("readonly", "");

  // Escape stops one too, from the box.
  const escaped = await type(page, words, 2);
  await field(page).press("Escape");
  await expect.poll(() => escaped.stopped()).toBe(true);
  await expect(field(page)).toHaveValue(words);

  const late = await type(page, words, 3);
  late.input.onFirstOutput!();
  engine.advance(3_600_000);
  await expect.poll(() => late.stopped()).toBe(true);
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Studio stopped after one hour. Your prompt and theme are unchanged." }),
  ).toBeVisible();
  await expect(field(page)).toHaveValue(words);

  const refused = await type(page, words, 4);
  refused.answer("Neon would look great.");
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "The theme data was missing or malformed. Your theme is unchanged." }),
  ).toBeVisible();
  await expect(field(page)).toHaveValue(words);
  expect(engine.turns).toEqual([]);
});

test("F-776: bare /theme opens Settings › Appearance and clears the box", async ({ page }) => {
  engine = await startThemeEngine();
  await chat(page, "codex");
  await field(page).fill("/theme");
  await field(page).press("Enter");
  const settings = settingsPage(page);
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  await expect(page.getByRole("region", { name: "Studio", exact: true })).toBeVisible();
  expect(engine.asked).toEqual([]);
  expect(engine.turns).toEqual([]);
});

test("F-776: on an engine from before the question call, /theme x is sent as a message", async ({
  page,
}) => {
  engine = await startThemeEngine();
  engine.forgetTheCall();
  await chat(page, "codex");
  await field(page).fill("/theme x");
  await field(page).press("Enter");
  await expect.poll(() => engine.turns).toEqual(["/theme x"]);
  await expect(page.getByTestId("transcript").getByText(BOT_SAYS)).toBeVisible();
  await expect(userRows(page)).toHaveCount(1);
  expect(engine.asked).toEqual([]);
  await expect(page.getByTestId("theme-saved")).toHaveCount(0);
});
