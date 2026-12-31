// History can change the last message without delivering a new reply. Check the words in the
// existing button, including the states that take its place while the bot is working.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  escapeSettings,
  expect,
  holdFromStart,
  openFixture,
  OTTO_DISK,
  release,
  settingsPage,
  settle,
} from "./fixture.ts";
import { type Fixture, TASK } from "./link-chips-helpers.ts";
import { openTeamChat, showScene } from "./open-chat-helpers.ts";
import { SCENES } from "./open-chat-scenes.ts";

test.use({
  ...contextFor({ name: "short", width: 900, height: 560 }),
  reducedMotion: "reduce",
});

const chat = (page: Page) => page.getByTestId("transcript");
const jump = (page: Page) => page.getByTestId("jump-latest");

async function readBack(page: Page) {
  await settle(page);
  await chat(page).hover();
  await page.mouse.wheel(0, -5000);
  await expect(jump(page)).toBeInViewport();
  await settle(page);
}

async function unchanged(page: Page, words = "Jump to latest", name = words) {
  await settle(page);
  await expect(jump(page)).toBeInViewport();
  await expect(jump(page)).toBeVisible();
  await expect(jump(page)).toHaveAccessibleName(name);
  await expect(jump(page)).toHaveText(words, { useInnerText: true });
}

test("#6520: a newer page on reconnect keeps Jump to latest plain", async ({ page }) => {
  await holdFromStart(page);
  await openFixture(page, `scene=synced&${OTTO_DISK}&panel=closed&long=18&search=on`);
  // The saved copy lacks the last answer. Return it with the fixture's reconnect snapshot.
  const last = await page.evaluate((key) => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
    const task = fixture.getState().transcripts[key]!;
    fixture.setState((state) => ({
      ...state,
      transcripts: {
        ...state.transcripts,
        [key]: { ...task, items: task.items.slice(0, -1) },
      },
    }));
    return task.items.at(-1)!;
  }, TASK);
  const answer = chat(page).getByText("(note-18)");
  await expect(page.locator(".app")).toHaveAttribute("data-connection", "lost");
  await expect(answer).toHaveCount(0);
  await readBack(page);
  await unchanged(page);
  const first = chat(page).getByText("(note-1)");
  await expect(first).toBeInViewport();
  await page.evaluate(
    ({ key, last }) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: Fixture & {
          holdSnapshots(): void;
          release(): void;
          releaseSnapshots(): void;
        };
      };
      fixture.holdSnapshots();
      fixture.release();
      fixture.setState((state) => {
        const task = state.transcripts[key]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...task, items: [...task.items, last] },
          },
        };
      });
      fixture.releaseSnapshots();
    },
    { key: TASK, last },
  );
  await expect(page.locator(".app")).not.toHaveAttribute("data-connection", "lost");
  await expect(answer).toHaveCount(1);
  await unchanged(page);
  await expect(first).toBeInViewport();
  await expect(answer).not.toBeInViewport();
});

test("#6520: reading the previous page with commands hidden keeps Jump to latest plain", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await holdFromStart(page);
  await openFixture(page, `scene=history-load-earlier&${OTTO_DISK}&panel=closed`);
  const question = chat(page).getByText("Which of the six are shaded?");
  await expect(question).toBeVisible();
  await readBack(page);
  await expect(page.getByTestId("earlier-loading")).toBeVisible();
  await unchanged(page);
  const before = (await question.boundingBox())!.y;
  await release(page);
  await expect(chat(page).getByText(/Please look through all the trail notes/)).toHaveCount(1);
  await expect(page.getByTestId("earlier-loading")).toHaveCount(0);
  await expect(chat(page).getByTestId("run-line")).toHaveCount(0);
  await unchanged(page);
  expect(Math.abs((await question.boundingBox())!.y - before)).toBeLessThanOrEqual(4);
});

test("#6520: opening a search result and its thread leaves Jump to latest plain", async ({
  page,
}) => {
  await openFixture(page, "scene=main&bot=pip&task=agent:pip:week&long=36&search=on&panel=closed");
  await page.keyboard.press("ControlOrMeta+K");
  const search = page.getByTestId("search-palette");
  await search.getByRole("combobox", { name: "Search" }).fill("note-10");
  const messages = search.getByTestId("search-group-messages");
  await messages.getByRole("option").filter({ hasText: "note-10" }).click();
  const found = chat(page).getByTestId("message").filter({ hasText: "(note-10)" });
  await expect(found).toHaveAttribute("data-found", "ring");
  await expect(found).toBeInViewport();
  await unchanged(page);
  await found.locator(".msg > .bubble").hover();
  const reply = found.getByRole("button", { name: "Reply in a thread" });
  await reply.click();
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread.getByTestId("thread-message").first()).toContainText("note-10");
  await expect(thread.getByTestId("thread-input")).toBeFocused();
  await expect(jump(page).filter({ hasText: "New reply" })).not.toBeVisible();
  await page.keyboard.press("Escape");
  await expect(thread).toHaveCount(0);
  await expect(reply).toBeFocused();
  await unchanged(page);
  await expect(found).toBeInViewport();
});

test("#6520: hiding commands keeps live work in Jump to latest", async ({ page }) => {
  await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed&commands=show`);
  await readBack(page);
  const reading = "Reading backup-2026-11-15.log";
  await unchanged(page, reading, `Jump to latest: ${reading}`);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  const commands = settings.getByRole("switch", { name: "Show commands" });
  await expect(commands).toHaveAttribute("aria-checked", "true");
  await commands.click();
  await expect(commands).toHaveAttribute("aria-checked", "false");
  await escapeSettings(page);
  await expect(page.getByTestId("status-phrase")).toHaveText("Reading files");
  await expect(jump(page)).toHaveAttribute("data-state", "live");
  await unchanged(page, "Reading files", "Jump to latest: Reading files");
});

for (const [scene, kind] of [
  ["run-question", "question"],
  ["run-waiting", "approval"],
] as const) {
  test(`#6520: an offscreen ${kind} keeps the Needs you button`, async ({ page }) => {
    await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`);
    const card = chat(page).getByTestId(`${kind}-card`);
    await expect(card).toBeVisible();
    await readBack(page);
    await expect(card).not.toBeInViewport();
    await expect(jump(page)).toHaveAttribute("data-state", "needs-you");
    await unchanged(page, "Needs you");
  });
}

test("#6520: a helper answering while another works leaves Jump to latest plain", async ({
  page,
}) => {
  const play = SCENES.long().wait(300).you("And how old is its roof?");
  play.asks({ otto: "When was the roof last done?", marlow: "Who can look at it?" }).ends();
  await openTeamChat(page, play.scene());
  await expect(page.getByTestId("team-band")).toContainText("Otto and Marlow are working");
  await readBack(page);
  await unchanged(page);
  const first = chat(page).getByText("Is 14 Willow Lane worth a tour?");
  await expect(first).toBeInViewport();
  const answer = "The roof was replaced in 2009.";
  await showScene(page, play.wait(30).answers("otto", answer).ends().scene());
  const otto = chat(page).getByRole("article", { name: "Otto" }).last();
  await expect(otto).toContainText(answer);
  await expect(page.getByTestId("team-band")).toContainText("Marlow is working");
  await unchanged(page);
  await expect(first).toBeInViewport();
});
