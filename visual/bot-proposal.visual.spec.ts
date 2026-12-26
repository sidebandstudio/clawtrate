// A new bot a bot suggested in chat (#5686): its card, New bot opened from it, filled in, and the
// card once the bot is made. Put in Otto's chat by the fixture's state, and answered by the fixture
// as the engine answers a Create that names the card. Wide and at phone width, dark and light.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine, TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

type Proposed = Extract<EngineLine, { kind: "bot-proposed" }>;
type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

const MAPLE: Proposed = {
  ...{ kind: "bot-proposed", botId: "otto", proposalId: "maple", name: "Maple" },
  job: "Plans my week every Sunday evening and tells me what to move when a day is too full.",
  receipt: null,
};

/** The person's ask, the cards and the bot's words, as the whole of Otto's chat. */
async function put(page: Page, ...lines: Proposed[]) {
  await page.evaluate(
    ({ lines, now }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const chat = "agent:otto:disk-space";
      const said = (id: string, role: "user" | "assistant", text: string): TranscriptItem => ({
        ...{ id, messageId: id, role, timestamp: now - 300_000, model: null },
        blocks: [{ kind: "text", text }],
      });
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        transcripts: {
          ...state.transcripts,
          [chat]: {
            ...state.transcripts[chat]!,
            runs: [],
            items: [
              said("ask", "user", "Make me a bot that plans my week"),
              ...lines.map((engineLine): TranscriptItem => {
                const id = engineLine.proposalId;
                return {
                  ...{ id, messageId: id, role: "system", timestamp: now - 240_000, model: null },
                  ...{ blocks: [], engineLine },
                };
              }),
              said("words", "assistant", "Here is one to start from. Change what you like."),
            ],
          },
        },
      }));
    },
    { lines, now: NOW.getTime() },
  );
}

const open = (page: Page, theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`, theme);
const cardOf = (page: Page) => page.getByTestId("bot-proposal");
const newBot = (page: Page) => page.getByTestId("new-bot");
const setUp = (page: Page) => cardOf(page).getByRole("button", { name: "Set it up" });

/** From New bot's first step to the one with Create, on the first subscription that can answer. */
async function choose(page: Page) {
  await newBot(page).getByRole("button", { name: "Next" }).click();
  const choices = newBot(page).getByRole("radiogroup", { name: "Subscriptions" });
  await choices
    .locator('[role="radio"]:not([aria-disabled="true"]):not([disabled])')
    .first()
    .click();
}

async function create(page: Page) {
  await choose(page);
  await newBot(page).getByTestId("create").click();
  await expect(newBot(page)).toHaveCount(0);
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  const shot = (page: Page, name: string) =>
    picture(page, `bot-proposal-${name}-${theme}-${size.name}.png`);

  test.describe(`a suggested bot, ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#5686: Set it up opens New bot filled in, Cancel leaves the card, and the card names the bot once made", async ({
      page,
    }) => {
      await open(page, theme);
      await put(page, MAPLE);
      await expect(cardOf(page).getByRole("heading")).toHaveText("New bot: Maple");
      await expect(cardOf(page)).toContainText(MAPLE.job);
      await shot(page, "card");
      await setUp(page).click();
      const name = newBot(page).getByRole("textbox", { name: "Name" });
      const job = newBot(page).getByRole("textbox", { name: "What is it for?" });
      await expect(name).toHaveValue("Maple");
      await expect(job).toHaveValue(MAPLE.job);
      await shot(page, "new-bot");
      await name.fill("Willow");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Discard", exact: true }).click();
      await expect(newBot(page)).toHaveCount(0);
      await expect(cardOf(page).getByRole("heading")).toHaveText("New bot: Maple");
      // Opened again, it is the bot's suggestion again.
      await setUp(page).click();
      await expect(name).toHaveValue("Maple");
      await page.keyboard.press("Escape");
      await put(page, { ...MAPLE, receipt: { botId: "pip", name: "Pip" } });
      await expect(cardOf(page)).toContainText("Pip is ready");
      await expect(cardOf(page).getByRole("button")).toHaveText(["Open"]);
      await shot(page, "made");
    });
  });
}

test.describe("a suggested bot, one size", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#5686: Create from the card makes the bot with the name the person chose, and the card opens it", async ({
    page,
  }) => {
    await open(page);
    await put(page, MAPLE);
    await setUp(page).click();
    await newBot(page).getByRole("textbox", { name: "Name" }).fill("Willow");
    await create(page);
    // Back from the new bot's own chat to the one with the card.
    await page
      .getByTestId("bot")
      .and(page.getByRole("button", { name: /^Otto\b/ }))
      .click();
    await page.locator('[data-key="agent:otto:disk-space"]').click();
    await expect(cardOf(page)).toContainText("Willow is ready");
    await expect(setUp(page)).toHaveCount(0);
  });

  test("#5686: with the card used on another device since, New bot says so, keeps what is there, and the next press makes an ordinary bot", async ({
    page,
  }) => {
    await open(page);
    await put(page, MAPLE);
    await setUp(page).click();
    await newBot(page).getByRole("textbox", { name: "Name" }).fill("Willow");
    await put(page, { ...MAPLE, receipt: { botId: "pip", name: "Pip" } });
    await choose(page);
    await newBot(page).getByTestId("create").click();
    await expect(newBot(page)).toContainText("A bot was already made from that suggestion.");
    await newBot(page).getByTestId("create").click();
    await expect(newBot(page)).toHaveCount(0);
    await expect(page.getByTestId("bot").filter({ hasText: "Willow" })).toHaveCount(1);
  });

  test("#5912: a changed suggestion asks before losing the job or first request and leaves New bot alone", async ({
    page,
  }) => {
    await open(page);
    await put(page, MAPLE);
    await page.keyboard.press("ControlOrMeta+n");
    const job = newBot(page).getByRole("textbox", { name: "What is it for?" });
    await job.fill("Ordinary draft");
    await page.keyboard.press("Escape");
    await setUp(page).click();
    await job.fill("Compare fares");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(job).toHaveValue("Compare fares");
    await job.fill(MAPLE.job);
    await choose(page);
    const request = newBot(page).getByLabel("First request");
    await request.fill("Compare Tuesday's fares");
    await newBot(page).getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(request).toHaveValue("Compare Tuesday's fares");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await page.keyboard.press("ControlOrMeta+n");
    await expect(job).toHaveValue("Ordinary draft");
  });

  test("#5686: a draft of the person's own is there again after a suggestion was set aside", async ({
    page,
  }) => {
    await open(page);
    await put(page, MAPLE);
    await page.keyboard.press("ControlOrMeta+n");
    const name = newBot(page).getByRole("textbox", { name: "Name" });
    await name.fill("Fern");
    await page.keyboard.press("Escape");
    await setUp(page).click();
    await expect(name).toHaveValue("Maple");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+n");
    await expect(name).toHaveValue("Fern");
  });
});
