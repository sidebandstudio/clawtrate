// A new bot's first request between Create and ask and its engine (#6638, #6639), through the app on
// an engine of its own with scripted agents. The page's process is ended outright right after the
// bot was made, and the next start is on the storage it left: the request is in its chat once when
// the engine had it, and otherwise waits, unsent, in that bot's own message field. And what each
// frame shows meanwhile: the new bot's chat with the request in it, never an empty window or chat.
// Every name is made up.
import { expect, test, type Page } from "@playwright/test";
import type { BridgeServerMessage } from "../packages/core/src/index.ts";
import { REPLY, startAccountsEngine } from "./accounts-engine.ts";
import { choiceFromPicture } from "../packages/core/src/avatar.ts";
import { command } from "./seed.ts";

const ASKED = "Count the seed trays by the north window.";
type AccountsEngine = Awaited<ReturnType<typeof startAccountsEngine>>;
type Held = "list" | "request" | "answer" | "create" | "made" | null;

/** The page's line to its host, holding one thing back once Create and ask was pressed. */
async function line(page: Page, holds: Held) {
  const at = {
    pictures: [] as (string | null)[],
    asks: 0,
    made: false,
    pressed: false,
    list: () => {},
    chat: () => {},
  };
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const [creates, asks] = [new Set<string>(), new Set<string>()];
    let holding: "all" | "chats" | null = holds === "list" ? "all" : null;
    let waiting: BridgeServerMessage[] = [];
    const pass = (message: BridgeServerMessage) => {
      if (holding === "all") return void waiting.push(message);
      if (holding === "chats" && message.type === "patch" && message.patch.transcripts) {
        const { transcripts, ...patch } = message.patch;
        waiting.push({ type: "patch", patch: { transcripts } });
        message = { type: "patch", patch };
      }
      ws.send(JSON.stringify(message));
    };
    const passing = (next: typeof holding) => () => {
      holding = next;
      const were = waiting;
      waiting = [];
      were.forEach(pass);
    };
    at.list = passing("chats");
    at.chat = passing(null);
    ws.onMessage((message) => {
      const { id, command: sent } = JSON.parse(String(message));
      if (sent?.type === "createBot") {
        creates.add(id);
        at.pictures.push(sent.avatar);
        at.pressed = true;
        if (holds === "create") return;
      }
      if (sent?.type === "sendSetupMessage") {
        asks.add(id);
        at.asks += 1;
        if (holds === "request") return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const said = JSON.parse(String(message)) as BridgeServerMessage;
      if (said.type !== "result") return at.pressed ? pass(said) : ws.send(message);
      if (creates.has(said.id)) {
        at.made = true;
        if (holds === "made") return;
      }
      if (holds === "answer" && asks.has(said.id)) return;
      ws.send(message);
    });
  });
  return at;
}

/** First setup, filled in for Wrenna, which is to ask first. */
async function filled(page: Page) {
  const firstRun = page.getByTestId("first-run");
  await expect(firstRun.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
  await firstRun.getByRole("button", { name: "Set up your first bot" }).click();
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Wrenna");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the trays in order.");
  const claude = dialog.locator('[data-value="claude:claude"]');
  await claude.click();
  await expect(claude).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("radio", { name: /^Ask me first/ }).click();
  await dialog.getByRole("textbox", { name: "First request" }).fill(ASKED);
  return dialog;
}

const field = (page: Page) => page.getByTestId("composer-input");
const own = (page: Page) => page.getByTestId("transcript").locator('.msg[data-role="user"]');

/** Ends the page's process, with nothing it could still do, and starts the app again. */
async function killed(page: Page, url: string): Promise<Page> {
  const context = page.context();
  const dead = page.waitForEvent("crash");
  const session = await context.newCDPSession(page);
  void session.send("Page.crash").catch(() => {});
  await dead;
  const next = await context.newPage();
  await next.goto(url);
  return next;
}

const messages = (engine: AccountsEngine) =>
  engine.record("SELECT text FROM messages WHERE role = 'person'").map(({ text }) => text);

for (const [holds, when, press] of [
  ["list", "before the bot is listed", "create"],
  ["request", "before its request reaches the engine", "create"],
  ["made", "before the window hears that the bot was made", "create"],
  ["list", "after Create alone, which sends nothing,", "create-only"],
] as const)
  test(`#6638: the app ending ${when} leaves the first request unsent in that bot's message field, and it goes once from there`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const at = await line(page, holds);
      const url = await engine.openAsOwner(page);
      await (await filled(page)).getByTestId(press).click();
      await expect.poll(() => at.made).toBe(true);
      if (holds === "request") await expect.poll(() => at.asks).toBe(1);
      const next = await killed(page, url);
      await expect(next.locator(".title-pill-name")).toHaveText("Wrenna");
      await expect(field(next)).toHaveValue(ASKED);
      await expect(next.getByText("This message wasn't sent.")).toBeVisible();
      await expect(own(next)).toHaveCount(0);
      expect(engine.turns).toEqual([]);
      const [bot] = engine.owner.state.bots;
      expect(bot).toMatchObject({ name: "Wrenna", permissions: "ask" });
      // Sent by the person, it goes once.
      await field(next).press("Enter");
      await expect(own(next)).toHaveText([ASKED]);
      await expect(next.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
      await next.reload();
      await expect(own(next)).toHaveText([ASKED]);
      await expect(field(next)).toHaveValue("");
      await engine.close();
      expect(messages(engine)).toEqual([ASKED]);
      expect(engine.record("SELECT name FROM bots")).toEqual([{ name: "Wrenna" }]);
    } finally {
      await engine.remove();
    }
  });

test("#6638: a first request the engine took as the app ended is in the chat once, and its message field is empty", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    await line(page, "answer");
    const url = await engine.openAsOwner(page);
    await (await filled(page)).getByTestId("create").click();
    await expect.poll(() => engine.turns.length).toBe(1);
    const next = await killed(page, url);
    await expect(own(next)).toHaveText([ASKED]);
    await expect
      .poll(() => next.evaluate(() => Object.keys(localStorage).join("\n")))
      .not.toContain("draft-sending");
    await expect(field(next)).toHaveValue("");
    await engine.close();
    expect(messages(engine)).toEqual([ASKED]);
  } finally {
    await engine.remove();
  }
});

test("#6638: a bot of the same name made elsewhere never gets the request, and New bot has it again", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const at = await line(page, "create");
    const url = await engine.openAsOwner(page);
    await (await filled(page)).getByTestId("create").click();
    await expect.poll(() => at.pressed).toBe(true);
    await command(url, ({ connection }) => ({
      ...{ type: "createBot", name: "Wrenna", avatar: null, account: null, provider: "codex" },
      ...{ model: "default", effort: null, job: "Someone else's." },
      stamp: { gatewayId: connection.gatewayId, target: connection.target },
    }));
    const next = await killed(page, url);
    await expect(next.locator(".title-pill-name")).toHaveText("Wrenna");
    await expect
      .poll(() => next.evaluate(() => Object.values(localStorage).join("\n")))
      .not.toContain('"create"');
    await expect(field(next)).toHaveValue("");
    await next.keyboard.press("ControlOrMeta+n");
    const dialog = next.getByTestId("new-bot");
    const name = dialog.getByRole("textbox", { name: "Name" });
    await expect(name).toHaveValue("Wrenna");
    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(dialog.getByText("Another bot is already called Wrenna.")).toBeVisible();
    await expect(name).toBeFocused();
    await name.fill("Wrenna two");
    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(dialog.getByRole("textbox", { name: "First request" })).toHaveValue(ASKED);
    // As pressed: on its plan, not the engine's usual one, and asking first.
    await expect(dialog.locator('[data-value="claude:claude"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(dialog.getByRole("radio", { name: /^Ask me first/ })).toBeChecked();
    await engine.close();
    expect(messages(engine)).toEqual([]);
    expect(engine.record("SELECT agent FROM bots")).toEqual([{ agent: "codex" }]);
  } finally {
    await engine.remove();
  }
});

type Frame = { over: boolean; main: string; rail: string; own: string[] };
/** Follows what each frame of the page shows, from its first one on. */
const follow = (page: Page) =>
  page.addInitScript(() => {
    const frames: Frame[] = [];
    Object.assign(window, { frames });
    const words = (of: string) =>
      (document.querySelector<HTMLElement>(of)?.innerText ?? "").replace(/\s+/g, " ").trim();
    const look = () => {
      requestAnimationFrame(look);
      if (document.body === null) return;
      const frame = {
        over: document.querySelector("dialog:modal") !== null,
        main: words(".main-pane"),
        rail: words('[data-testid="bot-list"]'),
        own: [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="transcript"] .msg[data-role="user"]',
          ),
        ].map((each) => each.innerText.trim()),
      };
      if (JSON.stringify(frame) !== JSON.stringify(frames.at(-1))) frames.push(frame);
    };
    requestAnimationFrame(look);
  });
const frames = (page: Page) =>
  page.evaluate(() => (window as unknown as { frames: Frame[] }).frames);
const EMPTY = /No bots|Set up your first bot|Send a message to start|Nothing here yet|Pick a task/;

test("#6639: a fresh start shows the welcome with no empty window before it", async ({ page }) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    await follow(page);
    await engine.openAsOwner(page);
    await expect(page.getByTestId("first-run")).toBeVisible();
    const seen = await frames(page);
    expect(seen.some(({ over }) => over)).toBe(true);
    expect(seen.filter(({ over, main, rail }) => !over && EMPTY.test(main + rail))).toEqual([]);
  } finally {
    await engine.remove();
  }
});

/** New bot, beside a bot there already, filled in for Wrenna up to its Create and ask. */
async function filledBeside(page: Page, url: string) {
  await command(url, ({ connection }) => ({
    ...{ type: "createBot", name: "Ostrel", avatar: null, account: null, provider: "codex" },
    ...{ model: "default", effort: null, job: "Keeps the other notes." },
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  await expect(field(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Wrenna");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the trays in order.");
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.locator('[data-value="claude:claude"]').click();
  await dialog.getByRole("textbox", { name: "First request" }).fill(ASKED);
  return dialog;
}

for (const fails of [false, true])
  test(`#7992: first setup creates a saved bot with ${fails ? "the default picture after drawing fails" : "its chosen picture"} and sends its request once`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const at = await line(page, null);
      const url = await engine.openAsOwner(page);
      const dialog = await filledBeside(page, url);
      await dialog.getByRole("button", { name: "Back to the picture" }).click();
      await dialog.getByRole("radio", { name: "Lanterns" }).click();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      const botId = engine.owner.state.bots[0]!.id;
      const reviewed = await command<{ confirm: { text: string } }>(url, () => ({
        type: "readBotDelete",
        botId,
      }));
      await command(url, ({ connection }) => ({
        type: "deleteBot",
        botId,
        deleteFiles: false,
        reviewed,
        typed: reviewed.confirm.text,
        stamp: { gatewayId: connection.gatewayId, target: connection.target },
      }));
      await page.goto(url);
      await page
        .getByTestId("first-run")
        .getByRole("button", { name: "Set up your first bot" })
        .click();
      const preview = dialog.getByRole("img", { name: "Wrenna's picture" });
      await expect(preview.locator("svg")).toHaveAttribute("data-family", "lantern");
      if (fails) {
        await page.evaluate(() => {
          HTMLImageElement.prototype.decode = () => Promise.reject(new Error("Cannot draw"));
        });
        await dialog.getByTestId("create").click();
        const fallback = dialog.getByRole("button", { name: "Use the default picture" });
        await expect(fallback).toBeFocused();
        await fallback.click();
        await expect(preview).toHaveCount(0);
        expect(engine.owner.state.bots).toHaveLength(0);
      }
      await expect(dialog.getByRole("textbox", { name: "First request" })).toHaveValue(ASKED);
      await dialog.getByTestId("create").click();
      await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
      await expect(own(page)).toHaveText([ASKED]);
      const [made] = engine.owner.state.bots;
      expect(made?.name).toBe("Wrenna");
      expect(at.pictures).toHaveLength(1);
      if (fails) expect(at.pictures[0]).toBeNull();
      else expect(choiceFromPicture(at.pictures[0]!)).toMatchObject({ family: "lantern" });
    } finally {
      await engine.remove();
    }
  });

for (const first of [true, false])
  test(`#6639: from Create and ask ${first ? "in first setup" : "beside another bot"} to the answer every frame shows the new bot's chat with the request in it once`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const at = await line(page, "list");
      await follow(page);
      const url = await engine.openAsOwner(page);
      const dialog = await (first ? filled(page) : filledBeside(page, url));
      const before = (await frames(page)).length;
      await dialog.getByTestId("create").click();
      await expect(dialog).toHaveCount(0);
      // No list, then no chat: the request is there as one that is being sent.
      const going = page.getByTestId("outgoing");
      await expect(going).toHaveAttribute("data-status", "sending");
      await expect(page.locator(".title-pill-name")).toHaveText("Wrenna");
      expect(engine.turns).toEqual([]);
      at.list();
      await expect(
        page.getByTestId("bot-list").getByRole("button", { name: /^Wrenna(,|$)/ }),
      ).toHaveAttribute("aria-current", "true");
      await page.evaluate(() => new Promise((next) => requestAnimationFrame(next)));
      await expect(going).toHaveAttribute("data-status", "sending");
      at.chat();
      await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
      const seen = (await frames(page)).slice(before).filter(({ over }) => !over);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter(({ main, rail }) => EMPTY.test(main + rail))).toEqual([]);
      expect(seen.filter((frame) => frame.own.length !== 1 || frame.own[0] !== ASKED)).toEqual([]);
      expect(at.asks).toBe(1);
    } finally {
      await engine.remove();
    }
  });
