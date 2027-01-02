// A reader is already far enough back to have Jump to latest when a reply comes.
// Both snapshots go through the fixture's engine fold, including a late answer
// from another device that starts a new turn.
import { test, type Page } from "@playwright/test";
import { folded, message, request, turn } from "../apps/desktop/src/fixture/engine-task.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";
import { spokenLines, watchLiveRegions } from "./live-regions.ts";

const DRAFT = "Keep the last two copies.";
const REPLY = "The archive has 62 GB free.";
const QUESTION = "Which copies should I keep?";
const FIRST = "The oldest copy is on shelf 1.";
const REPORT = [
  FIRST,
  ...Array.from({ length: 40 }, (_, i) => `Shelf ${i + 2} holds a weekly copy.`),
].join("\n\n");

async function show(page: Page, delivered: boolean, question: boolean, after?: string) {
  const at = NOW.getTime() - 60_000;
  const messages = [
    message({ id: "list", role: "person", text: "List the copies.", createdAt: at, ordinal: 1 }),
    message({
      id: "report",
      role: "bot",
      text: REPORT,
      callsBefore: 0,
      turnId: "inventory",
      createdAt: at + 1000,
      ordinal: 2,
    }),
  ];
  const turns = [
    turn({
      id: "inventory",
      messageId: "list",
      createdAt: at,
      endedAt: at + 3000,
      status: "finished",
    }),
  ];
  const answer = "The monthly copies.";
  const older = request({
    id: "copies",
    turnId: "inventory",
    kind: "question",
    prompt: QUESTION,
    options: [],
    createdAt: at + 2000,
    ...(delivered && { status: "answered", answer: { text: answer }, answeredAt: at + 4000 }),
  });
  if (delivered) {
    messages.push(
      message({
        id: "space",
        role: "person",
        text: question ? `Answer to "${QUESTION}": ${answer}` : "How much room is left?",
        ...(question && { answers: { turnId: older.turnId, requestId: older.id } }),
        createdAt: at + 4000,
        ordinal: 3,
      }),
      message({
        id: "free",
        role: "bot",
        text: REPLY,
        callsBefore: 0,
        turnId: "check",
        createdAt: at + 5000,
        ordinal: 4,
      }),
    );
    turns.push(
      turn({
        id: "check",
        messageId: "space",
        createdAt: at + 4000,
        endedAt: at + 5000,
        status: "finished",
      }),
    );
  }
  if (after !== undefined) {
    messages.push(
      message({ id: "more", role: "person", text: "More?", createdAt: at + 6000, ordinal: 5 }),
      message({
        id: "last",
        role: "bot",
        text: after,
        callsBefore: 0,
        turnId: "again",
        createdAt: at + 7000,
        ordinal: 6,
      }),
    );
    turns.push(
      turn({
        id: "again",
        messageId: "more",
        createdAt: at + 6000,
        endedAt: at + 7000,
        status: "finished",
      }),
    );
  }
  const requests = question ? [older] : [];
  const transcript = folded(TASK, "otto", { messages, turns, requests }, NOW.getTime());
  await page.evaluate(
    ({ key, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: transcript },
      }));
    },
    { key: TASK, transcript },
  );
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`at ${size.name}`, () => {
    test.use({ ...contextFor(size), reducedMotion: "reduce" });

    test("#9609: Jump to latest goes as the end comes onto the screen with no scroll, and comes back with a reply below it", async ({
      page,
    }) => {
      await openFixture(page, `${OPEN}&panel=closed`);
      await show(page, false, false);
      const chat = page.getByTestId("transcript");
      const jump = page.getByTestId("jump-latest");
      // Stands in for an opened card: 400 px that fold away again.
      await chat.evaluate((element) => {
        const card = document.createElement("div");
        card.dataset.openCard = "";
        card.style.height = "400px";
        element.firstElementChild!.append(card);
      });
      await settle(page);
      await chat.press("Home");
      // Home scrolls over several frames, and would carry the reader past the place set below.
      await expect.poll(() => chat.evaluate((el) => el.scrollTop)).toBe(0);
      await show(page, true, false);
      await settle(page);
      const place = () =>
        chat.evaluate((el) => ({
          top: el.scrollTop,
          below: el.scrollHeight - el.scrollTop - el.clientHeight,
        }));
      // The reader is reading back, the card's height from the end.
      await chat.evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 400));
      await settle(page);
      await expect(jump).toBeVisible();
      // Put away and shown again, as under Settings, the chat's end was not seen.
      await chat.evaluate((el) => (el.style.display = "none"));
      await settle(page);
      await chat.evaluate((el) => (el.style.display = ""));
      await settle(page);
      await expect(jump).toBeVisible();

      await chat.evaluate((el) => el.querySelector("[data-open-card]")!.remove());
      await expect(jump).toHaveCount(0);
      const shown = await place();
      expect(shown.below).toBeLessThan(1);

      // The chat still isn't followed (#3402): what comes next stays below, and the way there is back.
      await show(page, true, false, REPORT);
      await expect(jump).toBeVisible();
      await settle(page);
      const then = await place();
      expect(then.top).toBe(shown.top);
      expect(then.below).toBeGreaterThan(100);
      // Nor does it go for a reader who scrolls up.
      await chat.evaluate((el) => (el.scrollTop -= 60));
      await settle(page);
      await expect(jump).toBeVisible();
    });

    for (const question of [false, true]) {
      const when = question ? "after an older question is answered" : "as it arrives";
      test(`#6520: Jump to latest shows New reply ${when}, keeps the draft and reading place, and clears on Enter`, async ({
        page,
      }) => {
        await openFixture(page, `${OPEN}&panel=closed`);
        await show(page, false, question);
        const chat = page.getByTestId("transcript");
        const draft = page.getByTestId("composer-input");
        const jump = page.getByTestId("jump-latest");
        const line = chat.getByText(FIRST, { exact: true });
        const reply = chat.getByText(REPLY, { exact: true });
        await expect(line).toBeAttached();
        await expect(line).not.toBeInViewport();
        await draft.fill(DRAFT);
        // Let a wrapped draft resize the transcript before Home measures how far to scroll.
        await settle(page);
        await chat.press("Home");
        await expect.poll(() => chat.evaluate((el) => el.scrollTop)).toBe(0);
        await expect(line).toBeInViewport();
        await expect(jump).toHaveText(question ? "Needs you" : "Jump to latest");
        await expect(reply).toHaveCount(0);
        await draft.focus();
        await settle(page);
        const top = () => line.evaluate((el) => el.getBoundingClientRect().top);
        const before = await top();
        await watchLiveRegions(page);

        await show(page, true, question);
        await expect(reply).toBeAttached();
        await expect(reply).not.toBeInViewport();
        await expect(page.getByTestId("announcer")).toHaveText(`Otto: ${REPLY}`);
        if (question) await expect(chat.getByTestId("question-quote")).toContainText(QUESTION);
        await expect(jump).toHaveAccessibleName("Jump to latest · New reply");
        await expect(jump).toContainText("New reply", { useInnerText: true });
        await expect(jump).toBeVisible();
        await expect(jump).toBeInViewport();
        await settle(page);
        expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
        await expect(draft).toBeFocused();
        await expect(draft).toHaveValue(DRAFT);
        await expect(reply).not.toBeInViewport();

        await jump.press("Enter");
        await expect(reply).toBeInViewport();
        await expect(jump).toHaveCount(0);
        await expect(draft).toHaveValue(DRAFT);
        await chat.press("Home");
        await expect(jump).toHaveText("Jump to latest");
        await expect(jump).toHaveAccessibleName("Jump to latest");
        // A fresh snapshot with the same last message must leave it read.
        await show(page, true, question);
        await settle(page);
        await expect(jump).toHaveText("Jump to latest");
        // Answering elsewhere can also warn that the draft's question changed.
        const said = await spokenLines(page);
        const warning = "The question changed. Your draft is still here.";
        expect(said.filter((words) => !question || words !== warning)).toEqual([`Otto: ${REPLY}`]);
      });
    }
  });
}
