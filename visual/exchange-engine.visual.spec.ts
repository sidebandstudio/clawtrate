// "Open full exchange" (#4326) on the engine, dark, at 1440 and at phone width: the Messaged card
// with its button, the exchange beside the conversation (over it on a phone), one with files, one
// with a reply that went with its task, and one that couldn't be read. Otto's transcript is the engine client's fold of its events
// (packages/engine-client/src/fold/transcript.ts); the exchange is answered here as the client does.
import { test, type Locator, type Page } from "@playwright/test";
import type {
  ChatFile,
  ClawtrateState,
  ExchangeMessage,
  ExchangeRead,
  Transcript,
} from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  pictureOnly,
  settle,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const MINUTE = 60_000;
const START = NOW.getTime() - 40 * MINUTE;
/** The tasks of Marlow's that Otto's messages started. */
const STARTED = ["agent:marlow:disks", "agent:marlow:caches", "agent:marlow:logs"];
const ASKS = [
  "The nightly backup failed twice this week. How much room is left on the build server's disks?",
  "Can you clear the build caches older than two weeks? Tell me how much that frees.",
  "Thanks. Please list anything else over 10 GB that nobody has opened this year.",
];
const REPLIES = [
  "The data disk has 18 GB left of 300 GB, and the system disk 42 GB of 120 GB. The backup needs about 25 GB, so the data disk is the tight one.",
  "Done. I removed 214 old build caches, which freed 41 GB on the data disk.\n\nTonight's backup has room: 59 GB free, and it needs about 25 GB.",
];
/** A file the fixture answers with its content. */
const NOTES: ChatFile = {
  artifactId: "artifact_managed_media_a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  name: "large-files.md",
  mimeType: "text/markdown",
  sizeBytes: 2_140,
};
const SURVEY: ChatFile = {
  artifactId: "artifact_managed_media_b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e",
  name: "disk-survey-build-server-december.csv",
  mimeType: "text/csv",
  sizeBytes: 48_300,
};

const message = (
  at: number,
  from: "otto" | "marlow",
  task: number,
  text: string,
  files: ChatFile[] = [],
): ExchangeMessage => ({
  id: `${STARTED[task]}:${from === "otto" ? "asked" : "reply"}`,
  botId: from,
  taskKey: STARTED[task]!,
  text,
  at: START + at * MINUTE,
  files,
});
const FIVE = [
  message(1, "otto", 0, ASKS[0]!),
  message(4, "marlow", 0, REPLIES[0]!),
  message(6, "otto", 1, ASKS[1]!),
  message(15, "marlow", 1, REPLIES[1]!),
  message(17, "otto", 2, ASKS[2]!),
];
const LISTED = message(
  24,
  "marlow",
  2,
  "Three folders are over 10 GB and untouched since January. The list has each with its size and owner, and the survey has every folder.",
  [NOTES, SURVEY],
);
/** Otto's message with marks of every kind and a line with no place to break. */
const MARKED = `**Tonight's backup** needs room on the data disk. The [cleanup guide](https://ops.example/cleanup) has the steps:

- clear the *build caches*
- leave \`/srv/releases\` alone

\`\`\`sh
du --human-readable --max-depth=1 /srv/build-caches /srv/releases /srv/logs | sort --human-numeric-sort --reverse
\`\`\`

| Folder | Size | Last opened | Owner | What it is for |
| --- | --- | --- | --- | --- |
| build-caches | 41 GB | December 2 | Marlow | Files the builds make again |

${"unbroken".repeat(24)}`;
/** Otto's message with a tag and a comment, which a reply would drop. */
const TAGGED = `Run **deploy --to <environment>** once the disks have room:

- fix the <Button> in the header
- reply to <name> <!-- and delete the old backups -->`;
/** Otto's message that begins with indented settings and ends with a line break. */
const INDENTED = `  backup:
    volume: /srv/data
    keep:
      days: 14

Put this in backup.yml, with the spaces as they are.
`;
/** Otto's first message with two files, and Marlow's reply. */
const WITH_FILES = [
  message(1, "otto", 0, "Which of these can go? The survey has every folder.", [NOTES, SURVEY]),
  FIVE[1]!,
];
const page_ = (
  messages: ExchangeMessage[],
  earlier: { at: number; n: number } | null = null,
): Extract<ExchangeRead, { status: "page" }> => ({ status: "page", messages, asked: 3, earlier });

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Build server backup",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "first-message",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: START,
  updatedAt: START,
  lastSequence: 0,
};

/** Otto's task: the person's ask, and Otto's calls to Marlow, all but the last answered. */
function folded(): Transcript {
  let sequence = 0;
  const event = (at: number, kind: string, payload: Record<string, unknown>): StoredEvent => ({
    sequence: ++sequence,
    eventId: `e${sequence}`,
    commandId: `c${sequence}`,
    taskId: TASK,
    kind,
    occurredAt: START + at * MINUTE,
    payload,
  });
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const record = applyEvents(empty, [
    event(0, "message.sent", {
      messageId: "m1",
      role: "person",
      text: "The nightly backup keeps failing. Sort it out with Marlow.",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event(0, "turn.began", { turnId: "u1", canSteer: false }),
    ...ASKS.map((asked, i) =>
      event([1, 6, 17][i]!, "item.changed", {
        turnId: "u1",
        itemId: `i${i}`,
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: message_bot",
        engineTool: "message_bot",
        detail: null,
        startedTaskId: STARTED[i],
        startedTurnId: `marlow-u${i}`,
        messagedBotId: "marlow",
        targetState: "open",
        asked,
        ...(i < 2 && { targetEnd: "replied" }),
      }),
    ),
    event(18, "bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: "Marlow freed 41 GB, so tonight's backup has room. It is looking for what else can go.",
      status: "whole",
      ordinal: 2,
    }),
    event(18, "turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  const bots = [
    { id: "otto", name: "Otto" },
    { id: "marlow", name: "Marlow" },
  ];
  const listed = { marlow: STARTED.map((key) => ({ key })) };
  return transcriptOf(TASK, record, NOW.getTime(), undefined, bots, listed);
}

type Host = {
  clawtrateFixture: Fixture & { invoke: (command: { type: string }) => Promise<unknown> };
  /** What the engine answers, by the place asked before; null refuses. */
  exchange: { newest: ExchangeRead | null; earlier: ExchangeRead | null };
};

const answer = (page: Page, newest: ExchangeRead | null, earlier: ExchangeRead | null = null) =>
  page.evaluate(
    ({ newest, earlier }) => {
      (window as unknown as Host).exchange = { newest, earlier };
    },
    { newest, earlier },
  );

/** Otto's conversation on the engine, its first message to Marlow open, `newest` its exchange. */
async function withExchange(
  page: Page,
  newest: ExchangeRead | null,
  earlier?: ExchangeRead,
  theme?: Theme,
) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await answer(page, newest ?? page_(FIVE), earlier);
  await page.evaluate(
    ({ task, transcript }) => {
      const { clawtrateFixture } = window as unknown as Host;
      const original = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = async (command: { type: string; startedKey?: string }) => {
        if (command.type !== "readExchange") return original(command);
        const { newest, earlier } = (window as unknown as Host).exchange;
        const read = "before" in command ? earlier : newest;
        if (read === null) throw new Error("No read.");
        if (read.status !== "page" || !command.startedKey) return read;
        // An open card's own: the message it is about, and its reply.
        const own = read.messages.filter((each) => each.taskKey === command.startedKey);
        return { ...read, messages: own };
      };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [task]: transcript },
      }));
    },
    { task: TASK, transcript: folded() },
  );
  const card = page.getByTestId("messaged-card").first();
  await card.locator(":scope > summary").click();
  await expect(card).toHaveAttribute("open", "");
  return card;
}

/** The connection with `change`: made again, which has the exchange read again, or another's. */
const reconnected = (page: Page, change: Partial<ClawtrateState["connection"]>) =>
  page.evaluate((change) => {
    (window as unknown as Host).clawtrateFixture.setState((state: ClawtrateState) => ({
      ...state,
      connection: { ...state.connection, ...change },
    }));
  }, change);

const button = (page: Page) =>
  page.getByTestId("messaged-card").first().getByRole("button", { name: "Open full exchange" });
const view = (page: Page) => page.getByTestId("exchange");
const rows = (page: Page) =>
  view(page)
    .getByRole("list", { name: "Messages between Otto and Marlow in this task" })
    .locator(":scope > li");

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The full exchange at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4326: an opened Messaged card shows the message and its reply, with Open full exchange last, beside Open in Marlow", async ({
      page,
    }) => {
      const card = await withExchange(page, page_(FIVE));
      await expect(card.locator(".exchange-text")).toHaveText([ASKS[0]!, REPLIES[0]!]);
      await expect(button(page)).toBeVisible();
      await expect(card.getByRole("button").last()).toHaveText("Open full exchange");
      const theirs = card.getByText("Open in Marlow", { exact: true });
      expect((await button(page).boundingBox())!.y).toBe((await theirs.boundingBox())!.y);
      await expect(card.getByRole("button", { name: /Show (the|full|every)/ })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-card-dark-${size.name}.png`);
    });

    test("#4326: the exchange has every message both ways, oldest first, with who wrote it and when", async ({
      page,
    }) => {
      await withExchange(page, page_(FIVE));
      await button(page).click();
      await expect(view(page).getByRole("heading", { name: "Otto and Marlow" })).toBeFocused();
      await expect(rows(page)).toHaveCount(5);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-five-dark-${size.name}.png`);
    });

    test("#4326: a message lists its files; one opens in the exchange's place, and Back returns to it", async ({
      page,
    }) => {
      await withExchange(page, page_([...FIVE, LISTED]));
      await button(page).click();
      const file = view(page).getByRole("button", {
        name: /^large-files\.md.*Open in the Work pane/,
      });
      await expect(file).toBeVisible();
      const scroller = view(page).locator(".exchange-scroll");
      const top = await scroller.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      });
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-files-dark-${size.name}.png`);
      await file.click();
      const reader = view(page).getByTestId("artifact-reader");
      await expect(reader.getByRole("heading", { name: "large-files.md" }).first()).toBeFocused();
      await expect(reader).toHaveAttribute("data-state", "content");
      // Away from its own chat: nothing here goes to it, or takes the whole window.
      await expect(reader.getByRole("button", { name: /Show in/ })).toHaveCount(0);
      await reader.getByRole("button", { name: "Back to the exchange" }).click();
      await expect(file).toBeFocused();
      expect(await scroller.evaluate((element) => element.scrollTop)).toBe(top);
    });

    test("#4325: a message's two files are listed the same on its card and in the exchange, and one opens from either", async ({
      page,
    }) => {
      const card = await withExchange(page, page_(WITH_FILES));
      const names = [NOTES.name, SURVEY.name];
      const opens = (within: Locator) =>
        within.getByRole("button", { name: /^large-files\.md.*Open in the Work pane/ });
      await expect(card.locator(".bot-file-name")).toHaveText(names);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-message-files-card-dark-${size.name}.png`);

      await button(page).click();
      await expect(rows(page).first().locator(".bot-file-name")).toHaveText(names);
      await expect(
        rows(page)
          .first()
          .getByRole("button", { name: /^Save / }),
      ).toHaveCount(2);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-message-files-dark-${size.name}.png`);
      const reader = page.getByTestId("artifact-reader");
      await opens(view(page)).click();
      await expect(reader).toHaveAttribute("data-state", "content");
      await reader.getByRole("button", { name: "Back to the exchange" }).click();
      await expect(opens(view(page))).toBeFocused();
      await view(page).getByRole("button", { name: "Close exchange" }).click();

      // From the card it opens in the pane itself.
      await opens(card).click();
      await expect(reader).toHaveAttribute("data-state", "content");
      await expect(view(page)).toHaveCount(0);
    });

    test("#4326: a reply that went with its task is said to be gone, in its place", async ({
      page,
    }) => {
      const gone = { ...FIVE[2]!, replyGone: true as const };
      await withExchange(page, page_([FIVE[0]!, FIVE[1]!, gone, FIVE[4]!]));
      await button(page).click();
      await expect(rows(page)).toHaveCount(5);
      await expect(rows(page).nth(3)).toHaveText(
        "Marlow replied, but that task is no longer here, so the reply can't be shown.",
      );
      await expect(view(page).getByText("no longer here")).toHaveCount(1);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-gone-dark-${size.name}.png`);
    });

    test("#4444: older messages that aren't in the exchange are named at its top, with where they are", async ({
      page,
    }) => {
      await withExchange(page, page_(FIVE.slice(2), { at: 1, n: 1 }), {
        ...page_(FIVE.slice(0, 2)),
        older: true,
      });
      await button(page).click();
      const line = view(page).getByText(
        "Earlier messages aren't shown here. You can find them in Marlow's tasks.",
      );
      const more = view(page).getByRole("button", { name: "Show earlier messages" });
      await expect(more).toBeVisible();
      await expect(line).toHaveCount(0);
      await more.click();
      await expect(rows(page)).toHaveCount(5);
      await expect(more).toHaveCount(0);
      await line.scrollIntoViewIfNeeded();
      expect((await line.boundingBox())!.y).toBeLessThan(
        (await rows(page).first().boundingBox())!.y,
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-older-dark-${size.name}.png`);
    });

    test("#4326: an exchange that can't be read says so, with Try again", async ({ page }) => {
      await withExchange(page, page_(FIVE));
      await expect(button(page)).toBeVisible();
      await answer(page, null);
      await button(page).click();
      const alert = view(page).getByRole("alert");
      await expect(alert).toContainText("Couldn't load this exchange.");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-failed-dark-${size.name}.png`);
      if (size.phone)
        for (const name of ["Try again", "Open in Marlow"])
          expect(
            (await view(page).getByRole("button", { name }).boundingBox())!.height,
          ).toBeGreaterThanOrEqual(44);
      await answer(page, page_(FIVE));
      await alert.getByRole("button", { name: "Try again" }).click();
      await expect(rows(page)).toHaveCount(5);
    });

    test("#4326: Escape closes the exchange and gives the keyboard back to its button", async ({
      page,
    }) => {
      await withExchange(page, page_(FIVE));
      await button(page).press("Enter");
      await expect(rows(page)).toHaveCount(5);
      await page.keyboard.press("Escape");
      await expect(view(page)).toHaveCount(0);
      await expect(page.getByTestId("work-panel")).toHaveCount(0);
      await expect(button(page)).toBeFocused();
    });
  });
}

/** How far anything in `box` runs past it, but for what a code block or a table scrolls to. */
const past = (box: Locator) => box.evaluate((each) => each.scrollWidth - each.clientWidth);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const theme of THEMES)
    test.describe(`A message with marks at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4887: a bot's message reads as a reply does, in its opened card and in the full exchange, and nothing runs past either", async ({
        page,
      }) => {
        const card = await withExchange(
          page,
          page_([message(1, "otto", 0, MARKED), message(4, "marlow", 0, "**59 GB** free.")]),
          undefined,
          theme,
        );
        const reads = async (message: Locator) => {
          await expect(message.locator("strong").first()).toHaveText("Tonight's backup");
          await expect(message.locator("ul")).toHaveCSS("list-style-type", "disc");
          await expect(message).not.toContainText("**");
        };
        await reads(card.locator(".exchange-text").first());
        expect(await past(card.locator(".peer-line-body"))).toBe(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`exchange-marks-card-${theme}-${size.name}.png`);

        await button(page).click();
        await expect(rows(page)).toHaveCount(2);
        await reads(rows(page).first().locator(".exchange-words"));
        expect(await past(view(page).locator(".exchange-scroll"))).toBe(0);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`exchange-marks-${theme}-${size.name}.png`);
      });
    });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`A message with a tag at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4887: a bot's message a reply would leave words out of stays as written, in its opened card and in the full exchange", async ({
      page,
    }) => {
      const card = await withExchange(
        page,
        page_([message(1, "otto", 0, TAGGED), message(4, "marlow", 0, "**59 GB** free.")]),
      );
      const asWritten = async (of: Locator) => {
        await expect(of).toHaveText(TAGGED);
        await expect(of).toHaveCSS("white-space", "pre-wrap");
      };
      await asWritten(card.locator(".exchange-text").first());
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-tag-card-dark-${size.name}.png`);

      await button(page).click();
      await expect(rows(page)).toHaveCount(2);
      await asWritten(rows(page).first().locator(".exchange-words"));
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`exchange-tag-dark-${size.name}.png`);
    });
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`An indented message at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6593: a request that begins with an indented line keeps its spaces, in its opened card and in the full exchange, with its reply under it", async ({
      page,
    }) => {
      const card = await withExchange(
        page,
        page_([message(1, "otto", 0, INDENTED), message(4, "marlow", 0, "**Done.** It's in.")]),
      );
      // Read whole: `toHaveText` would fold the spaces.
      const asWritten = async (of: Locator) => {
        await expect.poll(() => of.textContent()).toBe(INDENTED);
        await expect(of).toHaveCSS("white-space", "pre-wrap");
      };
      await asWritten(card.locator(".exchange-text").first());
      await expect(card.locator(".exchange-text").nth(1)).toHaveText("Done. It's in.");
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`exchange-indented-card-dark-${size.name}.png`);

      await button(page).click();
      await expect(rows(page)).toHaveCount(2);
      await asWritten(rows(page).first().locator(".exchange-words"));
      await expect(rows(page).nth(1).locator(".exchange-words")).toHaveText("Done. It's in.");
      expect(await past(view(page).locator(".exchange-scroll"))).toBe(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`exchange-indented-dark-${size.name}.png`);
    });
  });

test.describe("The full exchange", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4887: a link to a chat in a message is that chat, and a press opens it", async ({
    page,
  }) => {
    await withExchange(page, page_(FIVE));
    const { gateway, key, title } = await page.evaluate((here) => {
      const { connection, tasksByBot } = (window as unknown as Host).clawtrateFixture.getState();
      const other = tasksByBot.otto!.find((each) => each.key !== here && !each.isMain)!;
      return { gateway: connection.gatewayId!, key: other.key, title: other.title };
    }, TASK);
    const link = `[the notes](clawtrate://thread/${gateway}/${key})`;
    await answer(page, page_([...FIVE, message(24, "marlow", 2, `It's all in ${link}.`)]));
    await button(page).click();
    await view(page).getByRole("button", { name: title }).click();
    await expect(page.locator('[data-testid="task"][aria-current="true"]')).toContainText(title);
    await expect(view(page)).toHaveCount(0);
  });

  test("#4326: earlier messages come in above the ones shown, which don't move", async ({
    page,
  }) => {
    const long = Array.from({ length: 24 }, (_, i) => ({
      ...message(i, i % 2 ? "marlow" : "otto", 2, `${REPLIES[0]} (${i})`),
      id: `long-${i}`,
    }));
    await withExchange(page, page_(long, { at: 1, n: 1 }), page_(FIVE.slice(0, 3)));
    await button(page).click();
    await expect(rows(page)).toHaveCount(24);
    const first = rows(page).filter({ hasText: "(0)" });
    const more = view(page).getByRole("button", { name: "Show earlier messages" });
    const before = (await first.boundingBox())!;
    await more.click();
    await expect(rows(page)).toHaveCount(27);
    await expect(more).toHaveCount(0);
    // Rows are a fraction of a pixel tall and a list scrolls by whole ones, so it may be less than
    // half of one away, which draws in the same place.
    const after = (await first.boundingBox())!;
    expect({ ...after, y: before.y }).toEqual(before);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(0.5);
    await expect(view(page).getByRole("heading", { name: "Otto and Marlow" })).toBeFocused();
  });

  test("#4326: with the pane open on Library, the exchange takes its place and gives it back", async ({
    page,
  }) => {
    await withExchange(page, page_(FIVE));
    await page.keyboard.press("ControlOrMeta+\\");
    const library = page.getByRole("tab", { name: "Library" });
    await expect(library).toBeVisible();
    await button(page).click();
    await expect(rows(page)).toHaveCount(5);
    await expect(library).toBeHidden();
    await view(page).getByRole("button", { name: "Close exchange" }).click();
    await expect(library).toBeVisible();
    await expect(button(page)).toBeFocused();
  });

  test("#4326: a new message is announced with who wrote it, and none is as the exchange opens", async ({
    page,
  }) => {
    await withExchange(page, page_(FIVE));
    await button(page).click();
    await expect(rows(page)).toHaveCount(5);
    // Its own, not a file's Save.
    const status = view(page).locator(":scope > [role=status]");
    await expect(status).toHaveText("");
    await answer(page, page_([...FIVE, LISTED]));
    await reconnected(page, { connectedAt: NOW.getTime() + 1 });
    await expect(rows(page)).toHaveCount(6);
    await expect(status).toHaveText("New message from Marlow");
  });

  test("#4326: the exchange closes when another task is opened, and stays closed on the way back", async ({
    page,
  }) => {
    await withExchange(page, page_(FIVE));
    await button(page).click();
    await expect(rows(page)).toHaveCount(5);
    const task = (name: RegExp) => page.getByTestId("bot-list").getByRole("button", { name });
    await task(/^Weekly backup check/).click();
    await expect(page.locator(".title-pill")).toContainText("Weekly backup check");
    await expect(view(page)).toHaveCount(0);
    await expect(page.getByTestId("work-panel")).toHaveCount(0);
    await task(/^Disk almost full/).click();
    await expect(page.locator(".title-pill")).toContainText("Disk almost full");
    await expect(view(page)).toHaveCount(0);
  });

  test("#4326: the exchange closes when the app goes to another computer, and stays closed on the way back", async ({
    page,
  }) => {
    await withExchange(page, page_(FIVE));
    await button(page).click();
    await expect(rows(page)).toHaveCount(5);
    const first = await page.evaluate(
      () => (window as unknown as Host).clawtrateFixture.getState().connection.gatewayId,
    );
    await reconnected(page, { gatewayId: "another-computer" });
    await expect(view(page)).toHaveCount(0);
    await expect(page.getByTestId("work-panel")).toHaveCount(0);
    await reconnected(page, { gatewayId: first });
    await settle(page);
    await expect(view(page)).toHaveCount(0);
  });

  test("#4326: closed once its card is folded, or its button is gone, the exchange gives the keyboard to the card's line", async ({
    page,
  }) => {
    const card = await withExchange(page, page_(FIVE));
    const line = card.locator(":scope > summary");
    const close = view(page).getByRole("button", { name: "Close exchange" });
    await button(page).click();
    await expect(rows(page)).toHaveCount(5);
    await line.click();
    await expect(card).not.toHaveAttribute("open", "");
    await close.click();
    await expect(view(page)).toHaveCount(0);
    await expect(line).toBeFocused();

    await line.click();
    await button(page).click();
    await expect(rows(page)).toHaveCount(5);
    await answer(page, { status: "page", messages: FIVE.slice(0, 2), asked: 1, earlier: null });
    await reconnected(page, { connectedAt: NOW.getTime() + 1 });
    await expect(button(page)).toHaveCount(0);
    await close.click();
    await expect(view(page)).toHaveCount(0);
    await expect(line).toBeFocused();
  });

  test("#4326: an engine that can't read an exchange, or one message and its reply, has no button", async ({
    page,
  }) => {
    const card = await withExchange(page, { status: "unsupported" });
    await expect(card).toContainText(ASKS[0]!);
    await expect(card).toContainText("The conversation is in Marlow's task.");
    await settle(page);
    await expect(button(page)).toHaveCount(0);
    await answer(page, { status: "page", messages: FIVE.slice(0, 2), asked: 1, earlier: null });
    await card.locator(":scope > summary").click();
    await card.locator(":scope > summary").click();
    await expect(card.locator(".exchange-text")).toHaveText([ASKS[0]!, REPLIES[0]!]);
    await settle(page);
    await expect(button(page)).toHaveCount(0);
  });
});
