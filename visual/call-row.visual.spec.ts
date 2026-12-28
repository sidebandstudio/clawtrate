// A task's past calls in its chat, on the fixture's calls (`calls=` in the address, as the engine
// client folds them): one row each at the call's start, the messages said in it folded under it,
// the row opened in place, Good call and Bad call, and every way into a closed row (Find, a search
// result, a reply quote's jump, a kept reading place). The page clock is held before any
// navigation; every wait is for the structure, never for a time.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, OTTO_DISK, SIZES } from "./fixture.ts";
import { TASK, type Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed`;
/** The cut call's last reply, as the fixture keeps it (fixture/calls.ts). */
const CUT_REPLY =
  "The oldest backups are from March. I can move them to the archive disk tonight, which frees about 300 GB.";

test.use(contextFor(WIDE, "dark"));

async function open(page: Page, extra = "&access=admin") {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
  await page.goto(`/?${SCENE}&calls=history${extra}&theme=dark`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(rows(page)).toHaveCount(4);
}

const rows = (page: Page) => page.getByTestId("call-row");
const row = (page: Page, id: string) => page.locator(`[data-testid="call-row"][data-call="${id}"]`);
const toggle = (page: Page, id: string) => row(page, id).locator(".call-row-toggle");
const body = (page: Page, id: string) => row(page, id).getByTestId("call-row-body");
const line = (page: Page, item: string) => page.locator(`.call-line[data-item="${item}"]`);
const feedback = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
      (each) => each.type === "callFeedback",
    ),
  ) as Promise<BridgeCommand[]>;
type Host = { clawtrateFixture: Fixture & { send(command: BridgeCommand): Promise<void> } };

/** Run the page clock `ms` forward in steps of 50 ms, so every frame and timer between runs. */
async function run(page: Page, ms: number) {
  for (let left = ms; left > 0; left -= 50) await page.clock.runFor(Math.min(50, left));
}

const BACKUP = "agent:otto:backup-check";

async function openBackup(page: Page) {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Weekly backup check/ })
    .click();
  await expect(page.locator(".title-pill")).toContainText("Weekly backup check");
}

/** Leave the task for another of Otto's, then come back: its chat is drawn anew. */
async function reopen(page: Page) {
  await openBackup(page);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Disk almost full/ })
    .click();
  await expect(page.locator(".title-pill")).toContainText("Disk almost full");
}

test("#3502: the only call in an otherwise empty task shows before and after hang-up", async ({
  page,
}) => {
  await open(page);
  const id = await page.evaluate(async (key) => {
    const { clawtrateFixture } = window as unknown as Host;
    clawtrateFixture.setState((state) => {
      const t = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...t, calls: [], items: [], runs: [], outbox: [], hasMore: false },
        },
      };
    });
    await clawtrateFixture.send({ type: "startCall", key });
    return clawtrateFixture.getState().transcripts[key]!.calls![0]!.id;
  }, TASK);
  await expect(rows(page)).toContainText("On a call with Otto");
  await page.clock.fastForward(5_000);
  await page.evaluate(
    ({ key, callId }) =>
      (window as unknown as Host).clawtrateFixture.send({ type: "endCall", key, callId }),
    { key: TASK, callId: id },
  );
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("0:05");
  await toggle(page, id).click();
  await expect(body(page, id)).toContainText("Audio not saved");
});

test.describe("At phone width", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "phone")!,
      "dark",
    ),
  );

  test("#3502: long bot names leave the call time, controls and words in the column", async ({
    page,
  }) => {
    await open(page);
    const name = "ProjectPlanningAndDocumentation";
    await page.evaluate((name) => {
      const { clawtrateFixture } = window as unknown as Host;
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, name } : bot)),
      }));
    }, name);
    const call = row(page, "call-subject");
    await expect(call).toContainText(name);
    await toggle(page, "call-subject").click();
    await expect(body(page, "call-subject")).toBeVisible();
    for (const part of [".call-row-toggle", ".call-row-pill", ".call-lines"]) {
      const overflow = await call.locator(part).evaluate((el) => el.scrollWidth - el.clientWidth);
      expect.soft(overflow, part).toBeLessThanOrEqual(1);
    }
  });
});

test("#3502: each past call is one row at its start; what was said folds under it, and a message whose call is gone stays a message", async ({
  page,
}) => {
  await open(page);
  await expect(row(page, "call-subject")).toContainText("Call with Otto");
  await expect(row(page, "call-subject").getByTestId("call-row-subject")).toHaveText(
    " · Which folders fill the media box",
  );
  await expect(row(page, "call-subject").getByTestId("call-row-time")).toHaveText("2:00");
  // A call with no subject yet shows its first words.
  await expect(row(page, "call-floor").getByTestId("call-row-subject")).toHaveText(
    " · Check whether the nightly copy finished, then tell me how…",
  );
  // Said on a call: under the row, not in the chat.
  await expect(page.locator(".turn").filter({ hasText: CUT_REPLY })).toHaveCount(0);
  await expect(body(page, "call-cut")).toBeHidden();
  // Said on a call the task no longer keeps: an ordinary message, under no row.
  const gone = page.locator('.turn[data-item="call-gone-1"]');
  await expect(gone).toContainText("Is the archive disk still mounted?");
  await expect(gone.locator("xpath=ancestor::*[@data-testid='call-row']")).toHaveCount(0);
});

test("#3502: a row opens in place: a cut reply up to where it was heard, how it ended, its voice, and what is kept", async ({
  page,
}) => {
  await open(page);
  await toggle(page, "call-cut").click();
  await expect(toggle(page, "call-cut")).toHaveAttribute("aria-expanded", "true");
  const cut = body(page, "call-cut");
  await expect(cut).toBeVisible();
  await expect(line(page, "call-cut-1")).toContainText("You");
  await expect(line(page, "call-cut-1")).toContainText("How old are the backups?");
  await expect(line(page, "call-cut-2")).toContainText(
    "The oldest backups are from March. I can move them to the archive disk",
  );
  await expect(line(page, "call-cut-2")).not.toContainText("tonight");
  await expect(line(page, "call-cut-2").getByTestId("call-line-cut")).toHaveText(" · cut off");
  await expect(cut).toContainText("1:00 · System voice");
  await expect(cut).toContainText("Audio not saved");
  await expect(cut).toContainText("Transcript kept in this task");
  await expect(cut).toContainText("Call ended: the connection dropped.");
  await expect(cut).toContainText("Incomplete: the call ended mid-sentence");
  // A named voice; a call that ended whole says neither.
  await toggle(page, "call-subject").click();
  await expect(body(page, "call-subject")).toContainText("2:00 · Ava voice");
  await expect(body(page, "call-subject")).not.toContainText("Incomplete");
  await expect(body(page, "call-subject")).not.toContainText("dropped");
  // Nothing in it starts a call.
  await expect(page.getByRole("button", { name: /call again/i })).toHaveCount(0);
  await toggle(page, "call-cut").click();
  await expect(cut).toBeHidden();
});

test("#3502: Good call and Bad call are one write each, and take back what was given", async ({
  page,
}) => {
  await open(page);
  await expect(row(page, "call-rated").getByRole("button", { name: "Good call" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await row(page, "call-subject").getByRole("button", { name: "Bad call" }).click();
  await row(page, "call-rated").getByRole("button", { name: "Good call" }).click();
  expect(await feedback(page)).toEqual([
    { type: "callFeedback", key: TASK, callId: "call-subject", feedback: "bad" },
    { type: "callFeedback", key: TASK, callId: "call-rated", feedback: null },
  ]);
  await expect(row(page, "call-subject").getByRole("button", { name: "Bad call" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("#3502: without leave to write, Good call and Bad call are shown and can't be pressed", async ({
  page,
}) => {
  await open(page, "&access=read");
  await expect(row(page, "call-subject").getByRole("button", { name: "Good call" })).toBeDisabled();
  await expect(row(page, "call-subject").getByRole("button", { name: "Bad call" })).toBeDisabled();
  // The row still opens: reading needs no leave.
  await toggle(page, "call-cut").click();
  await expect(body(page, "call-cut")).toBeVisible();
});

test("#3502: Find counts the words in a closed row and opens it at the match", async ({ page }) => {
  await open(page);
  await expect(body(page, "call-cut")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+F");
  await page.getByRole("textbox", { name: "Find in conversation" }).fill("archive disk tonight");
  // Past where it was heard, the words aren't drawn, so they aren't found.
  await expect(page.locator(".find-count")).toHaveText("No matches");
  await page.getByRole("textbox", { name: "Find in conversation" }).fill("backups are from March");
  await expect(page.locator(".find-count")).toHaveText("1 of 1");
  await expect(body(page, "call-cut")).toBeVisible();
  await expect(toggle(page, "call-cut")).toHaveAttribute("aria-expanded", "true");
  await expect(line(page, "call-cut-2")).toBeInViewport();
});

test("#3502: a search result for any message of a call opens its row at that line", async ({
  page,
}) => {
  await open(page, "&access=admin&search=on");
  await page.keyboard.press("ControlOrMeta+K");
  await page.keyboard.type("3:12 41 minutes");
  // The palette asks once typing pauses.
  await run(page, 600);
  const result = page
    .getByTestId("search-palette")
    .getByTestId("search-group-messages")
    .getByRole("option")
    .first();
  await expect(result).toContainText("41 minutes");
  await result.click();
  // The chat looks for the message a frame at a time once it is open: run the clock a frame at a
  // time until it is found, and no further, so the jump's own scroll reaches the chat in the frame
  // after it, as it does on a real clock.
  const said = line(page, "call-floor-2");
  for (
    let frame = 0;
    frame < 60 && (await said.getAttribute("data-found").catch(() => null)) === null;
    frame++
  )
    await page.clock.runFor(16);
  // The call's second message, not its first.
  await expect(body(page, "call-floor")).toBeVisible();
  await expect(said).toBeInViewport();
  await expect(said.locator(".call-line-words")).toHaveClass(/search-hit/);
});

test("#3972: a message typed during a call is not called newer than words said later in that call", async ({
  page,
}) => {
  await open(page, "&access=admin&search=on");
  // The call's first and last lines say it, and so does a message typed between them.
  const [first, last] = await page.evaluate((key) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: {
        getState(): ClawtrateState;
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const chat = clawtrateFixture.getState().transcripts[key]!;
    const said = chat.items.filter((item) => item.callId === "call-floor");
    const [start, end] = [said[0]!, said.at(-1)!];
    const saying = (item: typeof start, text: string) => ({
      ...item,
      blocks: item.blocks.map((block) => (block.kind === "text" ? { ...block, text } : block)),
    });
    const items = chat.items.flatMap((item) =>
      item === start
        ? [
            saying(start, "Is the harbour lamp out?"),
            {
              id: "typed-in-call",
              role: "user" as const,
              timestamp: start.timestamp,
              blocks: [{ kind: "text" as const, text: "I mean the harbour lamp by the lock." }],
              model: null,
              messageId: "m-typed-in-call",
            },
          ]
        : [item === end ? saying(end, "The harbour lamp is lit again.") : item],
    );
    clawtrateFixture.setState((state) => ({
      ...state,
      transcripts: { ...state.transcripts, [key]: { ...chat, items } },
    }));
    return [start.id, end.id];
  }, TASK);
  expect(first).not.toBe(last);
  /** A frame at a time, until the line is landed on. */
  const landed = async (item: string) => {
    for (let frame = 0; frame < 60; frame++) {
      if (
        (await line(page, item)
          .getAttribute("data-found")
          .catch(() => null)) !== null
      )
        return;
      await page.clock.runFor(16);
    }
    throw new Error(`Search never landed on ${item}`);
  };
  await page.keyboard.press("ControlOrMeta+K");
  await page.keyboard.type("harbour lamp");
  await run(page, 600);
  await page
    .getByTestId("search-palette")
    .getByTestId("search-group-messages")
    .getByRole("option")
    .filter({ hasText: "lamp out?" })
    .click();
  await landed(first!);
  await run(page, 100);
  const note = page.getByTestId("newer-note");
  await expect(note).toHaveCount(1);
  // The newest is the call's last line, though the typed message is drawn below it.
  await note.getByRole("button", { name: "Show it" }).click();
  await landed(last!);
  await expect(line(page, last!)).toBeInViewport();
  await run(page, 100);
  await expect(note).toHaveCount(0);
});

test("#3502: a reply quote's jump to a message of a call opens its row at that line", async ({
  page,
}) => {
  await open(page);
  const at = CUT_REPLY.indexOf("archive disk");
  await page.evaluate(
    ({ key, at }) => {
      const { clawtrateFixture: host } = window as unknown as Host;
      host.setState((state) => {
        const t = state.transcripts[key]!;
        const sent = {
          id: "quoting",
          role: "user" as const,
          timestamp: (t.items.at(-1)!.timestamp ?? 0) + 60_000,
          blocks: [],
          model: null,
          messageId: "quoting",
          quotes: [
            {
              messageId: "call-cut-2",
              at,
              text: "archive disk",
              from: "Otto",
              comment: "Which disk?",
            },
          ],
        };
        return {
          ...state,
          transcripts: { ...state.transcripts, [key]: { ...t, items: [...t.items, sent] } },
        };
      });
    },
    { key: TASK, at },
  );
  await expect(body(page, "call-cut")).toBeHidden();
  const quote = page.locator(".sent-quotes .quoted-passage button").first();
  await quote.scrollIntoViewIfNeeded();
  await quote.click();
  // The jump measures once the frame after the press is drawn.
  await run(page, 200);
  await expect(body(page, "call-cut")).toBeVisible();
  await expect(line(page, "call-cut-2")).toBeInViewport();
});

/** Install the saved place before the target chat has a reading position in this window. */
async function savedCall(page: Page, key: string, item: string) {
  await page.evaluate(
    ({ source, key, item }) => {
      const { clawtrateFixture: host } = window as unknown as Host;
      host.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...state.transcripts[source]!, sessionKey: key },
        },
        connection: {
          ...state.connection,
          saved: {
            at: Date.now(),
            tasks: [key],
            url: state.connection.gatewayUrl,
            place: { item, offset: 0 },
          },
        },
      }));
    },
    { source: TASK, key, item },
  );
}

test("#3502: a reading place kept on a message of a call opens its row at that line", async ({
  page,
}) => {
  await open(page);
  await savedCall(page, BACKUP, "call-cut-2");
  await openBackup(page);
  await expect(body(page, "call-cut")).toBeVisible();
  await expect(line(page, "call-cut-2")).toBeInViewport();
});

test("#6476: leaving at the latest message supersedes an older saved place inside a call", async ({
  page,
}) => {
  await open(page);
  await savedCall(page, TASK, "call-cut-2");
  await reopen(page);
  await expect(row(page, "call-cut")).toBeVisible();
  await expect(body(page, "call-cut")).toBeHidden();
});

test("#3502: an opened row stays open when an earlier page moves it into another history section", async ({
  page,
}) => {
  await open(page);
  // A long chat whose newest page starts inside a call: its first words are on the page before.
  // Leaving the task and coming back draws its chat anew, its older history in sections.
  await page.evaluate((key) => {
    const host = window as unknown as Host & { earlier: unknown[] };
    // The newest message a minute ago, so the task keeps its place at the top of the rail.
    const base = Date.now() - 171 * 60_000;
    const say = (id: string, at: number, text: string, role: "user" | "assistant" = "user") => ({
      id,
      role,
      timestamp: at,
      blocks: [{ kind: "text" as const, text }],
      model: null,
      messageId: id,
    });
    const older = Array.from({ length: 60 }, (_, i) =>
      say(`older-${i}`, base + i * 60_000, `Older message ${i}`),
    );
    const opening = {
      ...say("straddle-1", base + 61 * 60_000, "Is the backup drive spinning?"),
      callId: "straddle",
    };
    // Typed during the call: they stay in the chat, between its first words and its reply.
    const typed = Array.from({ length: 12 }, (_, i) =>
      say(`typed-${i}`, base + 61 * 60_000 + (i + 1) * 4_000, `Typed during the call ${i}`),
    );
    const answer = {
      ...say("straddle-2", base + 62 * 60_000, "Yes, it spun up a minute ago.", "assistant"),
      callId: "straddle",
    };
    const newer = Array.from({ length: 100 }, (_, i) =>
      say(`newer-${i}`, base + (70 + i) * 60_000, `Newer message ${i}`),
    );
    const call = {
      id: "straddle",
      startedAt: base + 61 * 60_000,
      endedAt: base + 63 * 60_000,
      ended: "hung-up" as const,
      incomplete: false,
      subject: "Backup drive",
      speech: "local" as const,
      voice: null,
      pace: 1,
      feedback: null,
    };
    host.earlier = [...older, opening, ...typed];
    // The page before is handed over by the check, not by the fixture.
    const send = host.clawtrateFixture.send.bind(host.clawtrateFixture);
    host.clawtrateFixture.send = async (command) => {
      if (command.type !== "loadEarlier") return send(command);
    };
    host.clawtrateFixture.setState((state) => {
      const t = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...t, items: [answer, ...newer], hasMore: true, calls: [call] },
        },
      };
    });
  }, TASK);
  await reopen(page);
  // The older rows are drawn a batch a frame once the newest are.
  await run(page, 1_000);
  const straddle = row(page, "straddle");
  await straddle.scrollIntoViewIfNeeded();
  await straddle.locator(".call-row-toggle").click();
  await expect(body(page, "straddle")).toBeVisible();
  // Marked, to tell the row drawn now from one drawn anew.
  await straddle.evaluate((element) => ((element as HTMLElement).dataset.was = "here"));
  // The earlier page arrives: the row moves up to the call's first words.
  await page.evaluate((key) => {
    const host = window as unknown as Host & {
      earlier: ClawtrateState["transcripts"][string]["items"];
    };
    host.clawtrateFixture.setState((state) => {
      const t = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...t, items: [...host.earlier, ...t.items], hasMore: false },
        },
      };
    });
  }, TASK);
  await expect(line(page, "straddle-1")).toHaveCount(1);
  await expect(straddle).not.toHaveAttribute("data-was", "here");
  await expect(straddle).toHaveAttribute("data-open", "true");
  await expect(body(page, "straddle")).toBeVisible();
  await expect(line(page, "straddle-1")).toContainText("Is the backup drive spinning?");
});

/**
 * A chat that ends in a call of 60 messages, longer than a drawn batch. For a saved place,
 * open the transcript in the other task for the first time in this window.
 */
async function endsInLongCall(page: Page, place: boolean) {
  await page.evaluate(
    ({ key, target, place }) => {
      const { clawtrateFixture: host } = window as unknown as Host;
      host.setState((state) => {
        const t = state.transcripts[key]!;
        const base = Date.now() - 200 * 60_000;
        const say = (id: string, at: number, text: string, role: "user" | "assistant") => ({
          id,
          role,
          timestamp: at,
          blocks: [{ kind: "text" as const, text }],
          model: null,
          messageId: id,
        });
        const before = Array.from({ length: 30 }, (_, i) =>
          say(`before-${i}`, base + i * 60_000, `Before the call ${i}`, "user"),
        );
        const start = base + 40 * 60_000;
        const said = Array.from({ length: 60 }, (_, i) => ({
          ...say(
            `long-${i}`,
            start + i * 5_000,
            `Line ${i} of the long call`,
            i % 2 ? "assistant" : "user",
          ),
          callId: "long",
        }));
        const call = {
          id: "long",
          startedAt: start,
          endedAt: start + 61 * 5_000,
          ended: "hung-up" as const,
          incomplete: false,
          subject: "A long call",
          speech: "local" as const,
          voice: null,
          pace: 1,
          feedback: null,
        };
        return {
          ...state,
          connection: place
            ? {
                ...state.connection,
                saved: {
                  at: Date.now(),
                  tasks: [target],
                  url: state.connection.gatewayUrl,
                  place: { item: "long-50", offset: 0 },
                },
              }
            : state.connection,
          transcripts: {
            ...state.transcripts,
            [target]: {
              ...t,
              sessionKey: target,
              items: [...before, ...said],
              hasMore: false,
              calls: [call],
            },
          },
        };
      });
    },
    { key: TASK, target: place ? BACKUP : TASK, place },
  );
  if (place) await openBackup(page);
  else await reopen(page);
}

test("#3502: a chat that ends in a call longer than a drawn batch shows the call's row on its first paint", async ({
  page,
}) => {
  await open(page);
  await endsInLongCall(page, false);
  // Before any batch after the first is drawn: the clock has not run since the chat opened.
  await expect(row(page, "long")).toBeVisible();
  await expect(row(page, "long").getByTestId("call-row-subject")).toHaveText(" · A long call");
});

test("#3502: a reading place kept deep in a long call opens its row at that line", async ({
  page,
}) => {
  await open(page);
  await endsInLongCall(page, true);
  await expect(row(page, "long")).toHaveAttribute("data-open", "true");
  await expect(line(page, "long-50")).toBeInViewport();
  // The older rows drawn after it keep the line where it is, to within the scroller's rounding.
  const at = await line(page, "long-50").evaluate((el) => el.getBoundingClientRect().top);
  await run(page, 1_000);
  const now = await line(page, "long-50").evaluate((el) => el.getBoundingClientRect().top);
  expect(Math.abs(now - at)).toBeLessThan(1);
});

for (const rate of [6, 30]) {
  test.describe(`at ${rate}x CPU throttle`, () => {
    test.slow(rate === 30, "drawn at 30x CPU throttle");
    test(`#3502: Find opens a closed row at the match, and the row closes again`, async ({
      page,
    }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await open(page);
      await page.keyboard.press("ControlOrMeta+F");
      await page.getByRole("textbox", { name: "Find in conversation" }).fill("410 GB");
      await expect(page.locator(".find-count")).toHaveText("1 of 1");
      await expect(row(page, "call-subject")).toHaveAttribute("data-open", "true");
      await page.keyboard.press("Escape");
      await toggle(page, "call-subject").click();
      await expect(body(page, "call-subject")).toBeHidden();
      await expect(toggle(page, "call-subject")).toHaveAttribute("aria-expanded", "false");
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });
  });
}
