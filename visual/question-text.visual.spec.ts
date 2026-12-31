// A bot's question holds whatever the bot wrote: an address of 640 characters, a word as long, a
// link. Nothing leaves its card, its last words can be read, and pressing its link opens the link
// and chooses nothing. An approval's text breaks the same way and stays plain.
import { test, type Locator, type Page } from "@playwright/test";
import type { ApprovalCard, QuestionCard } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const KEY = "agent:otto:transcode-cache";
const LONG = "seedlings".repeat(80).slice(0, 640);
const ADDRESS = `https://plants.example.com/${LONG}`.slice(0, 640);
const LAST = "before the frost on Friday?";
const LINKED = `I read [the planting guide](${ADDRESS}), and it says to **wait**. Should I move the pots inside ${LAST}`;
const BARE = `The guide is at ${ADDRESS} and it says to wait. Should I move the pots inside ${LAST}`;

const sizes = [
  ...SIZES.filter(({ name }) => name === "1440" || name === "phone"),
  // A window at twice the text size.
  { name: "200%", width: 720, height: 450 },
];

type Host = { clawtrateFixture: Fixture };

/** The open question's own card, its question `at` in place of the fixture's. */
const ask = (page: Page, question: string, at = 0, label?: string) =>
  page.evaluate(
    ({ key, question, at, label }) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const questions = chat.questions.map((card: QuestionCard) => ({
          ...card,
          questions: card.questions.map((item, index) =>
            index === at
              ? {
                  ...item,
                  question,
                  options: item.options.map((option, n) =>
                    label !== undefined && n === 0
                      ? { ...option, label, description: label }
                      : option,
                  ),
                }
              : item,
          ),
        }));
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, questions } } };
      }),
    { key: KEY, question, at, label },
  );

/** Everything drawn in the card, words included, that ends outside it. */
const outside = (card: Locator) =>
  card.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    const found: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const box of range.getClientRects())
        if (box.width > 0 && (box.left < left - 1 || box.right > right + 1))
          found.push(`${node.textContent!.slice(0, 40)}: ${box.left} to ${box.right}`);
    }
    if (element.scrollWidth > element.clientWidth)
      found.push(`the card: ${element.scrollWidth} in ${element.clientWidth}`);
    return found;
  });

/** Scrolls to the question's last words, and says whether they are what is drawn there. */
const lastWordsSeen = (title: Locator) =>
  title.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let last = walker.nextNode()!;
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (node.textContent!.trim() !== "") last = node;
    last.parentElement!.scrollIntoView({ block: "end" });
    const range = document.createRange();
    range.setStart(last, last.textContent!.trimEnd().length - 1);
    range.setEnd(last, last.textContent!.trimEnd().length);
    const box = range.getBoundingClientRect();
    const drawn = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return drawn !== null && element.contains(drawn);
  });

/** What `press` opens outside the app. */
async function opened(page: Page, press: () => Promise<void>): Promise<string> {
  await page
    .context()
    .route("https://plants.example.com/**", (route) => route.fulfill({ body: "The guide" }));
  const [popup] = await Promise.all([page.context().waitForEvent("page"), press()]);
  await popup.waitForURL("https://plants.example.com/**");
  const address = popup.url();
  await popup.close();
  return address;
}

const answersSent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Host).clawtrateFixture.sent.filter(
      ({ type }) => type === "answerQuestion" || type === "dismissQuestion",
    ),
  );

const card = (page: Page) => page.getByTestId("question-card");
const guide = (page: Page) => card(page).getByRole("link", { name: "the planting guide" });

for (const size of sizes) {
  test.describe(`a question's text at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const [name, question] of [
      ["a link to an address of 640 characters", LINKED],
      ["a bare address of 640 characters", BARE],
      ["a word of 640 characters", `${LONG} ${LAST}`],
    ] as const)
      test(`#4731: ${name} stays inside its card, and the last words can be read`, async ({
        page,
      }) => {
        await openFixture(page, "scene=question-single");
        await ask(page, question);
        await settle(page);
        expect(await outside(card(page))).toEqual([]);
        const title = card(page).locator(".request-title");
        await expect(title).toContainText(LAST);
        expect(await lastWordsSeen(title)).toBe(true);
        const first = card(page).getByRole("group").getByRole("button").first();
        await first.scrollIntoViewIfNeeded();
        await expect(first).toBeInViewport({ ratio: 1 });
      });

    test("#4731: a choice of 640 characters, and its second line, stay inside the card", async ({
      page,
    }) => {
      await openFixture(page, "scene=question-single");
      await ask(page, `Which one ${LAST}`, 0, LONG);
      await settle(page);
      expect(await outside(card(page))).toEqual([]);
      await card(page).getByRole("group").getByRole("button").first().click();
      await expect(card(page)).toHaveAttribute("data-state", "answered");
      expect(await outside(card(page))).toEqual([]);
    });

    test("#4731: with several questions, each stays inside the card and its link chooses nothing", async ({
      page,
    }) => {
      await openFixture(page, "scene=question-three");
      await ask(page, LINKED, 1);
      await settle(page);
      expect(await outside(card(page))).toEqual([]);
      const title = card(page).locator(".question-title").nth(1);
      expect(await lastWordsSeen(title)).toBe(true);
      expect(await opened(page, () => guide(page).click())).toBe(ADDRESS);
      await expect(card(page).locator('[aria-checked="true"]')).toHaveCount(0);
      expect(await answersSent(page)).toEqual([]);
    });

    test("#4731: an approval with a name of 640 characters breaks it and stays plain", async ({
      page,
    }) => {
      await openFixture(page, "scene=approval-action");
      const name = `**${LONG}** [the guide](https:example.com).md`;
      await page.evaluate(
        ({ key, name }) =>
          (window as unknown as Host).clawtrateFixture.setState((state) => {
            const chat = state.transcripts[key]!;
            const approvals = chat.approvals.map((each: ApprovalCard) => ({
              ...each,
              action: { kind: "file_change" as const, paths: [name] },
            }));
            const transcripts = { ...state.transcripts, [key]: { ...chat, approvals } };
            return { ...state, transcripts };
          }),
        { key: KEY, name },
      );
      const approval = page.getByTestId("approval-card");
      const title = approval.locator(".request-title");
      await expect(title).toContainText(name);
      await settle(page);
      expect(await outside(approval)).toEqual([]);
      await expect(title.locator("a, strong")).toHaveCount(0);
    });
  });
}

test.describe("a link in a question", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#4731: a press or Enter opens it and chooses nothing; then a letter still chooses, sent as the choice it was", async ({
    page,
  }) => {
    await openFixture(page, "scene=question-single");
    await ask(page, LINKED);
    expect(await opened(page, () => guide(page).click())).toBe(ADDRESS);
    expect(await opened(page, () => guide(page).press("Enter"))).toBe(ADDRESS);
    await expect(card(page)).toHaveAttribute("data-state", "pending");
    await expect(card(page).locator('[aria-pressed="true"]')).toHaveCount(0);
    expect(await answersSent(page)).toEqual([]);
    // The reading order: the link, the card's ×, then the choices' one stop.
    await guide(page).focus();
    await page.keyboard.press("Tab");
    await expect(card(page).getByRole("button", { name: "Dismiss Otto's question" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(card(page).getByRole("group").getByRole("button").first()).toBeFocused();
    await page.keyboard.press("b");
    await expect(card(page)).toHaveAttribute("data-state", "answered");
    expect(await answersSent(page)).toMatchObject([{ answers: { keep_cache: [{ option: 1 }] } }]);
    await expect(card(page)).toHaveAccessibleName(
      `Question, answered: I read the planting guide, and it says to wait. Should I move the pots inside ${LAST}`,
    );
  });

  test("#4731: ⌘Enter on it opens it and sends nothing, with an answer ready to send", async ({
    page,
  }) => {
    await openFixture(page, "scene=question-single");
    await ask(page, LINKED);
    const own = card(page).getByRole("textbox");
    await own.fill("Only the small ones");
    expect(await opened(page, () => guide(page).press("ControlOrMeta+Enter"))).toBe(ADDRESS);
    expect(await answersSent(page)).toEqual([]);
    await expect(card(page)).toHaveAttribute("data-state", "pending");
    await own.press("ControlOrMeta+Enter");
    await expect(card(page)).toHaveAttribute("data-state", "answered");
    expect(await answersSent(page)).toHaveLength(1);
  });
});

for (const [name, theme] of [
  ["1440", "dark"],
  ["phone", "light"],
] as const)
  test.describe(`a long question's look at ${name}`, () => {
    test.use(
      contextFor(
        SIZES.find((size) => size.name === name)!,
        theme,
      ),
    );

    test(`#4731: a long question with a link reads as text, ${theme}`, async ({ page }) => {
      await openFixture(page, "scene=question-single", theme);
      await ask(page, LINKED);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`question-text-${theme}-${name}.png`);
    });
  });
