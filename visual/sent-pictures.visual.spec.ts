// Your files on your own message (#451), and a picture opened larger (F-117's
// first slice): your message with a picture this app holds, with a video, a
// PDF and other files above its words in the order chosen, and with a picture
// sent from another device that this loopback connection can't load back, then
// the picture opened over the app; and, on another device of yours, pictures
// read back (#469): shown, no longer kept, failed with Try again, and loading.
// At 1440 and phone width in both themes. The scenes are
// the task's events as the engine stores them
// (apps/desktop/src/fixture/pictures.ts); the live check, on the engine, is
// e2e-engine/files-pictures.spec.ts.
import type { OutgoingMessage, TranscriptItem } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  paintedFinal,
  pictureOnly,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const MINE = "Your picture: calendar.png";
const BOTS = "A picture the bot handed over";

const open = (page: Page, scene: string, theme: "light" | "dark") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
/** The picture commands the page sent, each with the stamp it carried set apart. */
const sent = async (page: Page) => {
  const commands = await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: {
          sent: Array<{ type: string; messageKey?: string; stamp?: { gatewayId: string } }>;
        };
      }
    ).clawtrateFixture.sent.filter((command) => command.type.endsWith("Picture")),
  );
  // Each read of your picture names the gateway its conversation was drawn for.
  for (const command of commands)
    if (command.type === "readSentPicture")
      // The fixture gateway's identity (apps/desktop/src/fixture/bridge-fixture.ts).
      expect(command.stamp?.gatewayId).toMatch(/^6f3b0d2e[0-9a-f]{56}$/);
  return commands.map(({ stamp: _stamp, ...command }) => command);
};
const preview = (page: Page) => page.getByRole("button", { name: MINE });
const viewer = (page: Page) => page.getByRole("dialog", { name: MINE });

/** A click on the backdrop halfway between the window's left edge and the picture, never the gutter. */
async function clickBeside(page: Page) {
  const box = (await viewer(page).getByRole("img", { name: MINE }).boundingBox())!;
  const x = box.x / 2;
  expect(x).toBeGreaterThan(40);
  await page.mouse.click(x, box.y + box.height / 2);
}

async function drawn(page: Page, name: string) {
  await expect
    .poll(() =>
      page
        .getByRole("img", { name })
        .first()
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);
}

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`sent pictures ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-557: your message with a picture, a file and a picture from elsewhere matches its baseline", async ({
        page,
      }) => {
        await open(page, "pictures-sent", theme);
        await drawn(page, MINE);
        await expect(page.locator(".sent-picture-loading")).toHaveCount(0);
        await page.getByTestId("sent-files").last().scrollIntoViewIfNeeded();
        await settle(page);
        await expect(page).toHaveScreenshot(`sent-pictures-${theme}-${size.name}.png`);
      });

      test("F-117: your picture opened larger matches its baseline", async ({ page }) => {
        await open(page, "pictures-sent", theme);
        await drawn(page, MINE);
        await expect(page.locator(".sent-picture-loading")).toHaveCount(0);
        await preview(page).click();
        await expect(viewer(page)).toBeVisible();
        await drawn(page, MINE);
        await settle(page);
        await expect(page).toHaveScreenshot(`sent-pictures-viewer-${theme}-${size.name}.png`);
      });

      test("F-557: on another device, pictures read back, no longer kept, failed and loading match their baseline", async ({
        page,
      }) => {
        await open(page, "pictures-sent-back", theme);
        await drawn(page, MINE);
        await expect(page.getByTestId("sent-picture")).toHaveCount(4);
        await expect(
          page.locator(".sent-picture-loading").getByText("Loading the picture…"),
        ).toBeVisible();
        await expect(page.locator('[data-testid="sent-picture"][data-state="failed"]')).toHaveCount(
          1,
        );
        await page.getByTestId("sent-files").last().scrollIntoViewIfNeeded();
        await settle(page);
        await expect(page).toHaveScreenshot(`sent-pictures-back-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("sent pictures behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-557: your picture is drawn from the app's own copy, a file is its name and size, and a picture this connection can't load back says so; your words stay as written", async ({
    page,
  }) => {
    const media: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/chat\/media\/|media:\/\//.test(request.url())) media.push(request.url());
    });
    await open(page, "pictures-sent", "dark");
    const mine = page
      .getByTestId("transcript-turn")
      .filter({ hasText: "can u add this to my calendar?" });
    await expect(mine.getByTestId("sent-picture")).toHaveAttribute("data-state", "shown");
    expect(await mine.getByRole("img", { name: MINE }).getAttribute("src")).toMatch(
      /^data:image\/png;base64,iVBORw0KGgo/,
    );
    // The bubble holds exactly the words typed.
    await expect(mine.locator(".bubble")).toHaveText("can u add this to my calendar?");
    const notes = page.getByTestId("transcript-turn").filter({ hasText: "here are my notes" });
    // A video, a PDF, a text file, and a file named as a picture whose bytes aren't one: each a
    // named file. Every file sits above the words, once, in the order chosen.
    await expect(notes.locator(".sent-picture, .sent-file, .bot-file-text, .bubble")).toHaveText([
      /^recording\.mp4\s*4\.5 MB$/,
      /^report\.pdf\s*86 KB$/,
      /^notes\.txt\s*2 KB$/,
      /^scan\.png\s*3 KB$/,
      "here are my notes, with the recording and the report",
    ]);
    await expect(notes.getByRole("img")).toHaveCount(0);
    const elsewhere = page.getByTestId("transcript-turn").filter({ hasText: "from my phone" });
    await expect(elsewhere.getByTestId("sent-picture")).toHaveAttribute(
      "data-state",
      "cannot-load",
    );
    await expect(elsewhere.getByTestId("sent-picture")).toContainText(
      "receipt.jpg47 KBThis connection can't load the picture back from the gateway.",
    );
    // Each read starts when its placeholder enters view. Wrapping can change their order.
    const reads = await sent(page);
    const expected = [
      {
        type: "readSentPicture",
        key: "agent:otto:disk-space",
        messageKey: "sent-1:user",
        index: 0,
      },
      {
        type: "readSentPicture",
        key: "agent:otto:disk-space",
        messageKey: "sent-2:user",
        index: 3,
      },
      {
        type: "readSentPicture",
        key: "agent:otto:disk-space",
        messageKey: "elsewhere-1:user",
        index: 0,
      },
    ];
    expect(reads).toHaveLength(expected.length);
    expect(reads).toEqual(expect.arrayContaining(expected));
    expect(media).toEqual([]);
  });

  test("F-557 #1903: a sent picture opens larger, says when it's gone, offers Try again on failure and shows a caption while loading", async ({
    page,
  }) => {
    await open(page, "pictures-sent-back", "dark");
    const turn = (text: string) =>
      page.getByTestId("transcript-turn").filter({ hasText: text }).getByTestId("sent-picture");
    await expect(turn("the calendar from this morning")).toHaveAttribute("data-state", "shown");
    await expect(turn("the flyer from last month")).toHaveAttribute("data-state", "gone");
    await expect(turn("the flyer from last month")).toContainText(
      "flyer.png623 BThis Mac no longer keeps this picture.",
    );
    await expect(turn("the flyer from last month").getByRole("button")).toHaveCount(0);
    const failed = turn("my boarding pass");
    await expect(failed).toHaveAttribute("data-state", "failed");
    await expect(failed).toContainText("pass.png623 BThe picture didn't load.Try again");
    const late = turn("and the map");
    await expect(late).toHaveAttribute("data-state", "loading");
    await expect(late).toHaveAttribute("aria-busy", "true");
    await expect(late).toHaveAccessibleName("Loading your picture: map.png");
    await expect(late.getByText("Loading the picture…")).toBeVisible();
    await expect(late.locator(".sent-file-note")).toHaveCount(0);
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect(turn("my boarding pass")).toHaveAttribute("data-state", "shown");
    await expect(page.getByRole("img", { name: "Your picture: pass.png" })).toBeVisible();
    // A picture read back opens larger the same way.
    await page.getByRole("button", { name: MINE }).click();
    await expect(viewer(page).getByRole("img", { name: MINE })).toBeVisible();
    await page.keyboard.press("Escape");
    // Each read once it came on screen, in whatever order; the boarding pass twice: Try again.
    expect((await sent(page)).map((command) => command.messageKey).sort()).toEqual([
      "back-1:user",
      "failed-1:user",
      "failed-1:user",
      "gone-1:user",
      "late-1:user",
    ]);
  });

  test("F-117: Tab reaches the preview, Enter opens it over the app with its text, focus stays inside, and Escape closes it back to the preview", async ({
    page,
  }) => {
    await open(page, "pictures-sent", "dark");
    await drawn(page, MINE);
    let reached = false;
    for (let presses = 0; presses < 60 && !reached; presses += 1) {
      await page.keyboard.press("Tab");
      reached = await preview(page).evaluate((element) => element === document.activeElement);
    }
    expect(reached).toBe(true);
    await page.keyboard.press("Enter");
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page).getByRole("img", { name: MINE })).toBeVisible();
    const close = viewer(page).getByRole("button", { name: "Close", exact: true });
    await expect(close).toBeFocused();
    // Tab goes round the view's controls and never leaves it: from Close, the last, to Fit, once
    // the zoom group shows.
    await expect(viewer(page).getByRole("button", { name: "Fit" })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(viewer(page).getByRole("button", { name: "Fit" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();
    // The app's shortcuts don't act behind the open view: no switch of bot, no search, no sheet.
    for (const shortcut of [
      "Control+Tab",
      "Alt+ArrowDown",
      "ControlOrMeta+2",
      "ControlOrMeta+Shift+F",
      "ControlOrMeta+/",
    ]) {
      await page.keyboard.press(shortcut);
      await expect(viewer(page), shortcut).toBeVisible();
      await expect(close, shortcut).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    await expect(preview(page)).toBeFocused();
    // Close, the visible button, does the same; so does the backdrop.
    await preview(page).click();
    await close.click();
    await expect(viewer(page)).toHaveCount(0);
    await expect(preview(page)).toBeFocused();
    await preview(page).click();
    await clickBeside(page);
    await expect(viewer(page)).toHaveCount(0);
    // Opening it larger asks for nothing more.
    expect((await sent(page)).length).toBe(3);
  });

  test("F-117: a click on the picture keeps the view open, and Escape still closes it back to the preview", async ({
    page,
  }) => {
    await open(page, "pictures-sent", "dark");
    await drawn(page, MINE);
    await preview(page).click();
    await viewer(page).getByRole("img", { name: MINE }).click();
    await expect(viewer(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    await expect(preview(page)).toBeFocused();
  });

  test("F-117: a click on the backdrop beside the picture closes the view", async ({ page }) => {
    await open(page, "pictures-sent", "dark");
    await drawn(page, MINE);
    await preview(page).click();
    await expect(viewer(page)).toBeVisible();
    await clickBeside(page);
    await expect(viewer(page)).toHaveCount(0);
    await expect(preview(page)).toBeFocused();
  });

  test("F-117: a small picture is shown at its own size, not enlarged", async ({ page }) => {
    await open(page, "pictures-sent", "dark");
    await drawn(page, MINE);
    await preview(page).click();
    const img = viewer(page).getByRole("img", { name: MINE });
    await expect(img).toBeVisible();
    expect(
      await img.evaluate((element: HTMLImageElement) => [
        element.clientWidth,
        element.clientHeight,
        element.naturalWidth,
        element.naturalHeight,
      ]),
    ).toEqual([240, 160, 240, 160]);
  });

  test("F-117: a bot's picture opens larger the same way", async ({ page }) => {
    await open(page, "pictures", "dark");
    await drawn(page, BOTS);
    await page.getByRole("button", { name: BOTS }).press("Enter");
    const dialog = page.getByRole("dialog", { name: BOTS });
    await expect(dialog.getByRole("img", { name: BOTS })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: BOTS })).toBeFocused();
  });
});

const calendar = { fileName: "calendar.png", mimeType: "image/png", sizeBytes: 623 };
const landscape = { fileName: "hill.png", mimeType: "image/png", sizeBytes: 887 };
const captions = [
  { name: "one", files: [calendar], text: "Can you add this to my calendar?" },
  {
    name: "several",
    files: [calendar, landscape],
    text: "Use the marked date and this picture for the invitation.",
  },
  {
    name: "long",
    files: [calendar],
    text: "Please reserve the date marked in orange for the team picnic. Check that everyone is free that afternoon before you send the invitations, and remind me a week ahead so I can confirm the head count.",
  },
];

/** Hold the same message in the outbox, then let its history row take its place. */
async function captioned(page: Page, example: (typeof captions)[number], sending: boolean) {
  await page.evaluate(
    ({ text, files: attachments, sending }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const key = "agent:otto:disk-space";
      const id = "caption:user";
      const timestamp = Date.now();
      const outgoing: OutgoingMessage = {
        id,
        text,
        attachments,
        status: "sending",
        mode: "new",
        leftAt: timestamp,
        createdAt: timestamp,
        runId: null,
        messageSeq: null,
        error: null,
      };
      const delivered: TranscriptItem = {
        id,
        messageId: id,
        idempotencyKey: id,
        timestamp,
        role: "user",
        blocks: [{ kind: "text", text }],
        model: null,
        attachments,
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...state.transcripts[key]!,
            outbox: sending ? [outgoing] : [],
            items: sending ? [] : [delivered],
          },
        },
      }));
    },
    { ...example, sending },
  );
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`sent captions ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    for (const example of captions) {
      test(`#3368: sent pictures stay above their caption during send, after delivery and on reopening (${example.name})`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=pictures-sent-back&${OTTO_DISK}&panel=closed&access=write`,
          theme,
        );
        const check = async (sending: boolean) => {
          const turn = page
            .getByTestId(sending ? "outgoing" : "transcript-turn")
            .filter({ hasText: example.text });
          if (sending) {
            await expect(turn).toHaveAttribute("data-status", "sending");
            await expect(page.getByText("Sending", { exact: true })).toBeVisible();
          }
          await expect(turn.locator(".bubble")).toHaveText(example.text);
          await expect(turn.getByRole("img")).toHaveCount(example.files.length);
          for (const file of example.files) await drawn(page, `Your picture: ${file.fileName}`);
          await paintedFinal(page);
          const layout = await turn.locator(".sent-picture, .bubble").evaluateAll((elements) =>
            elements.map((element) => {
              const { top, right, bottom } = element.getBoundingClientRect();
              const img = element.querySelector("img");
              return {
                top,
                right,
                bottom,
                name: img?.alt ?? element.textContent,
                naturalWidth: img?.naturalWidth,
              };
            }),
          );
          expect(layout.map((box) => box.name)).toEqual([
            ...example.files.map((file) => `Your picture: ${file.fileName}`),
            example.text,
          ]);
          for (let index = 0; index < example.files.length; index++) {
            const picture = layout[index]!;
            const next = layout[index + 1]!;
            expect(picture.naturalWidth).toBe(index === 0 ? 240 : 256);
            expect(Math.abs(picture.right - next.right)).toBeLessThan(1);
            expect(next.top - picture.bottom).toBeGreaterThanOrEqual(0);
            expect(next.top - picture.bottom).toBeLessThanOrEqual(8);
          }
        };
        await captioned(page, example, true);
        await check(true);
        if (theme === "dark" && size === WIDE && example.name === "several")
          await pictureOnly(page).toHaveScreenshot("sent-caption-sending-dark-1440.png");
        await captioned(page, example, false);
        await expect(page.getByTestId("outgoing")).toHaveCount(0);
        await check(false);
        await pictureOnly(page).toHaveScreenshot(
          `sent-caption-${example.name}-${theme}-${size.name}.png`,
        );
        await showList(page);
        await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
        await expect(
          page.getByRole("heading", { level: 1, name: "Weekly backup check" }),
        ).toBeVisible();
        await showList(page);
        await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
        await check(false);
        const name = `Your picture: ${example.files.at(-1)!.fileName}`;
        await page.getByRole("button", { name }).click();
        await expect(page.getByRole("dialog", { name }).getByRole("img", { name })).toBeVisible();
      });
    }
  });
}

test.describe("sent pictures with other files", () => {
  test.use(contextFor(WIDE));
  test("#6484: pictures of one name keep their positions and Save image uses each original file", async ({
    page,
  }) => {
    await openFixture(page, `scene=pictures-sent-back&${OTTO_DISK}&panel=closed&pictures=desktop`);
    const files = [calendar, { ...landscape, fileName: calendar.fileName }];
    const pair = { name: "pair", files, text: "Both dates" };
    for (const sending of [true, false]) {
      await captioned(page, pair, sending);
      const turn = page
        .getByTestId(sending ? "outgoing" : "transcript-turn")
        .filter({ hasText: pair.text });
      await expect(turn.locator(".sent-picture figcaption")).toHaveText([
        "calendar.png1 of 2 · 623 B",
        "calendar.png2 of 2 · 887 B",
      ]);
    }
    const expected = [];
    for (const index of [1, 0]) {
      const name = `Your picture: calendar.png, ${index + 1} of 2`;
      await drawn(page, name);
      const image = page.getByRole("img", { name });
      const data = await image.evaluate((img: HTMLImageElement) => img.src.split(",")[1]);
      expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(
        index === 0 ? 240 : 256,
      );
      expected.push({ name: calendar.fileName, data });
      await image.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Save image…" }).click();
    }
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { clawtrateFixture: { savedFiles: unknown[] } }).clawtrateFixture
              .savedFiles,
        ),
      )
      .toEqual(expected);
  });

  test("#4640: a video, a picture, a PDF and another file stay above the words in the order chosen while sending, once delivered and on reopening; the picture keeps its attachment index", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=pictures-sent-back&${OTTO_DISK}&panel=closed&access=write`,
      "dark",
    );
    const mixed = {
      name: "mixed",
      files: [
        { fileName: "clip.mp4", mimeType: "video/mp4", sizeBytes: 4_096 },
        landscape,
        { fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 3_072 },
        { fileName: "notes.txt", mimeType: "text/plain", sizeBytes: 120 },
      ],
      text: "For the picnic",
    };
    const check = async (sending: boolean) => {
      const turn = page
        .getByTestId(sending ? "outgoing" : "transcript-turn")
        .filter({ hasText: mixed.text });
      await drawn(page, "Your picture: hill.png");
      expect(
        await turn.getByRole("img").evaluate((image: HTMLImageElement) => image.naturalWidth),
      ).toBe(256);
      await expect(turn.locator(".sent-picture, .bubble, .sent-file")).toHaveText([
        /^clip\.mp4/,
        "",
        /^plan\.pdf/,
        /^notes\.txt/,
        "For the picnic",
      ]);
    };
    await captioned(page, mixed, true);
    await check(true);
    await captioned(page, mixed, false);
    await expect(page.getByTestId("outgoing")).toHaveCount(0);
    await check(false);
    await showList(page);
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Weekly backup check" }),
    ).toBeVisible();
    await showList(page);
    await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
    await check(false);
  });
});

test.describe("sent files and their message's actions", () => {
  test.use({ ...contextFor(WIDE), viewport: { width: 390, height: 844 } });
  test("#4640: in a narrow window, a wide message's actions cover none of the files above its words", async ({
    page,
  }) => {
    await open(page, "pictures-sent-back", "dark");
    const text =
      "Please look at the plan and tell me which shelves in the garage we should clear out first.";
    await captioned(
      page,
      {
        name: "wide",
        files: [
          { fileName: "clip.mp4", mimeType: "video/mp4", sizeBytes: 4_096 },
          {
            fileName: "garage-shelves-plan-for-the-long-weekend-final-version.pdf",
            mimeType: "application/pdf",
            sizeBytes: 3_072,
          },
        ],
        text,
      },
      false,
    );
    const turn = page.getByTestId("transcript-turn").filter({ hasText: text });
    await turn.locator(".bubble").hover();
    const bar = turn.getByTestId("message-actions");
    await expect(bar).toHaveCSS("opacity", "1");
    await expect(bar).toHaveAttribute("style", /top:/);
    const covered = await turn.evaluate((element) => {
      const at = element.querySelector('[data-testid="message-actions"]')!.getBoundingClientRect();
      return [...element.querySelectorAll(".sent-files > *")]
        .filter((file) => {
          const box = file.getBoundingClientRect();
          return (
            at.right > box.left && at.left < box.right && at.bottom > box.top && at.top < box.bottom
          );
        })
        .map((file) => file.textContent);
    });
    expect(covered).toEqual([]);
  });
});
