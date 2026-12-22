// A message opened from search stays where it was put while what is above it loads (#4266): a code
// preview and a picture near it are held until after the landing, then let through. What the reader
// does next in the chat, and what else arrives there, either leaves it in place or gives the place
// up. A chat at its end leaves the view to Find in the same way. Measured, with no pictures. The
// files are the read scene's (apps/desktop/src/fixture/bot-files.ts); the messages round them are
// added here, all made up.
import type { ClawtrateState, TranscriptItem } from "../packages/core/src/index.ts";
import { newRun } from "../packages/core/src/runs.ts";
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  hold,
  NOW,
  openFixture,
  OTTO_DISK,
  release,
  settle,
  SIZES,
} from "./fixture.ts";

const TERM = "lantern";
const FOUND = "Leave the lantern by the ridge gate.";
const NEWER = "The lantern is by the ridge gate now.";
/** Said just above the picture. */
const ABOVE = "Two things from the ridge.";
/** An update of the bot's, folded away with the ones after it, and the answer under the fold. */
const MATCH = "The compass is in the shed.";
const ANSWER = "That is all of it.";
/** Far down the same fold when it is a tall one. */
const DEEPER = "The kettle is behind the paint.";
const OTTO = "agent:otto:disk-space";

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };
/** A row put at the end of the chat: one of the scene's files, or what the person or the bot says. */
type Row = { file: "script" | "picture" } | { person: string } | { bot: string };

const SCRIPT: Row = { file: "script" };
const PICTURE: Row = { file: "picture" };
const person = (words: string): Row => ({ person: words });
/** More than a screen of messages. */
const MARKERS = Array.from({ length: 24 }, (_, n) => person(`Marker ${n + 1} is painted.`));
/** The script, a line, then the picture. */
const FILES = [SCRIPT, person(ABOVE), PICTURE];

const transcript = (page: Page) => page.getByTestId("transcript");
const palette = (page: Page) => page.getByTestId("search-palette");
const finder = (page: Page) => page.getByTestId("find-bar");
const found = (page: Page) => page.locator(".transcript .msg-unit[data-found]");
const loading = (page: Page) =>
  page.locator(
    '.transcript :is([data-testid="handed-code"][aria-busy="true"], [data-testid="picture"][data-state="loading"])',
  );

/**
 * Pip's chat, with Otto's ending in `rows`, its files still to be read. What the bot says in them is
 * one run's, ended unless it is `going`.
 */
async function open(page: Page, rows: Row[], chat = "bot=pip&task=agent:pip:week", going = false) {
  await openFixture(page, `scene=artifact-read&${chat}&search=on&panel=closed`);
  const at = NOW.getTime() - 60_000;
  const run = newRun(
    "ridge",
    going
      ? { bound: true, state: "running", origin: "gateway" }
      : { bound: true, state: "completed", origin: "gateway", textComplete: true, endedAt: at },
    at,
  );
  await page.evaluate(
    ({ key, rows, run }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const at = chat.items.findIndex((item) =>
          item.files?.some(({ name }) => name === "trail_stats.py"),
        );
        const script = chat.items[at]!;
        const picture = chat.items.findLast((item) => item.pictures?.length)!;
        // The scene's files are drawn only where a row here says.
        const before = chat.items
          .map((item, n) => (n < at ? item : { ...item, files: [], pictures: [] }))
          .filter((item, n) => n < at || item.blocks.length > 0);
        const added = rows.map((row, n): TranscriptItem => {
          const id = `row-${n}`;
          const base = { id, timestamp: script.timestamp, model: null, messageId: `m-${id}` };
          if ("file" in row)
            return {
              ...base,
              role: "assistant",
              blocks: [],
              ...(row.file === "script"
                ? { files: script.files!.filter(({ name }) => name === "trail_stats.py") }
                : { pictures: picture.pictures! }),
            };
          if ("person" in row)
            return { ...base, role: "user", blocks: [{ kind: "text", text: row.person }] };
          return {
            ...base,
            role: "assistant",
            runId: run.id,
            blocks: [{ kind: "text", text: row.bot, messageId: base.messageId }],
          };
        });
        const asked = rows.findIndex((row) => "bot" in row) - 1;
        const runs =
          asked < 0
            ? chat.runs
            : [...chat.runs, { ...run, anchorItemId: `row-${asked}`, anchorKeyed: true as const }];
        const items = [...before, ...added];
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items, runs } } };
      });
    },
    { key: OTTO, rows, run },
  );
}

/** Lands on the message from search, with the fixture's answers held from the press on. */
async function land(page: Page) {
  await page.keyboard.press("ControlOrMeta+K");
  await palette(page).getByRole("combobox", { name: "Search" }).fill(TERM);
  const row = palette(page)
    .getByTestId("search-group-messages")
    .getByRole("option")
    .filter({ hasText: FOUND });
  await expect(row).toHaveCount(1);
  await hold(page);
  await row.click();
  await expect(palette(page)).toHaveCount(0);
  await expect(found(page)).toContainText(FOUND);
  await expect(found(page).getByText(FOUND)).toBeInViewport({ ratio: 1 });
  await settle(page);
}

/** This many files are in view, still loading. */
async function stillLoading(page: Page, count: number) {
  await expect(loading(page)).toHaveCount(count);
  for (const each of await loading(page).all()) await expect(each).toBeInViewport();
}

const top = (page: Page, text: string) =>
  transcript(page)
    .locator(".msg-unit")
    .getByText(text)
    .evaluate((words) => words.getBoundingClientRect().top);

const view = (page: Page) => transcript(page).evaluate((element) => element.scrollTop);
const fromEnd = (page: Page) =>
  transcript(page).evaluate(
    (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
  );

/** How far down the chat's content the words are, wherever the view is. */
const depth = async (page: Page, text: string) => (await top(page, text)) + (await view(page));

/** Lets the files through: read, drawn, and at least `by` taller above `text` than while loading. */
async function load(page: Page, by: number, text = FOUND) {
  const before = await depth(page, text);
  await release(page);
  await expect(loading(page)).toHaveCount(0);
  // A picture takes its height once it is decoded.
  await expect
    .poll(() =>
      transcript(page)
        .locator('[data-testid="picture"] img')
        .evaluateAll((all: HTMLImageElement[]) =>
          all.every((img) => img.complete && img.naturalWidth > 0),
        ),
    )
    .toBe(true);
  await expect.poll(async () => (await depth(page, text)) - before).toBeGreaterThan(by);
  await settle(page);
}

/** The words are where they were, to the pixel. */
async function stays(page: Page, text: string, at: number) {
  expect(Math.abs((await top(page, text)) - at)).toBeLessThanOrEqual(1);
}

const patch = (page: Page, change: { say: string } | { ask: string } | { grow: string }) =>
  page.evaluate(
    ({ key, change }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const last = chat.items.at(-1)!;
        const text = (words: string, messageId: string) => [
          { kind: "text" as const, text: words, messageId },
        ];
        const next =
          "say" in change
            ? {
                items: [
                  ...chat.items,
                  {
                    id: "said",
                    role: "assistant" as const,
                    timestamp: last.timestamp,
                    model: null,
                    messageId: "m-said",
                    blocks: text(change.say, "m-said"),
                  },
                ],
              }
            : "grow" in change
              ? {
                  items: chat.items.map((item) =>
                    item.blocks.some(
                      (block) => block.kind === "text" && block.text.includes(change.grow),
                    )
                      ? {
                          ...item,
                          blocks: text(
                            Array.from({ length: 12 }, () => change.grow).join("\n\n"),
                            item.messageId!,
                          ),
                        }
                      : item,
                  ),
                }
              : {
                  questions: [
                    {
                      id: "question-gate",
                      runId: "run-gate",
                      status: "pending" as const,
                      questions: [
                        {
                          id: "which",
                          header: "Which",
                          question: change.ask,
                          options: [{ index: 0, label: "North", description: null, value: null }],
                          optionsOmitted: 0,
                          multiSelect: false,
                          allowsOther: true,
                        },
                      ],
                      createdAt: last.timestamp ?? 0,
                      expiresAt: null,
                      answers: null,
                      submitting: false,
                      error: null,
                      raw: null,
                      ordinary: true,
                      sent: null,
                      settledBy: [],
                    },
                  ],
                };
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, ...next } } };
      });
    },
    { key: OTTO, change },
  );

/** The going run ends with this answer. */
const endRun = (page: Page, answer: string) =>
  page.evaluate(
    ({ key, answer }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const { timestamp } = chat.items.at(-1)!;
        const said: TranscriptItem = {
          id: "ended",
          role: "assistant",
          timestamp,
          model: null,
          messageId: "m-ended",
          runId: "ridge",
          blocks: [{ kind: "text", text: answer, messageId: "m-ended" }],
        };
        const runs = chat.runs.map((run) =>
          run.id === "ridge"
            ? { ...run, state: "completed" as const, textComplete: true, endedAt: timestamp }
            : run,
        );
        const items = [...chat.items, said];
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items, runs } } };
      });
    },
    { key: OTTO, answer },
  );

/** Opens Find in the chat and puts the words in at once. */
async function openFind(page: Page, words: string) {
  await page.keyboard.press("ControlOrMeta+F");
  await finder(page).getByRole("textbox", { name: "Find in conversation" }).fill(words);
}

/** The answer just above the message landed on grows. */
async function growAbove(page: Page) {
  const before = await depth(page, FOUND);
  await patch(page, { grow: ANSWER });
  await expect.poll(async () => (await depth(page, FOUND)) - before).toBeGreaterThan(200);
  await settle(page);
}

/** Otto's chat at its end, a closed fold in view there that opens to more than two views. */
async function atEndWithFold(page: Page) {
  const wiped = "The tins on it are wiped and put back. ".repeat(8).trim();
  const shelves = Array.from({ length: 22 }, (_, n) => ({ bot: `Shelf ${n + 1}. ${wiped}` }));
  await open(
    page,
    [
      ...MARKERS.slice(0, 12),
      person("What did you find?"),
      { bot: MATCH },
      ...shelves.slice(0, 8),
      { bot: DEEPER },
      ...shelves.slice(8),
      { bot: ANSWER },
      ...MARKERS.slice(12, 15),
    ],
    OTTO_DISK,
  );
  await expect.poll(() => fromEnd(page)).toBeLessThan(1);
  await settle(page);
  const fold = page.getByTestId("reply-updates");
  await expect(fold).not.toHaveAttribute("open");
  await expect(fold.locator("summary")).toBeInViewport({ ratio: 1 });
}

/** Finds the words, which opens the fold round them. */
async function findInFold(page: Page, words: string) {
  await openFind(page, words);
  await expect(finder(page).getByRole("status")).toHaveText("1 of 1");
  await expect(page.getByTestId("reply-updates")).toHaveAttribute("open", "");
  await settle(page);
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("#4266: a message landed on stays where it was put while a preview and a picture above it load", async ({
      page,
    }) => {
      await open(page, [...FILES, person(FOUND), ...MARKERS]);
      await land(page);
      await stillLoading(page, 2);
      const at = await top(page, FOUND);
      await load(page, 200);
      await stays(page, FOUND, at);
      await expect(found(page)).toBeInViewport({ ratio: 1 });
    });

    test("#4266: a message landed on stays put with a picture loading above it and a preview below", async ({
      page,
    }) => {
      await open(page, [person(ABOVE), PICTURE, person(FOUND), SCRIPT, ...MARKERS]);
      await land(page);
      await stillLoading(page, 2);
      const at = await top(page, FOUND);
      await load(page, 100);
      await stays(page, FOUND, at);
    });

    test("#4266: a message too tall to centre stays where it was put while a picture above it loads", async ({
      page,
    }) => {
      const tall = Array.from({ length: 40 }, (_, n) => `Step ${n + 1} of the way there.`);
      await open(page, [person(ABOVE), PICTURE, person([FOUND, ...tall].join("\n\n")), ...MARKERS]);
      await land(page);
      await expect(loading(page)).toHaveCount(1);
      const at = await top(page, FOUND);
      await load(page, 100);
      await stays(page, FOUND, at);
    });

    test("#4266: a message landed on in a fold that opens for it stays put while a picture above it loads", async ({
      page,
    }) => {
      await open(page, [
        person(ABOVE),
        PICTURE,
        person("Where should it go?"),
        { bot: FOUND },
        { bot: "I’ll check the other gate too." },
        { bot: "The ridge gate is the better one." },
        ...MARKERS,
      ]);
      await land(page);
      await expect(page.getByTestId("reply-updates")).toHaveAttribute("open", "");
      await stillLoading(page, 1);
      const at = await top(page, FOUND);
      await load(page, 100);
      await stays(page, FOUND, at);
    });

    test("#4266: a press on the message landed on, a change of width and a question arriving leave it in place", async ({
      page,
    }) => {
      await open(page, [...FILES, person(FOUND), ...MARKERS]);
      await land(page);
      await stillLoading(page, 2);
      const at = await top(page, FOUND);
      await found(page).getByText(FOUND).click();
      if (size.phone) await page.setViewportSize({ width: size.width - 40, height: size.height });
      else await page.getByRole("button", { name: "Show work panel" }).click();
      await settle(page);
      await stays(page, FOUND, at);
      await patch(page, { ask: "Which gate?" });
      await expect(page.getByTestId("jump-latest")).toHaveText("Needs you");
      await settle(page);
      await stays(page, FOUND, at);
      await load(page, 200);
      await stays(page, FOUND, at);
    });

    test("#4266: Show it moves the hold to the newer message", async ({ page }) => {
      await open(page, [person(FOUND), ...FILES, person(NEWER), ...MARKERS]);
      await land(page);
      await page.getByRole("button", { name: "Show it", exact: true }).click();
      await expect(found(page)).toContainText(NEWER);
      await settle(page);
      await stillLoading(page, 2);
      const at = await top(page, NEWER);
      await load(page, 200, NEWER);
      await stays(page, NEWER, at);
    });

    test("#4266: once the reader scrolls, the message landed on no longer holds the view", async ({
      page,
    }) => {
      await open(page, [person(ABOVE), PICTURE, person(FOUND), ...MARKERS]);
      await land(page);
      const at = await top(page, FOUND);
      await transcript(page).hover();
      await page.mouse.wheel(0, -40);
      await expect.poll(() => top(page, FOUND)).toBeCloseTo(at + 40, 0);
      await settle(page);
      await stillLoading(page, 1);
      const [above, scrolled] = [await top(page, ABOVE), await view(page)];
      await load(page, 100);
      // The picture is below the reading line, which holds the place again: the view isn't moved.
      await stays(page, ABOVE, above);
      expect(Math.abs((await view(page)) - scrolled)).toBeLessThanOrEqual(1);
    });

    test("#4266: a press above the message landed on gives the place back to the reading line", async ({
      page,
    }) => {
      await open(page, [person(ABOVE), PICTURE, person(FOUND), ...MARKERS]);
      await land(page);
      await stillLoading(page, 1);
      await page.getByText("Loading the picture…").click();
      const above = await top(page, ABOVE);
      await load(page, 100);
      await stays(page, ABOVE, above);
    });

    test("#4266: the way back in the same chat gives up the message landed on", async ({
      page,
    }) => {
      await open(page, [person(ABOVE), person(FOUND), ...MARKERS], OTTO_DISK);
      await transcript(page).evaluate((element) => element.scrollTo({ top: 0 }));
      await settle(page);
      await land(page);
      await page.getByTestId("way-back").click();
      await settle(page);
      const [back, before] = [await view(page), await depth(page, FOUND)];
      // What is above the message landed on grows, far below the place gone back to.
      await patch(page, { grow: ABOVE });
      await expect.poll(async () => (await depth(page, FOUND)) - before).toBeGreaterThan(200);
      await settle(page);
      expect(Math.abs((await view(page)) - back)).toBeLessThanOrEqual(1);
    });

    test("#4266: a chat landed on at its last message stays at its end as files load and a reply arrives", async ({
      page,
    }) => {
      await open(page, [...MARKERS, ...FILES, person(FOUND)]);
      await land(page);
      await stillLoading(page, 2);
      const at = await top(page, FOUND);
      expect(await fromEnd(page)).toBeLessThan(1);
      await load(page, 200);
      await stays(page, FOUND, at);
      expect(await fromEnd(page)).toBeLessThan(1);
      await patch(page, { say: "It is there now." });
      await expect(transcript(page).getByText("It is there now.")).toBeInViewport({ ratio: 1 });
      await settle(page);
      expect(await fromEnd(page)).toBeLessThan(1);
    });

    test("#4294: a match Find opens a tall fold for, above a message landed on, stays in view", async ({
      page,
    }) => {
      const updates = Array.from({ length: 16 }, (_, n) => ({ bot: `Shelf ${n + 1} is dusted.` }));
      await open(page, [
        ...MARKERS.slice(0, 12),
        person("What did you find?"),
        { bot: MATCH },
        ...updates,
        { bot: ANSWER },
        person(FOUND),
        ...MARKERS,
      ]);
      await land(page);
      const fold = page.getByTestId("reply-updates");
      await expect(fold).not.toHaveAttribute("open");
      await openFind(page, "compass");
      await expect(finder(page).getByRole("status")).toHaveText("1 of 1");
      await expect(fold).toHaveAttribute("open", "");
      await settle(page);
      await expect(transcript(page).getByText(MATCH)).toBeInViewport({ ratio: 1 });

      // Landed on again, the message holds the view again.
      await page.keyboard.press("Escape");
      await expect(finder(page)).toHaveCount(0);
      await release(page);
      await land(page);
      const at = await top(page, FOUND);
      await growAbove(page);
      await stays(page, FOUND, at);
    });

    for (const [move, words, key, count] of [
      ["the next match", "compass", "Enter", "2 of 3"],
      ["the previous match", "compass", "Shift+Enter", "3 of 3"],
      ["the only match, already the current one", "is in the shed", "Enter", "1 of 1"],
    ] as const) {
      test(`#4294: Find moving to ${move} gives up a message landed on, with nothing to scroll`, async ({
        page,
      }) => {
        await open(
          page,
          [
            ...MARKERS.slice(0, 12),
            person("What did you find?"),
            { bot: MATCH },
            { bot: "The second compass is broken." },
            { bot: "The third compass is lost." },
            { bot: ANSWER },
            person(FOUND),
            ...MARKERS,
          ],
          OTTO_DISK,
        );
        await openFind(page, words);
        const status = finder(page).getByRole("status");
        await expect(status).toHaveText(/^1 of /);
        await expect(page.getByTestId("reply-updates")).toHaveAttribute("open", "");
        await settle(page);
        // Find stays open, on its first match.
        await land(page);
        await expect(status).toHaveText(/^1 of /);
        const at = await top(page, MATCH);
        await finder(page).getByRole("textbox").press(key);
        await expect(status).toHaveText(count);
        await settle(page);
        await stays(page, MATCH, at);
        // What is between the matches and the message grows down, away from the matches.
        await growAbove(page);
        await stays(page, MATCH, at);
      });
    }

    for (const [where, words] of [
      ["at the top of", MATCH],
      ["deep in", DEEPER],
    ] as const) {
      test(`#4410: a match ${where} a tall fold in view stays in view once Find opens it`, async ({
        page,
      }) => {
        await atEndWithFold(page);
        await findInFold(page, words);
        await expect(transcript(page).getByText(words)).toBeInViewport({ ratio: 1 });
      });
    }

    test("#4410: a reply that arrives while Find is on a match in a fold it opened leaves the match in place", async ({
      page,
    }) => {
      await atEndWithFold(page);
      await findInFold(page, MATCH);
      const at = await top(page, MATCH);
      await patch(page, { say: "The door is shut." });
      await expect(transcript(page).getByText("The door is shut.")).toBeAttached();
      await settle(page);
      await stays(page, MATCH, at);
      await expect(page.getByTestId("jump-latest")).toHaveText("Jump to latest");
    });

    test("#4410: a chat gone back to at its end after Find is closed follows new replies again", async ({
      page,
    }) => {
      await atEndWithFold(page);
      await findInFold(page, MATCH);
      await page.keyboard.press("Escape");
      await expect(finder(page)).toHaveCount(0);
      await transcript(page).evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
      await settle(page);
      await patch(page, { say: "The door is shut." });
      await expect(transcript(page).getByText("The door is shut.")).toBeInViewport({ ratio: 1 });
      await settle(page);
      expect(await fromEnd(page)).toBeLessThan(1);
      await expect(page.getByTestId("jump-latest")).toHaveCount(0);
    });

    test("#4410: a run that ends and folds the update Find is on leaves the chat following its end", async ({
      page,
    }) => {
      await open(
        page,
        [
          ...MARKERS.slice(0, 12),
          person("What did you find?"),
          { bot: MATCH },
          { bot: "The door is open." },
          { bot: "The lamp is on." },
        ],
        OTTO_DISK,
        true,
      );
      await expect.poll(() => fromEnd(page)).toBeLessThan(1);
      await openFind(page, MATCH);
      const status = finder(page).getByRole("status");
      await expect(status).toHaveText("1 of 1");
      await settle(page);
      expect(await fromEnd(page)).toBeLessThan(1);
      const fold = page.getByTestId("reply-updates");
      await expect(fold).toHaveCount(0);

      // Its updates fold away under the answer, and Find opens them again round its match.
      const last = "The shed is locked again.";
      await endRun(page, [ANSWER, ANSWER, ANSWER, ANSWER, last].join("\n\n"));
      await expect(fold).toHaveAttribute("open", "");
      await expect(status).toHaveText("1 of 1");
      await settle(page);
      await expect.poll(() => fromEnd(page)).toBeLessThan(1);
      await expect(transcript(page).getByText(last)).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId("jump-latest")).toHaveCount(0);

      await patch(page, { say: "The door is shut." });
      await expect(transcript(page).getByText("The door is shut.")).toBeInViewport({ ratio: 1 });
      await settle(page);
      await expect.poll(() => fromEnd(page)).toBeLessThan(1);
    });
  });
}
